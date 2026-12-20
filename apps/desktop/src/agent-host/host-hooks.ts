/**
 * 宿主侧的用户生命周期 Hooks 执行器（ADR-0069，M13-04）。
 *
 * 配置由主进程解析并随 `host.init` 下发；这里只负责在沙箱内执行命令，并把结果交给
 * `@cairn/core` 的 `HookBus` 做匹配、判定与脱敏。Hook 输出永远是不可信数据。
 */
import {
  createHookBus,
  redact,
  type HookBus,
  type HookConfig,
  type HookContext,
  type HookRunner,
  type ToolFileChange,
  type ToolPipelineHooks,
} from '@cairn/core'
import { diffHunks, unifiedDiff } from '@cairn/tools'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  createSandboxRunner,
  defaultLinuxSandboxBinDir,
  defaultLinuxSandboxPath,
  runCommand,
  selectShell,
  type SandboxRunner,
  type ShellInfo,
} from '@cairn/shell'
import type { SandboxCapability, SandboxPolicy, ShellPreference } from '@cairn/protocol'

export interface HostHookSandbox {
  readonly policy: SandboxPolicy
  readonly capability: SandboxCapability
  readonly appContainerName?: string | undefined
}

export interface HostHookOptions {
  readonly sessionId: string
  readonly workspacePath: string
  readonly shell?: ShellPreference | undefined
  readonly hooks?: readonly HookConfig[] | undefined
  readonly sandbox?: HostHookSandbox | undefined
  /** 需要从 Hook 上下文中脱敏的凭据（如当前模型 API Key）。 */
  readonly secrets?: readonly string[] | undefined
  /** 测试注入：替换 shell 选择与沙箱执行器创建。 */
  readonly selectShellImpl?: ((preference: ShellPreference) => Promise<ShellInfo>) | undefined
  readonly createSandboxRunnerImpl?:
    ((options: Parameters<typeof createSandboxRunner>[0]) => Promise<SandboxRunner>) | undefined
  readonly now?: (() => number) | undefined
}

/** 默认单条 Hook 超时（毫秒）；配置可覆盖，核心校验范围 100–60000。 */
export const DEFAULT_HOOK_TIMEOUT_MS = 15_000

/** 根运行 / 子运行共用的 Hook 上下文。 */
export interface HostHookContextBase {
  readonly sessionId: string
  readonly workspacePath: string
  readonly unattended: boolean
}

function hookContext(
  base: HostHookContextBase,
  extra: { readonly turnId?: string; readonly toolName?: string; readonly filePath?: string },
): HookContext {
  return { ...base, ...extra }
}

interface FileSnapshot {
  readonly path: string
  readonly bytes: Buffer | undefined
}

async function snapshotFile(
  workspacePath: string,
  rawPath: string,
): Promise<FileSnapshot | undefined> {
  const absolute = resolve(workspacePath, rawPath)
  const rel = relative(workspacePath, absolute)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
  const normalized = rel.split(sep).join('/')
  try {
    return { path: normalized, bytes: await readFile(absolute) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { path: normalized, bytes: undefined }
    }
    return undefined
  }
}

async function snapshotPaths(
  workspacePath: string,
  paths: readonly string[],
): Promise<readonly FileSnapshot[]> {
  if (paths.length === 0) return []
  const snapshots = await Promise.all(
    [...new Set(paths)].map((path) => snapshotFile(workspacePath, path)),
  )
  return snapshots.filter((item): item is FileSnapshot => item !== undefined)
}

function diffStat(diff: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++
    else if (line.startsWith('-') && !line.startsWith('---')) removed++
  }
  return { added, removed }
}

function hookFileChange(before: FileSnapshot, after: FileSnapshot): ToolFileChange | undefined {
  if (before.bytes === undefined && after.bytes === undefined) return undefined
  if (before.bytes !== undefined && after.bytes !== undefined && before.bytes.equals(after.bytes)) {
    return undefined
  }
  const kind =
    before.bytes === undefined ? 'create' : after.bytes === undefined ? 'delete' : 'modify'
  const beforeText = before.bytes?.toString('utf8') ?? ''
  const afterText = after.bytes?.toString('utf8') ?? ''
  const diff = unifiedDiff(
    before.bytes === undefined ? '/dev/null' : `a/${before.path}`,
    after.bytes === undefined ? '/dev/null' : `b/${after.path}`,
    beforeText,
    afterText,
  )
  return {
    path: after.path,
    kind,
    ...(before.bytes === undefined ? {} : { before: new Uint8Array(before.bytes) }),
    ...(after.bytes === undefined ? {} : { after: new Uint8Array(after.bytes) }),
    hunks: diffHunks(diff),
    ...diffStat(diff),
  }
}

/** 把 HookBus 适配成 ToolPipeline 的 before/after 回调。 */
export function createHostToolPipelineHooks(
  bus: HookBus,
  base: HostHookContextBase,
): ToolPipelineHooks {
  /** 同一组目标文件的写后 Hook 串行执行，避免并行 edit_file 引发格式化写冲突。 */
  const queues = new Map<string, Promise<unknown>>()
  return {
    beforeToolCall: (input) =>
      bus.beforeToolCall(
        hookContext(base, {
          toolName: input.toolName,
          ...(input.targets.paths?.[0] === undefined ? {} : { filePath: input.targets.paths[0] }),
        }),
        input.signal,
      ),
    afterToolCall: (input) => {
      const paths = input.targets.paths ?? []
      const key = paths.length > 0 ? [...paths].sort().join('|') : input.toolName
      const task = async () => {
        const before = await snapshotPaths(base.workspacePath, paths)
        const result = await bus.afterToolCall(
          hookContext(base, {
            toolName: input.toolName,
            ...(paths[0] === undefined ? {} : { filePath: paths[0] }),
          }),
          input.signal,
        )
        const after = await snapshotPaths(base.workspacePath, paths)
        const beforeByPath = new Map(before.map((item) => [item.path, item]))
        const changes = after.flatMap((item) => {
          const previous = beforeByPath.get(item.path)
          if (previous === undefined) return []
          const change = hookFileChange(previous, item)
          return change === undefined ? [] : [change]
        })
        return { notes: result.notes, changes }
      }
      const previous = queues.get(key) ?? Promise.resolve()
      const run = previous.catch(() => undefined).then(task)
      queues.set(key, run)
      return run.finally(() => {
        if (queues.get(key) === run) queues.delete(key)
      })
    },
  }
}

