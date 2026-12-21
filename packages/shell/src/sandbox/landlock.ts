/**
 * Linux Landlock + seccomp 命令沙箱（ADR-0054）：通过随包的原生包装器
 * `cairn-linux-sandbox` 实现，包装器在 exec 命令前对自身施加内核限制。
 *
 * - `read-only`：仅专用临时目录可写；
 * - `workspace-write`：临时目录与工作区（realpath 规范化）可写；
 * - 网络：`none` 真正阻断 IP 网络（Landlock ABI≥4 + seccomp 拒绝 INET socket），
 *   `internet` 不限制；`private` 在 Linux 上不可用，探测按失败关闭处理；
 * - 进程树通过 `process-tree` 的独立进程组管理，结束或超时时向整个进程组发送 `SIGKILL`；
 * - 任何准备或启动失败均抛出 `SandboxError`，不静默回退到无沙箱执行。
 *
 * 安全边界与 Seatbelt 一致地如实声明：文件读取不受限；Unix domain socket（Docker、
 * D-Bus、X11）仍可访问，`networkIsolated` 只描述 IP 网络。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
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

export const LINUX_SANDBOX_BINARY = 'cairn-linux-sandbox'

/** `--probe` 的输出；版本字段随 helper 演进扩展。 */
export interface LinuxSandboxProbe {
  readonly landlockAbi: number
  readonly seccomp: boolean
}

/** helper 的最低 ABI 要求：ABI 1 无法阻止 rename/link 越界，视为不可用。 */
export const MIN_LANDLOCK_ABI = 2

export interface RunLinuxSandboxOptions {
  /** 随包 helper 的绝对路径；由调用方解析（`out/bin`，asar 解包路径）。 */
  readonly helperPath: string
  readonly tempRoot: string
  readonly terminateGraceMs: number
  readonly policy: SandboxPolicy
  readonly execution: SandboxExecution
  readonly input: SandboxRunInput
  readonly processTree?: ProcessTreeFactory | undefined
  readonly spawnFn?: typeof spawn | undefined
}

export interface ProbeLinuxSandboxOptions {
  readonly helperPath: string
  readonly spawnFn?: typeof spawn | undefined
  readonly timeoutMs?: number | undefined
}

interface SpawnErrorLine {
  readonly code?: string
  readonly message?: string
}

/** 组装 helper 的参数；单独导出便于测试。 */
export function linuxSandboxArgs(
  policy: SandboxPolicy,
  writableDirs: readonly string[],
  commandFile: string,
  commandArgs: readonly string[],
): string[] {
  const args = [
    '--profile',
    policy.profile,
    '--network',
    policy.network === 'private'
      ? 'none'
      : policy.network === 'allowlist'
        ? 'internet'
        : policy.network,
  ]
  for (const dir of writableDirs) args.push('--allow-write', dir)
  args.push('--', commandFile, ...commandArgs)
  return args
}

/** 解析 helper 写到 fd 3 的错误行；写不出或无法解析时为 undefined。 */
export function parseSandboxErrorLine(line: string | undefined): SpawnErrorLine | undefined {
  if (!line) return undefined
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>
      return {
        ...(typeof record['code'] === 'string' ? { code: record['code'] } : {}),
        ...(typeof record['message'] === 'string' ? { message: record['message'] } : {}),
      }
    }
  } catch {
    // fd 3 上出现非 JSON 内容时按未知错误处理
  }
  return undefined
}

/** 运行 `--probe`，返回能力；helper 不存在或无法执行时为 undefined。 */
export function probeLinuxSandbox(
  options: ProbeLinuxSandboxOptions,
): Promise<LinuxSandboxProbe | undefined> {
  const runSpawn = options.spawnFn ?? spawn
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = runSpawn(options.helperPath, ['--probe'], { stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      resolve(undefined)
      return
    }
    let stdout = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve(undefined)
    }, options.timeoutMs ?? 10_000)
    timer.unref?.()
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.once('error', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        resolve(undefined)
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as Partial<LinuxSandboxProbe>
        if (typeof parsed['landlockAbi'] === 'number' && typeof parsed['seccomp'] === 'boolean') {
          resolve({ landlockAbi: parsed['landlockAbi'], seccomp: parsed['seccomp'] })
          return
        }
      } catch {
        // 输出不完整时按探测失败处理
      }
      resolve(undefined)
    })
  })
}

