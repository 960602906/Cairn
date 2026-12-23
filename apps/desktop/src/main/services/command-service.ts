import { randomUUID } from 'node:crypto'
import type {
  BackgroundCommand,
  BackgroundCommandOutput,
  CommandOutputChunk,
  CommandOutputPush,
  UnsequencedEvent,
} from '@cairn/protocol'
import {
  runCommand,
  selectShell,
  unsandboxedExecution,
  type SandboxPolicy,
  type SandboxRunner,
  type ShellInfo,
  type ShellPreference,
} from '@cairn/shell'
import { OutputChunkBuffer } from '@cairn/tools'
import type { Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'
import { EventTypes } from '@cairn/protocol'

const MAX_RUNNING = 8
const MAX_OUTPUT = 100_000
const DEFAULT_TIMEOUT_SECONDS = 3_600
/** 输出推送的合并窗口与大小阈值（M11-03）：避免一条刷屏命令每来一个 chunk 就推一次。 */
const OUTPUT_FLUSH_MS = 100
const OUTPUT_FLUSH_CHARS = 8 * 1024

interface ActiveCommand {
  readonly abort: AbortController
  done: Promise<void>
  readonly output: OutputChunkBuffer
  /** 已写入的绝对字符数，作为下一批推送的 offset。 */
  written: number
  /** 尚未推送的输出块。 */
  pending: CommandOutputChunk[]
  /** 当前 pending 第一块的绝对 offset。 */
  pendingOffset: number
  flushTimer: ReturnType<typeof setTimeout> | undefined
}

export interface CommandServiceOptions {
  readonly storage: Storage
  readonly events: Pick<SessionEventService, 'publish'>
  readonly shell: () => ShellPreference
  readonly isAllowedCwd?: (sessionId: string, cwd: string) => boolean | Promise<boolean>
  readonly select?: (preference: ShellPreference) => Promise<ShellInfo>
  readonly execute?: typeof runCommand
  /**
   * 后台命令的沙箱（M5-04）：按设置解析策略与执行器。沙箱不可用时执行器仍会失败关闭，
   * 不会静默回退到无沙箱执行。
   */
  readonly sandbox?: (audit: {
    readonly sessionId: string
    readonly runId: string
  }) => Promise<CommandSandbox | undefined>
  readonly now?: () => number
  readonly id?: () => string
  readonly onError?: (error: unknown) => void
}

export interface CommandSandbox {
  readonly runner: SandboxRunner
  readonly policy: SandboxPolicy
  readonly proxyEnv?: Readonly<Record<string, string>>
}

export function createCommandService(options: CommandServiceOptions) {
  const active = new Map<string, ActiveCommand>()
  const listeners = new Set<(commandId: string) => void>()
  const outputListeners = new Set<(event: CommandOutputPush) => void>()
  const now = options.now ?? Date.now
  let closing = false
  for (const command of options.storage.commands.list()) {
    if (command.status === 'running' || command.status === 'stopping') {
      options.storage.commands.finish(command.commandId, 'interrupted', null, now())
    }
  }

  const changed = (commandId: string) => {
    for (const listener of listeners) listener(commandId)
  }
  const publish = (
    record: BackgroundCommand,
    event: UnsequencedEvent['type'],
    payload: UnsequencedEvent['payload'],
  ) => {
    options.events.publish([
      {
        v: 1,
        sessionId: record.sessionId,
        runId: record.runId,
        ts: now(),
        type: event,
        payload,
      } as UnsequencedEvent,
    ])
  }
  const emitOutput = (event: CommandOutputPush): void => {
    for (const listener of outputListeners) {
      try {
        listener(event)
      } catch (error) {
        options.onError?.(error)
      }
    }
  }
  const flushOutput = (commandId: string, entry: ActiveCommand, done: boolean): void => {
    if (entry.flushTimer !== undefined) {
      clearTimeout(entry.flushTimer)
      entry.flushTimer = undefined
    }
    if (entry.pending.length === 0 && !done) return
    const chunks = entry.pending
    const offset = chunks.length === 0 ? entry.written : entry.pendingOffset
    entry.pending = []
    emitOutput({ commandId, offset, chunks, done })
  }
  const queueOutput = (
    commandId: string,
    entry: ActiveCommand,
    stream: 'stdout' | 'stderr',
    text: string,
  ): void => {
    if (text.length === 0) return
    if (entry.pending.length === 0) entry.pendingOffset = entry.written
    entry.pending.push({ stream, text })
    entry.written += text.length
    let pendingChars = 0
    for (const chunk of entry.pending) pendingChars += chunk.text.length
    if (pendingChars >= OUTPUT_FLUSH_CHARS) {
      flushOutput(commandId, entry, false)
      return
    }
    entry.flushTimer ??= setTimeout(() => flushOutput(commandId, entry, false), OUTPUT_FLUSH_MS)
  }

  const stop = ({ commandId }: { commandId: string }): BackgroundCommand => {
    const running = active.get(commandId)
    const command = options.storage.commands.get(commandId)
    if (!command) throw new Error(`Unknown command: ${commandId}`)
    if (running && command.status === 'running') {
      const stopping = options.storage.commands.finish(commandId, 'stopping', null, now())
      running.abort.abort()
      changed(commandId)
      return stopping
    }
    return command
  }

  return {
    list: () => ({ commands: options.storage.commands.list() }),
    output({ commandId }: { commandId: string }): BackgroundCommandOutput {
      const command = options.storage.commands.get(commandId)
      if (!command) throw new Error(`Unknown command: ${commandId}`)
      const buffer = active.get(commandId)?.output
      return buffer
        ? { command, ...buffer.display() }
        : (options.storage.commands.output(commandId) ?? { command, chunks: [], omittedChars: 0 })
    },
    subscribe(listener: (commandId: string) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    subscribeOutput(listener: (event: CommandOutputPush) => void) {
      outputListeners.add(listener)
      return () => outputListeners.delete(listener)
    },
    async start(input: {
      sessionId: string
      runId: string
      command: string
      cwd: string
      timeoutSeconds?: number
      sandbox?: SandboxPolicy
    }): Promise<BackgroundCommand> {
      if (closing || active.size >= MAX_RUNNING)
        throw new Error('Background command capacity reached')
      const session = options.storage.sessions.get(input.sessionId)
      if (!session) {
        throw new Error('Invalid command workspace')
      }
      const allowed = options.isAllowedCwd
        ? await options.isAllowedCwd(input.sessionId, input.cwd)
        : input.cwd === session.workspacePath
      if (!allowed) throw new Error('Invalid command workspace')
      const shell = await (options.select ?? ((preference) => selectShell({ preference })))(
        options.shell(),
      )
      if (closing || active.size >= MAX_RUNNING)
        throw new Error('Background command service is closing or full')
      const sandbox = await options.sandbox?.({
        sessionId: input.sessionId,
        runId: input.runId,
      })
      const policy = input.sandbox ?? sandbox?.policy
      /**
       * 事件里必须给出实际执行方式：没有执行器时命令要么已经过“本次不使用沙箱”审批，要么设置允许
       * 降级，不能因为缺字段让界面误以为沙箱生效。
       */
      const execution = policy
        ? sandbox
          ? sandbox.runner.executionFor(policy)
          : unsandboxedExecution(
              policy,
              policy.profile === 'danger-full-access'
                ? 'sandbox.full_access'
                : 'sandbox.unavailable',
            )
        : undefined
      const command: BackgroundCommand = {
        commandId: (options.id ?? randomUUID)(),
        sessionId: input.sessionId,
        runId: input.runId,
        command: input.command,
        cwd: input.cwd,
        startedAt: now(),
        status: 'running',
      }
      options.storage.commands.create(command)
      const abort = new AbortController()
      const output = new OutputChunkBuffer(MAX_OUTPUT)
      const entry: ActiveCommand = {
        abort,
        output,
        done: Promise.resolve(),
        written: 0,
        pending: [],
        pendingOffset: 0,
        flushTimer: undefined,
      }
      /**
       * 输出块只写入缓冲并发布增量事件（界面按帧合并）。不要对每个块调用 `changed`：
       * 那会让界面再请求 `command.list`，输出一旦展开还要整段重读，一条刷屏命令就能把
       * 主进程和渲染进程拖死。开始、停止和结束仍立即通知；展开的输出由界面按秒刷新。
       */
      const write = (stream: 'stdout' | 'stderr') => (text: string) => {
        output.push(stream, text)
        queueOutput(command.commandId, entry, stream, text)
        try {
          publish(command, EventTypes.COMMAND_OUTPUT_DELTA, {
            commandId: command.commandId,
            stream,
            text,
          })
        } catch (error) {
          options.onError?.(error)
        }
      }
      const done = (options.execute ?? runCommand)(shell, input.command, {
        cwd: input.cwd,
        writableRoots: options.storage.projectFolders
          .list(session.projectId)
          .map((folder) => folder.path),
        signal: abort.signal,
        timeoutMs: (input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1_000,
        collectOutput: false,
        onStdout: write('stdout'),
        onStderr: write('stderr'),
        ...(sandbox?.proxyEnv ? { extraEnv: sandbox.proxyEnv } : {}),
        ...(policy && sandbox ? { sandbox: { runner: sandbox.runner, policy } } : {}),
      })
        .then((result) => {
          const status = result.timedOut ? 'timed_out' : result.aborted ? 'stopped' : 'exited'
          const finished = options.storage.commands.finish(
            command.commandId,
            status,
            result.exitCode,
            now(),
          )
          options.storage.commands.saveOutput(command.commandId, {
            command: finished,
            ...output.display(),
          })
          publish(
            command,
            status === 'stopped' ? EventTypes.COMMAND_STOPPED : EventTypes.COMMAND_EXITED,
            status === 'stopped'
              ? { commandId: command.commandId }
              : { commandId: command.commandId, status, exitCode: result.exitCode },
          )
          flushOutput(command.commandId, entry, true)
        })
        .catch((error: unknown) => {
          const finished = options.storage.commands.finish(command.commandId, 'failed', null, now())
          options.storage.commands.saveOutput(command.commandId, {
            command: finished,
            ...output.display(),
          })
          publish(command, EventTypes.COMMAND_EXITED, {
            commandId: command.commandId,
            status: 'failed',
            exitCode: null,
          })
          flushOutput(command.commandId, entry, true)
          options.onError?.(error)
        })
        .finally(() => {
          active.delete(command.commandId)
          changed(command.commandId)
        })
      entry.done = done
      active.set(command.commandId, entry)
      try {
        publish(command, EventTypes.COMMAND_STARTED, {
          commandId: command.commandId,
          command: command.command,
          cwd: command.cwd,
          ...(execution ? { sandbox: execution } : {}),
        })
      } catch (error) {
        options.onError?.(error)
      }
      changed(command.commandId)
      return command
    },
    stop,
    async shutdown(): Promise<void> {
      closing = true
      const running = [...active.values()]
      for (const item of running) item.abort.abort()
      await Promise.all(running.map((item) => item.done))
    },
    async stopRun(runId: string): Promise<void> {
      const items = [...active.entries()].filter(
        ([id]) => options.storage.commands.get(id)?.runId === runId,
      )
      for (const [id] of items) stop({ commandId: id })
      await Promise.all(items.map(([, item]) => item.done))
    },
  }
}