/** 把 HookBus 适配成 RunEngine 的轮次回调。 */
export function createHostTurnHooks(
  bus: HookBus,
  base: HostHookContextBase,
  signal: Parameters<HookBus['beforeTurn']>[1],
): {
  beforeTurn: (turnId: string) => Promise<string | undefined>
  afterTurn: (turnId: string) => Promise<void>
} {
  return {
    beforeTurn: async (turnId) => {
      const notes = await bus.beforeTurn(hookContext(base, { turnId }), signal)
      return notes.notes.length > 0 ? notes.notes.join('\n') : undefined
    },
    afterTurn: async (turnId) => {
      await bus.afterTurn(hookContext(base, { turnId }), signal)
    },
  }
}

export async function createHostHookBusForInit(
  init: {
    readonly sessionId: string
    readonly workspacePath: string
    readonly mode: 'interactive' | 'unattended'
    readonly shell?: ShellPreference | undefined
    readonly hooks?: readonly HookConfig[] | undefined
  },
  sandbox: HostHookSandbox | undefined,
  secrets?: readonly string[],
): Promise<HookBus | undefined> {
  return createHostHookBus({
    sessionId: init.sessionId,
    workspacePath: init.workspacePath,
    shell: init.shell ?? 'auto',
    hooks: init.hooks,
    ...(sandbox ? { sandbox } : {}),
    ...(secrets === undefined ? {} : { secrets }),
  })
}

export async function createHostHookBus(options: HostHookOptions): Promise<HookBus | undefined> {
  const configs = options.hooks ?? []
  if (configs.length === 0) return undefined
  const now = options.now ?? Date.now

  let shell: ShellInfo | undefined
  let shellError: unknown
  try {
    shell = await (options.selectShellImpl ?? ((preference) => selectShell({ preference })))(
      options.shell ?? 'auto',
    )
  } catch (error) {
    shellError = error
  }

  let sandboxRunner: SandboxRunner | undefined
  let sandboxError: unknown
  const sandbox = options.sandbox
  if (sandbox?.capability.available === true) {
    const mechanism =
      sandbox.capability.mechanism === 'appcontainer' ? 'appcontainer' : 'restricted-token'
    try {
      const create =
        options.createSandboxRunnerImpl ??
        ((input: Parameters<typeof createSandboxRunner>[0]) => createSandboxRunner(input))
      sandboxRunner = await create({
        mechanism,
        capability: sandbox.capability,
        linuxSandboxPath: defaultLinuxSandboxPath(defaultLinuxSandboxBinDir()),
        ...(mechanism === 'appcontainer' && sandbox.appContainerName !== undefined
          ? { appContainer: { name: sandbox.appContainerName } }
          : {}),
      })
    } catch (error) {
      sandboxError = error
    }
  }

  const failure = (message: string, durationMs: number) => ({
    ok: false,
    stdout: '',
    stderr: message,
    durationMs,
  })

  const runner: HookRunner = async ({ config, event, context, signal }) => {
    const started = now()
    if (shell === undefined) {
      const detail =
        shellError instanceof Error ? shellError.message : String(shellError ?? 'shell unavailable')
      return failure(`Hook shell unavailable: ${detail}`, now() - started)
    }
    if (sandbox?.capability.available === true && sandboxRunner === undefined) {
      const detail =
        sandboxError instanceof Error
          ? sandboxError.message
          : String(sandboxError ?? 'sandbox unavailable')
      return failure(`Hook sandbox unavailable: ${detail}`, now() - started)
    }
    try {
      const result = await runCommand(shell, config.command, {
        cwd: options.workspacePath,
        timeoutMs: config.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
        signal,
        extraEnv: {
          CAIRN_HOOK_EVENT: event,
          CAIRN_HOOK_DEPTH: String((context.depth ?? 0) + 1),
          CAIRN_SESSION_ID: options.sessionId,
          CAIRN_WORKSPACE: options.workspacePath,
          CAIRN_HOOK_CONTEXT: JSON.stringify(
            redact(
              {
                sessionId: context.sessionId,
                workspacePath: context.workspacePath,
                ...(context.turnId === undefined ? {} : { turnId: context.turnId }),
                ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
                ...(context.toolName === undefined ? {} : { toolName: context.toolName }),
                ...(context.filePath === undefined ? {} : { filePath: context.filePath }),
                unattended: context.unattended === true,
                depth: (context.depth ?? 0) + 1,
              },
              {
                homeDirs: [homedir()],
                ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
              },
            ),
          ),
        },
        ...(sandbox !== undefined && sandboxRunner !== undefined
          ? { sandbox: { runner: sandboxRunner, policy: sandbox.policy } }
          : {}),
      })
      return {
        ok: !result.timedOut && !result.aborted && result.exitCode === 0,
        stdout: result.stdout,
        stderr: result.timedOut
          ? 'Hook timed out.'
          : result.aborted
            ? 'Hook aborted.'
            : result.stderr,
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        durationMs: result.durationMs,
      }
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error), now() - started)
    }
  }

  return createHookBus({ configs, runner })
}
