/**
 * 内嵌终端（ADR-0063）：主进程持有 PTY，渲染进程只负责输入与显示。
 *
 * 边界：终端属于用户，不经过命令沙箱、不写会话事件、不进入模型上下文。每个终端绑定创建它的
 * gateway 连接（`ownerId`），其他窗口不能读写或关闭。切换标签/会话不结束进程；只有显式关闭、
 * 窗口销毁或应用退出才结束。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type * as NodePty from 'node-pty'
import {
  RpcError,
  TERMINAL_DIMENSION_MAX,
  TERMINAL_DIMENSION_MIN,
  TERMINAL_SNAPSHOT_MAX,
  TERMINAL_WRITE_MAX,
  TerminalErrorCode,
  type TerminalInfo,
  type TerminalOpenInput,
  type TerminalOpenResult,
  type TerminalResizeInput,
  type TerminalWriteInput,
} from '@cairn/protocol'

const MAX_TERMINALS = 8
const FRAME_MS = 16
/** 未发送数据超过高水位时暂停 PTY；回落到低水位后恢复。 */
const HIGH_WATERMARK = 1024 * 1024
const LOW_WATERMARK = 256 * 1024

export interface TerminalPty {
  onData(listener: (data: string) => void): unknown
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): unknown
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
  pause?(): void
  resume?(): void
}

export interface TerminalSpawnOptions {
  readonly file: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: Record<string, string>
  readonly cols: number
  readonly rows: number
}

export type TerminalSpawn = (options: TerminalSpawnOptions) => TerminalPty | Promise<TerminalPty>

export interface TerminalSession {
  readonly workspacePath: string
  /** 项目 id；用于项目移除时结束其终端。 */
  readonly projectId?: string
}

export interface TerminalServiceOptions {
  /** 按会话查找工作目录；会话不存在时返回 undefined。 */
  readonly getSession: (sessionId: string) => TerminalSession | undefined
  /** 启动终端前确保会话工作区可用（被回收时先从快照恢复）。 */
  readonly ensureWorkspace?: (sessionId: string) => Promise<void> | undefined
  /** 测试注入；默认动态加载 node-pty。 */
  readonly spawn?: TerminalSpawn | undefined
  /** 测试注入；默认动态加载 node-pty。与 `spawn` 同时省略时用于能力探测。 */
  readonly load?: (() => Promise<unknown>) | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly exists?: ((path: string) => boolean) | undefined
  readonly isDirectory?: ((path: string) => boolean) | undefined
  readonly id?: (() => string) | undefined
  readonly onError?: ((error: unknown) => void) | undefined
}

export type TerminalServiceEvent =
  | {
      readonly type: 'data'
      readonly ownerId: string
      readonly terminalId: string
      readonly data: string
    }
  | {
      readonly type: 'exit'
      readonly ownerId: string
      readonly terminalId: string
      readonly exitCode: number
      readonly signal?: number
    }

export interface TerminalService {
  info(): Promise<TerminalInfo>
  open(ownerId: string, input: TerminalOpenInput): Promise<TerminalOpenResult>
  write(ownerId: string, input: TerminalWriteInput): void
  resize(ownerId: string, input: TerminalResizeInput): void
  close(ownerId: string, input: { terminalId: string }): void
  /** 会话删除时结束它名下的所有终端。 */
  disposeSession(sessionId: string): void
  /** 项目移除时结束该项目名下的所有终端。 */
  disposeProject(projectId: string): void
  /** 窗口销毁/刷新时结束它创建的所有终端。 */
  disposeOwner(ownerId: string): void
  subscribe(listener: (event: TerminalServiceEvent) => void): () => void
  shutdown(): Promise<void>
}

interface Terminal {
  readonly id: string
  readonly ownerId: string
  readonly sessionId: string
  readonly projectId: string | undefined
  readonly pty: TerminalPty
  readonly shell: string
  readonly cwd: string
  readonly ring: OutputRing
  queue: string
  timer: ReturnType<typeof setTimeout> | undefined
  paused: boolean
  closing: boolean
  closed: boolean
}

/** 保留最近 `TERMINAL_SNAPSHOT_MAX` 个字符，供重连回放。 */
class OutputRing {
  private readonly parts: string[] = []
  private size = 0

