/**
 * macOS Seatbelt 命令沙箱（ADR-0034 跨平台扩展）：使用系统内建 `/usr/bin/sandbox-exec`。
 *
 * - `read-only`：默认拒绝写入，仅允许写入专用临时目录及标准空设备；
 * - `workspace-write`：在 `read-only` 基础上允许写入工作区（按 realpath 规范化以解析 `/var`、`/tmp` 符号链接）；
 * - 网络隔离真正生效：`none` 拒绝网络，`private` 仅允许本机回环（`localhost:*`）与本地 DNS 解析，`internet` 允许全部网络。
 * - 使用 `process-tree` 的独立进程组管理子进程树，结束或超时时向整个进程组发送 `SIGKILL`。
 * - 任何准备或启动失败均抛出 `SandboxError`，不静默回退到无沙箱执行。
 */
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import nodePath from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { createProcessTree, type ProcessTree, type ProcessTreeFactory } from '../process-tree.js'
import { resolveSandboxDirectory } from './paths.js'
import {
  SandboxError,
  SandboxErrorCode,
  type SandboxExecution,
  type SandboxPolicy,
  type SandboxRunInput,
  type SandboxRunResult,
} from './types.js'

export const DEFAULT_SEATBELT_EXEC = '/usr/bin/sandbox-exec'
export const PROBE_SEATBELT_PROFILE = '(version 1)(allow default)'

const DEVICE_LITERALS =
  '(literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/tty")'

export interface SeatbeltProfileOptions {
  readonly policy: SandboxPolicy
  readonly tempDir: string
  readonly workspaceDir?: string | undefined
  /** 额外可写目录（项目副目录），仅 workspace-write 生效。 */
  readonly writableRoots?: readonly string[] | undefined
}

/** 校验并转义放入 SBPL 双引号字面量中的路径。 */
export function escapeSeatbeltString(value: string): string {
  if (value.includes('\0')) {
    throw new SandboxError(SandboxErrorCode.SetupFailed, 'Sandbox path contains a null byte.')
  }
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

function networkRules(policy: SandboxPolicy): readonly string[] {
  switch (policy.network) {
    case 'none':
      return ['(deny network*)']
    case 'internet':
      return ['(allow system-socket)', '(allow network*)']
    case 'private':
      return [
        '(allow system-socket)',
        '(allow network-outbound (remote ip "localhost:*") (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))',
        '(allow network-inbound (local ip "localhost:*"))',
        '(allow network-bind (local ip "localhost:*"))',
      ]
    case 'allowlist':
      if (policy.proxyPort !== undefined) {
        return [
          '(allow system-socket)',
          `(allow network-outbound (remote ip "localhost:${policy.proxyPort}"))`,
        ]
      }
      return ['(deny network*)']
  }
}

/** 根据策略与规范化路径生成 macOS Seatbelt SBPL 策略文本。 */
export function buildSeatbeltProfile(options: SeatbeltProfileOptions): string {
  const { policy, tempDir, workspaceDir } = options
  const writable = [`(subpath "${escapeSeatbeltString(tempDir)}")`]
  if (policy.profile === 'workspace-write') {
    if (!workspaceDir) {
      throw new SandboxError(
        SandboxErrorCode.SetupFailed,
        'Workspace directory is required for workspace-write sandbox profile.',
      )
    }
    writable.push(`(subpath "${escapeSeatbeltString(workspaceDir)}")`)
    for (const root of options.writableRoots ?? []) {
      writable.push(`(subpath "${escapeSeatbeltString(root)}")`)
    }
  }
  return [
    '(version 1)',
    '(deny default)',
    '(allow process*)',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    '(allow ipc-posix-shm)',
    '(allow file-read*)',
    `(allow file-ioctl ${DEVICE_LITERALS})`,
    `(allow file-write-data ${DEVICE_LITERALS})`,
    `(allow file-write* ${writable.join(' ')})`,
    ...networkRules(policy),
  ].join('\n')
}

export interface ProbeSeatbeltOptions {
  readonly execPath?: string | undefined
  readonly spawnFn?: typeof spawn | undefined
}

/** 通过试跑一次空命令验证当前环境下 Seatbelt (`sandbox-exec`) 是否可用。 */
export function probeSeatbelt(options: ProbeSeatbeltOptions = {}): Promise<boolean> {
  const execPath = options.execPath ?? DEFAULT_SEATBELT_EXEC
  const runSpawn = options.spawnFn ?? spawn
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      resolve(ok)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = runSpawn(execPath, ['-p', PROBE_SEATBELT_PROFILE, '/bin/sh', '-c', 'exit 0'], {
        stdio: 'ignore',
      })
    } catch {
      finish(false)
      return
    }
    child.once('error', () => finish(false))
    child.once('close', (code) => finish(code === 0))
  })
}

export interface RunSeatbeltOptions {
  readonly execPath?: string | undefined
  readonly tempRoot: string
  readonly terminateGraceMs: number
  readonly policy: SandboxPolicy
  readonly execution: SandboxExecution
  readonly input: SandboxRunInput
  readonly processTree?: ProcessTreeFactory | undefined
  readonly spawnFn?: typeof spawn | undefined
}