/** 在 Landlock + seccomp 沙箱中执行一条已构建好的 shell 调用。 */
export async function runLinuxSandboxCommand(
  options: RunLinuxSandboxOptions,
): Promise<SandboxRunResult> {
  const { input, policy, execution } = options
  if (input.signal?.aborted) {
    return { exitCode: null, aborted: true, timedOut: false, durationMs: 0, execution }
  }

  const started = performance.now()
  const tempDir = await fsp.mkdtemp(nodePath.join(options.tempRoot, 'cairn-sandbox-'))
  /** helper 的启动错误写到这个文件（作为 fd 3 传入）；命令正常运行时不产生内容。 */
  const statusPath = nodePath.join(tempDir, 'sandbox-status.log')

  try {
    await fsp.writeFile(statusPath, '', { flag: 'wx' })
    const statusFd = await fsp.open(statusPath, 'r+')
    try {
      const realTempDir = await resolveSandboxDirectory(tempDir, 'temporary')
      const realWorkspaceDir = await resolveSandboxDirectory(input.cwd, 'workspace')
      const extraWritable = await Promise.all(
        policy.profile === 'workspace-write'
          ? (input.writableRoots ?? []).map((root) =>
              resolveSandboxDirectory(root, 'writable root'),
            )
          : [],
      )
      const writable =
        policy.profile === 'workspace-write'
          ? [realTempDir, realWorkspaceDir, ...extraWritable]
          : [realTempDir]
      const tree: ProcessTree = await (
        options.processTree ?? (() => createProcessTree({ platform: 'linux' }))
      )()
      const env: NodeJS.ProcessEnv = { ...input.env, TMPDIR: realTempDir }
      const args = linuxSandboxArgs(policy, writable, input.invocation.file, input.invocation.args)

      return await spawnLinuxSandboxProcess({
        helperPath: options.helperPath,
        args,
        cwd: realWorkspaceDir,
        env,
        statusFd: statusFd.fd,
        statusPath,
        started,
        timeoutMs: input.timeoutMs,
        terminateGraceMs: options.terminateGraceMs,
        execution,
        input,
        tree,
        spawnFn: options.spawnFn ?? spawn,
      })
    } finally {
      await statusFd.close().catch(() => undefined)
    }
  } finally {
    await fsp
      .rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
      .catch(() => undefined)
  }
}

interface SpawnLinuxSandboxParams {
  readonly helperPath: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  /** 传给 helper 的 fd 3（可写、继承）；helper 失败时把错误行写在这里。 */
  readonly statusFd: number
  /** fd 3 背后的文件路径；进程退出后同步读取第一行错误。 */
  readonly statusPath: string
  readonly started: number
  readonly timeoutMs: number
  readonly terminateGraceMs: number
  readonly execution: SandboxExecution
  readonly input: SandboxRunInput
  readonly tree: ProcessTree
  readonly spawnFn: typeof spawn
}

function spawnLinuxSandboxProcess(params: SpawnLinuxSandboxParams): Promise<SandboxRunResult> {
  const {
    helperPath,
    args,
    cwd,
    env,
    statusFd,
    statusPath,
    started,
    timeoutMs,
    terminateGraceMs,
    execution,
    input,
    tree,
  } = params
  /** 读 helper 写在 fd 3 文件里的第一行错误；读取失败按 undefined 处理。 */
  const readStatusFile = (): string | undefined => {
    try {
      const content = fs.readFileSync(statusPath, 'utf8')
      const line = content.split('\n', 1)[0]
      return line === '' ? undefined : line
    } catch {
      return undefined
    }
  }
  return new Promise((resolve, reject) => {
    if (input.signal?.aborted) {
      tree.dispose()
      resolve({ exitCode: null, aborted: true, timedOut: false, durationMs: 0, execution })
      return
    }

    let child: ReturnType<typeof spawn>
    try {
      child = params.spawnFn(helperPath, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe', statusFd],
        detached: tree.detached,
      })
    } catch (error) {
      tree.dispose()
      reject(
        new SandboxError(
          SandboxErrorCode.SpawnFailed,
          `Cannot start ${LINUX_SANDBOX_BINARY} (${(error as Error).message}).`,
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
          `Cannot start ${LINUX_SANDBOX_BINARY} (${
            (error as NodeJS.ErrnoException).code ?? error.message
          }).`,
          {},
          { cause: error },
        ),
      )
    })

    // helper 在 exec 前失败（Landlock/seccomp/execve）时以 125/126/127 退出并可能写 fd 3。
    // 这是失败关闭：把启动错误抛给调用方，而不是当作命令自身的退出码。
    child.on('close', (exitCode, signal) => {
      exited = true
      tree.dispose()
      const parsed = parseSandboxErrorLine(readStatusFile())
      const wrapperExit = exitCode === 125 || exitCode === 126 || exitCode === 127
      if (!settled && (wrapperExit || (parsed !== undefined && exitCode !== null))) {
        settled = true
        cleanup()
        const code =
          parsed?.code === 'sandbox.spawn_failed'
            ? SandboxErrorCode.SpawnFailed
            : (parsed?.code ?? SandboxErrorCode.SetupFailed)
        reject(
          new SandboxError(
            code,
            parsed?.message ??
              `${LINUX_SANDBOX_BINARY} exited with code ${exitCode ?? signal} before executing the command.`,
            { reason: parsed?.code ?? 'sandbox.setup_failed' },
          ),
        )
        return
      }
      settleClose(exitCode)
    })
  })
}