  append(data: string): void {
    if (data === '') return
    this.parts.push(data)
    this.size += data.length
    while (this.size > TERMINAL_SNAPSHOT_MAX) {
      const first = this.parts[0]
      /* v8 ignore next -- size 超过上限时 parts 必然非空；这里只是类型收窄 */
      if (first === undefined) break
      const overflow = this.size - TERMINAL_SNAPSHOT_MAX
      if (first.length <= overflow) {
        this.parts.shift()
        this.size -= first.length
      } else {
        this.parts[0] = first.slice(overflow)
        this.size -= overflow
      }
    }
  }

  snapshot(): string {
    return this.parts.join('')
  }
}

function defaultIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function windowsPath(dir: string, name: string): string {
  return dir.endsWith('\\') || dir.endsWith('/') ? `${dir}${name}` : `${dir}\\${name}`
}

/** 解析登录 Shell；Unix 优先 `$SHELL`，Windows 依次找 pwsh、PowerShell、cmd。 */
export function resolveTerminalShell(options: {
  readonly platform: NodeJS.Platform
  readonly env: NodeJS.ProcessEnv
  readonly exists: (path: string) => boolean
}): string | undefined {
  const { platform, env, exists } = options
  if (platform === 'win32') {
    const pathValue = env.PATH ?? env.Path ?? ''
    const dirs = pathValue
      .split(';')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
    const programFiles = env.ProgramFiles ?? env.PROGRAMFILES
    const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir
    if (programFiles) dirs.push(windowsPath(programFiles, 'PowerShell\\7'))
    if (systemRoot) {
      dirs.push(windowsPath(windowsPath(systemRoot, 'System32'), 'WindowsPowerShell\\v1.0'))
      dirs.push(windowsPath(systemRoot, 'System32'))
    }
    for (const name of ['pwsh.exe', 'powershell.exe', 'cmd.exe']) {
      for (const dir of dirs) {
        const candidate = windowsPath(dir, name)
        if (exists(candidate)) return candidate
      }
    }
    return env.ComSpec !== undefined && exists(env.ComSpec) ? env.ComSpec : undefined
  }
  const preferred = env.SHELL
  if (preferred !== undefined && isAbsolute(preferred) && exists(preferred)) return preferred
  for (const candidate of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (exists(candidate)) return candidate
  }
  return undefined
}

/**
 * 终端继承用户环境，但去掉 Electron/Cairn 内部变量，避免把应用运行参数泄漏给用户 Shell。
 * 登录 Shell 的 PATH 已在应用启动时合并（`login-shell-path.ts`）。
 */
export function sanitizeTerminalEnvironment(
  source: NodeJS.ProcessEnv,
  _platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (upper === 'NODE_OPTIONS' || upper.startsWith('ELECTRON_') || upper.startsWith('CAIRN_')) {
      continue
    }
    env[key] = value
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Cairn'
  return env
}