/** 在 macOS Seatbelt 沙箱中执行一条已构建好的 shell 调用。 */
export async function runSeatbeltCommand(options: RunSeatbeltOptions): Promise<SandboxRunResult> {
  const { input, policy, execution } = options
  if (input.signal?.aborted) {
    return { exitCode: null, aborted: true, timedOut: false, durationMs: 0, execution }
  }

  const started = performance.now()
  const execPath = options.execPath ?? DEFAULT_SEATBELT_EXEC
  const tempDir = await fsp.mkdtemp(nodePath.join(options.tempRoot, 'cairn-sandbox-'))

  try {
    const realTempDir = await resolveSandboxDirectory(tempDir, 'temporary')
    const realWorkspaceDir = await resolveSandboxDirectory(input.cwd, 'workspace')
    const realWritableRoots = await Promise.all(
      (input.writableRoots ?? []).map((root) => resolveSandboxDirectory(root, 'writable root')),
    )
    const profile = buildSeatbeltProfile({
      policy,
      tempDir: realTempDir,
      workspaceDir: realWorkspaceDir,
      writableRoots: realWritableRoots,
    })
    const tree: ProcessTree = await (
      options.processTree ?? (() => createProcessTree({ platform: 'darwin' }))
    )()
    const env: NodeJS.ProcessEnv = { ...input.env, TMPDIR: realTempDir }
    const args = ['-p', profile, input.invocation.file, ...input.invocation.args]

    return await spawnSeatbeltProcess({
      execPath,
      args,
      cwd: realWorkspaceDir,
      env,
      started,
      timeoutMs: input.timeoutMs,
      terminateGraceMs: options.terminateGraceMs,
      execution,
      input,
      tree,
      spawnFn: options.spawnFn ?? spawn,
    })
  } finally {
    await fsp
      .rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
      .catch(() => undefined)
  }
}

interface SpawnSeatbeltParams {
  readonly execPath: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly started: number
  readonly timeoutMs: number
  readonly terminateGraceMs: number
  readonly execution: SandboxExecution
  readonly input: SandboxRunInput
  readonly tree: ProcessTree
  readonly spawnFn: typeof spawn
}

function spawnSeatbeltProcess(params: SpawnSeatbeltParams): Promise<SandboxRunResult> {
  const { execPath, args, cwd, env, started, timeoutMs, terminateGraceMs, execution, input, tree } =
    params
  return new Promise((resolve, reject) => {
    if (input.signal?.aborted) {
      tree.dispose()
      resolve({ exitCode: null, aborted: true, timedOut: false, durationMs: 0, execution })
      return
    }

    let child: ReturnType<typeof spawn>
    try {
      child = params.spawnFn(execPath, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: tree.detached,
      })
    } catch (error) {
      tree.dispose()
      reject(
        new SandboxError(
          SandboxErrorCode.SpawnFailed,
          `Cannot start sandbox-exec (${(error as Error).message}).`,
          {},
          { cause: error },
        ),
      )
      return
    }

    if (child.pid !== undefined) tree.attach(child.pid)

    let aborted = false
    let timedOut = false
    let exited = false
    let settled = false
    let timeoutTimer: NodeJS.Timeout | undefined
    let graceTimer: NodeJS.Timeout | undefined

    const streamOutput = (
      stream: NodeJS.ReadableStream | null,
      listener?: (text: string) => void,
    ) => {
      const decoder = new StringDecoder('utf8')
      const push = (text: string) => {
        if (text !== '') listener?.(text)
      }
      stream?.on('data', (chunk: Buffer) => push(decoder.write(chunk)))
      stream?.on('end', () => push(decoder.end()))
    }
    streamOutput(child.stdout, input.onStdout)
    streamOutput(child.stderr, input.onStderr)

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (graceTimer) clearTimeout(graceTimer)
      input.signal?.removeEventListener('abort', onAbort)
    }

    const settleClose = (exitCode: number | null) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({
        exitCode,
        aborted,
        timedOut,
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        execution,
      })
    }

    const stop = () => {
      if (exited) return
      tree.terminate().catch(() => child.kill('SIGKILL'))
      graceTimer ??= setTimeout(() => {
        tree.dispose()
        settleClose(null)
      }, terminateGraceMs)
      graceTimer.unref?.()
    }

    const onAbort = () => {
      aborted = true
      stop()
    }

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true
        stop()
      }, timeoutMs)
    }
    input.signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', (error) => {
      if (child.pid !== undefined || settled) return
      settled = true
      cleanup()
      tree.dispose()
      reject(
        new SandboxError(
          SandboxErrorCode.SpawnFailed,
          `Cannot start sandbox-exec (${(error as NodeJS.ErrnoException).code ?? error.message}).`,
          {},
          { cause: error },
        ),
      )
    })

    // 主进程退出后立即结束进程组内残留的后台子进程，避免管道一直挂住
    child.on('exit', () => {
      exited = true
      if (timeoutTimer) clearTimeout(timeoutTimer)
      input.signal?.removeEventListener('abort', onAbort)
      tree.dispose()
    })

    child.on('close', (exitCode) => {
      settleClose(exitCode)
    })
  })
}