export function createTerminalService(options: TerminalServiceOptions): TerminalService {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const isDirectory = options.isDirectory ?? defaultIsDirectory
  const id = options.id ?? randomUUID
  const load =
    options.load ?? (options.spawn !== undefined ? async () => undefined : () => import('node-pty'))
  const spawn: TerminalSpawn =
    options.spawn ??
    (async (input) => {
      const module = (await load()) as typeof NodePty
      return module.spawn(input.file, [...input.args], {
        name: 'xterm-256color',
        cols: input.cols,
        rows: input.rows,
        cwd: input.cwd,
        env: input.env,
      })
    })

  const terminals = new Map<string, Terminal>()
  const byOwnerSession = new Map<string, string>()
  const listeners = new Set<(event: TerminalServiceEvent) => void>()
  const disposedOwners = new Set<string>()
  let infoCache: TerminalInfo | undefined
  let shuttingDown = false

  const emit = (event: TerminalServiceEvent) => {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch (error) {
        options.onError?.(error)
      }
    }
  }

  const flush = (terminal: Terminal) => {
    if (terminal.timer !== undefined) {
      clearTimeout(terminal.timer)
      terminal.timer = undefined
    }
    let data = terminal.queue
    terminal.queue = ''
    while (data !== '') {
      const chunk = data.slice(0, TERMINAL_WRITE_MAX)
      data = data.slice(chunk.length)
      emit({
        type: 'data',
        ownerId: terminal.ownerId,
        terminalId: terminal.id,
        data: chunk,
      })
    }
    if (terminal.paused && terminal.queue.length < LOW_WATERMARK) {
      terminal.paused = false
      try {
        terminal.pty.resume?.()
      } catch (error) {
        options.onError?.(error)
      }
    }
  }

  const scheduleFlush = (terminal: Terminal) => {
    if (terminal.timer !== undefined || terminal.closed) return
    terminal.timer = setTimeout(() => {
      terminal.timer = undefined
      try {
        flush(terminal)
      } catch (error) {
        options.onError?.(error)
      }
    }, FRAME_MS)
    const timer = terminal.timer as { unref?: () => void }
    timer.unref?.()
  }

  const remove = (terminal: Terminal) => {
    terminal.closed = true
    if (terminal.timer !== undefined) {
      clearTimeout(terminal.timer)
      terminal.timer = undefined
    }
    terminal.queue = ''
    terminals.delete(terminal.id)
    const key = `${terminal.ownerId}\u0000${terminal.sessionId}`
    if (byOwnerSession.get(key) === terminal.id) byOwnerSession.delete(key)
  }

  const owned = (ownerId: string, terminalId: string): Terminal => {
    const terminal = terminals.get(terminalId)
    if (terminal === undefined) {
      throw new RpcError(TerminalErrorCode.notFound, { terminalId })
    }
    if (terminal.ownerId !== ownerId) {
      throw new RpcError(TerminalErrorCode.forbidden, { terminalId })
    }
    return terminal
  }

  const disposeWhere = (predicate: (terminal: Terminal) => boolean) => {
    for (const terminal of [...terminals.values()]) {
      if (!predicate(terminal)) continue
      terminal.closing = true
      try {
        terminal.pty.kill()
      } catch (error) {
        options.onError?.(error)
      }
      remove(terminal)
    }
  }

  const info = async (): Promise<TerminalInfo> => {
    if (infoCache !== undefined) return infoCache
    try {
      await load()
    } catch {
      infoCache = { available: false, reason: 'pty_load_failed' }
      return infoCache
    }
    const shell = resolveTerminalShell({ platform, env, exists })
    infoCache =
      shell === undefined
        ? { available: false, reason: 'shell_not_found' }
        : { available: true, shell }
    return infoCache
  }

  const open = async (ownerId: string, input: TerminalOpenInput): Promise<TerminalOpenResult> => {
    const abortReason = () =>
      shuttingDown ? 'shutting_down' : disposedOwners.has(ownerId) ? 'owner_closed' : undefined
    const initialAbort = abortReason()
    if (initialAbort !== undefined) {
      throw new RpcError(TerminalErrorCode.unavailable, { reason: initialAbort })
    }
    const session = options.getSession(input.sessionId)
    if (session === undefined) {
      throw new RpcError(TerminalErrorCode.sessionNotFound, { sessionId: input.sessionId })
    }
    await options.ensureWorkspace?.(input.sessionId)
    const cwd = session.workspacePath
    if (!isDirectory(cwd)) {
      throw new RpcError(TerminalErrorCode.invalidCwd, { cwd })
    }
    const key = `${ownerId}\u0000${input.sessionId}`
    const existingId = byOwnerSession.get(key)
    const existing = existingId === undefined ? undefined : terminals.get(existingId)
    if (existing !== undefined) {
      const snapshot = existing.ring.snapshot()
      // 快照已经包含尚未推送的输出；清掉队列，避免重连后重复显示。
      existing.queue = ''
      if (existing.timer !== undefined) {
        clearTimeout(existing.timer)
        existing.timer = undefined
      }
      if (existing.paused) {
        existing.paused = false
        try {
          existing.pty.resume?.()
        } catch (error) {
          options.onError?.(error)
        }
      }
      return {
        terminalId: existing.id,
        shell: existing.shell,
        cwd: existing.cwd,
        reattached: true,
        snapshot,
      }
    }

    const capability = await info()
    const afterInfo = abortReason()
    if (afterInfo !== undefined) {
      throw new RpcError(TerminalErrorCode.unavailable, { reason: afterInfo })
    }
    if (!capability.available || capability.shell === undefined) {
      throw new RpcError(TerminalErrorCode.unavailable, {
        /* v8 ignore next -- info() 不可用时必然给出 reason，两者成对出现 */
        reason: capability.reason ?? 'pty_load_failed',
      })
    }
    if (terminals.size >= MAX_TERMINALS) {
      throw new RpcError(TerminalErrorCode.capacity)
    }

    const terminalId = id()
    let pty: TerminalPty
    try {
      pty = await spawn({
        file: capability.shell,
        args: [],
        cwd,
        env: sanitizeTerminalEnvironment(env, platform),
        cols: input.cols,
        rows: input.rows,
      })
    } catch (error) {
      options.onError?.(error)
      throw new RpcError(TerminalErrorCode.unavailable, { reason: 'spawn_failed' })
    }
    const afterSpawn = abortReason()
    if (afterSpawn !== undefined) {
      try {
        pty.kill()
      } catch {
        // 进程可能已经退出。
      }
      throw new RpcError(TerminalErrorCode.unavailable, { reason: afterSpawn })
    }

    const terminal: Terminal = {
      id: terminalId,
      ownerId,
      sessionId: input.sessionId,
      projectId: session.projectId,
      pty,
      shell: capability.shell,
      cwd,
      ring: new OutputRing(),
      queue: '',
      timer: undefined,
      paused: false,
      closing: false,
      closed: false,
    }
    terminals.set(terminalId, terminal)
    byOwnerSession.set(key, terminalId)

    pty.onData((data) => {
      if (terminal.closed || terminal.closing) return
      terminal.ring.append(data)
      terminal.queue += data
      if (terminal.queue.length >= HIGH_WATERMARK && !terminal.paused) {
        terminal.paused = true
        try {
          terminal.pty.pause?.()
        } catch (error) {
          options.onError?.(error)
        }
      }
      scheduleFlush(terminal)
    })
    pty.onExit(({ exitCode, signal }) => {
      if (terminal.closed) return
      flush(terminal)
      remove(terminal)
      if (!terminal.closing) {
        emit({
          type: 'exit',
          ownerId: terminal.ownerId,
          terminalId: terminal.id,
          exitCode,
          ...(signal === undefined ? {} : { signal }),
        })
      }
    })

    return {
      terminalId,
      shell: capability.shell,
      cwd,
      reattached: false,
      snapshot: '',
    }
  }

  return {
    info,
    open,
    write(ownerId, input) {
      const terminal = owned(ownerId, input.terminalId)
      if (input.data.length > TERMINAL_WRITE_MAX) {
        throw new RpcError(TerminalErrorCode.invalidSize, { max: TERMINAL_WRITE_MAX })
      }
      try {
        terminal.pty.write(input.data)
      } catch (error) {
        options.onError?.(error)
        throw new RpcError(TerminalErrorCode.unavailable, { reason: 'write_failed' })
      }
    },
    resize(ownerId, input) {
      const terminal = owned(ownerId, input.terminalId)
      if (
        input.cols < TERMINAL_DIMENSION_MIN ||
        input.cols > TERMINAL_DIMENSION_MAX ||
        input.rows < TERMINAL_DIMENSION_MIN ||
        input.rows > TERMINAL_DIMENSION_MAX
      ) {
        throw new RpcError(TerminalErrorCode.invalidSize, {
          min: TERMINAL_DIMENSION_MIN,
          max: TERMINAL_DIMENSION_MAX,
        })
      }
      try {
        terminal.pty.resize(input.cols, input.rows)
      } catch (error) {
        options.onError?.(error)
        throw new RpcError(TerminalErrorCode.unavailable, { reason: 'resize_failed' })
      }
    },
    close(ownerId, input) {
      const terminal = owned(ownerId, input.terminalId)
      terminal.closing = true
      try {
        terminal.pty.kill()
      } catch (error) {
        options.onError?.(error)
      }
      remove(terminal)
    },
    disposeSession(sessionId) {
      disposeWhere((terminal) => terminal.sessionId === sessionId)
    },
    disposeProject(projectId) {
      disposeWhere((terminal) => terminal.projectId === projectId)
    },
    disposeOwner(ownerId) {
      disposedOwners.add(ownerId)
      disposeWhere((terminal) => terminal.ownerId === ownerId)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async shutdown() {
      shuttingDown = true
      for (const terminal of [...terminals.values()]) {
        terminal.closing = true
        try {
          terminal.pty.kill()
        } catch (error) {
          options.onError?.(error)
        }
        remove(terminal)
      }
      listeners.clear()
      infoCache = undefined
    },
  }
}
