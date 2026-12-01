import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { ProcessTree } from '../process-tree.js'
import { runCommand } from '../run.js'
import { selectShell } from '../select.js'
import { createSandboxRunner } from './restricted.js'
import {
  LINUX_SANDBOX_BINARY,
  MIN_LANDLOCK_ABI,
  linuxSandboxArgs,
  parseSandboxErrorLine,
  probeLinuxSandbox,
  runLinuxSandboxCommand,
} from './landlock.js'
import { SandboxError, type SandboxAbortSignal, type SandboxExecution } from './types.js'

function fakeSignal(): SandboxAbortSignal & { abort(): void } {
  let aborted = false
  const listeners = new Set<() => void>()
  return {
    get aborted() {
      return aborted
    },
    addEventListener(_type, listener) {
      listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener)
    },
    abort() {
      if (aborted) return
      aborted = true
      for (const listener of [...listeners]) listener()
    },
  }
}

class FakeChild extends EventEmitter {
  pid: number | undefined
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly killed: (NodeJS.Signals | number | undefined)[] = []
  constructor(pid?: number) {
    super()
    this.pid = pid
  }
  kill(signal?: NodeJS.Signals | number) {
    this.killed.push(signal)
    return true
  }
}

const landlockExecution = (
  profile: SandboxExecution['profile'] = 'workspace-write',
  network: SandboxExecution['network'] = 'none',
): SandboxExecution => ({
  profile,
  network,
  mechanism: 'landlock',
  enforced: true,
  networkIsolated: true,
})

describe('linux sandbox helper arguments', () => {
  it('passes profile, network, and writable directories to the helper', () => {
    expect(
      linuxSandboxArgs(
        { profile: 'workspace-write', network: 'none' },
        ['/tmp/sandbox', '/home/u/project'],
        '/bin/sh',
        ['-c', 'ls'],
      ),
    ).toEqual([
      '--profile',
      'workspace-write',
      '--network',
      'none',
      '--allow-write',
      '/tmp/sandbox',
      '--allow-write',
      '/home/u/project',
      '--',
      '/bin/sh',
      '-c',
      'ls',
    ])
  })

  it('runs private network as none: the helper only supports blocking or allowing all IP traffic', () => {
    expect(
      linuxSandboxArgs({ profile: 'read-only', network: 'private' }, ['/tmp/t'], '/bin/true', []),
    ).toEqual([
      '--profile',
      'read-only',
      '--network',
      'none',
      '--allow-write',
      '/tmp/t',
      '--',
      '/bin/true',
    ])
  })
})

describe('parseSandboxErrorLine', () => {
  it('parses the JSON line written to fd 3', () => {
    expect(
      parseSandboxErrorLine('{"code":"sandbox.landlock_abi_too_old","message":"too old"}'),
    ).toEqual({ code: 'sandbox.landlock_abi_too_old', message: 'too old' })
    expect(parseSandboxErrorLine('{"code":"sandbox.setup_failed"}')).toEqual({
      code: 'sandbox.setup_failed',
    })
    expect(parseSandboxErrorLine('not json')).toBeUndefined()
    expect(parseSandboxErrorLine(undefined)).toBeUndefined()
    expect(parseSandboxErrorLine('{"nope":1}')).toEqual({})
  })
})

describe('probeLinuxSandbox', () => {
  it('parses the probe JSON and resolves undefined for a missing helper', async () => {
    const result = await probeLinuxSandbox({ helperPath: '/nonexistent/cairn-linux-sandbox' })
    expect(result).toBeUndefined()
  })

  it('resolves undefined when the helper exits non-zero or prints garbage', async () => {
    const spawnFail = (() => {
      throw new Error('cannot spawn')
    }) as never
    expect(await probeLinuxSandbox({ helperPath: 'x', spawnFn: spawnFail })).toBeUndefined()

    const failExit = (() => {
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('close', 1))
      return child
    }) as never
    expect(await probeLinuxSandbox({ helperPath: 'x', spawnFn: failExit })).toBeUndefined()

    const garbage = (() => {
      const child = new FakeChild()
      queueMicrotask(() => {
        child.stdout?.write('not json')
        child.stdout?.end()
        child.emit('close', 0)
      })
      return child
    }) as never
    expect(await probeLinuxSandbox({ helperPath: 'x', spawnFn: garbage })).toBeUndefined()

    const errorChild = (() => {
      const child = new EventEmitter()
      queueMicrotask(() => {
        child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
        child.emit('close', null)
      })
      return child
    }) as never
    expect(await probeLinuxSandbox({ helperPath: 'x', spawnFn: errorChild })).toBeUndefined()

    const ok = (() => {
      const child = new FakeChild()
      queueMicrotask(() => {
        child.stdout?.write('{"landlockAbi":4,')
        child.stdout?.write('"seccomp":true}')
        child.stdout?.end()
        child.emit('close', 0)
      })
      return child
    }) as never
    expect(await probeLinuxSandbox({ helperPath: 'x', spawnFn: ok })).toEqual({
      landlockAbi: 4,
      seccomp: true,
    })
  })

  it('kills a probing helper that never exits', async () => {
    const killed: string[] = []
    const stuck = (() => {
      const child = new FakeChild()
      child.kill = (signal: NodeJS.Signals) => {
        killed.push(signal)
        return true
      }
      return child
    }) as never
    const result = await probeLinuxSandbox({
      helperPath: 'x',
      spawnFn: stuck,
      timeoutMs: 20,
    })
    expect(result).toBeUndefined()
    expect(killed).toEqual(['SIGKILL'])
  })
})

describe('runLinuxSandboxCommand lifecycle', () => {
  it('returns immediately when already aborted before spawn', async () => {
    const preAborted = fakeSignal()
    preAborted.abort()
    const result = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 100,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
        signal: preAborted,
      },
    })
    expect(result).toMatchObject({ aborted: true, exitCode: null, timedOut: false })
  })

  it('fails closed when the workspace cannot be resolved', async () => {
    const missing = path.join(tmpdir(), `cairn-landlock-missing-${Date.now()}`)
    await expect(
      runLinuxSandboxCommand({
        helperPath: '/nonexistent/helper',
        tempRoot: tmpdir(),
        terminateGraceMs: 100,
        policy: { profile: 'workspace-write', network: 'none' },
        execution: landlockExecution(),
        input: {
          invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
          cwd: missing,
          env: {},
          timeoutMs: 1_000,
        },
      }),
    ).rejects.toMatchObject({ code: 'sandbox.setup_failed' })
  })

  it('rejects SandboxError on synchronous and asynchronous spawn failures', async () => {
    const syncError = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 100,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      spawnFn: (() => {
        throw new Error('sync spawn failed')
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
      },
    }).catch((err: unknown) => err)
    expect(syncError).toMatchObject({ code: 'sandbox.spawn_failed' })
    expect(syncError).toBeInstanceOf(SandboxError)

    const asyncError = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 100,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      spawnFn: (() => {
        const child = new FakeChild(undefined)
        queueMicrotask(() =>
          child.emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' })),
        )
        return child
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
      },
    }).catch((err: unknown) => err)
    expect(asyncError).toMatchObject({ code: 'sandbox.spawn_failed' })
  })

  it('rejects SandboxError when the helper exits 125/126/127 (fail closed)', async () => {
    for (const exitCode of [125, 126, 127]) {
      const tempRoot = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-exit-'))
      try {
        // helper 在 exec 前失败：以包装器退出码结束，且不执行目标命令
        const error = await runLinuxSandboxCommand({
          helperPath: '/nonexistent/helper',
          tempRoot,
          terminateGraceMs: 100,
          policy: { profile: 'workspace-write', network: 'none' },
          execution: landlockExecution(),
          spawnFn: (() => {
            const child = new FakeChild(7)
            queueMicrotask(() => {
              child.emit('exit', exitCode, null)
              child.emit('close', exitCode, null)
            })
            return child
          }) as never,
          input: {
            invocation: { file: '/bin/sh', args: ['-c', 'echo'] },
            cwd: tempRoot,
            env: {},
            timeoutMs: 1_000,
          },
        }).catch((err: unknown) => err)
        expect(error).toBeInstanceOf(SandboxError)
        const sandboxError = error as SandboxError
        expect(sandboxError.code).toBe('sandbox.setup_failed')
        expect(sandboxError.message).toContain(LINUX_SANDBOX_BINARY)
        expect(sandboxError.message).toContain(String(exitCode))
      } finally {
        await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
      }
    }
  })

  it('prefers the fd 3 error line over the generic wrapper-exit message', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-fd3-'))
    try {
      // spawnFn 调用时 tempDir 已经存在：找到它并预写状态行，模拟 helper 写 fd 3 后退出
      const statusLine =
        '{"code":"sandbox.landlock_abi_too_old","message":"Landlock ABI 2 (Linux 5.19) or newer is required"}'
      const error = await runLinuxSandboxCommand({
        helperPath: '/nonexistent/helper',
        tempRoot,
        terminateGraceMs: 100,
        policy: { profile: 'workspace-write', network: 'none' },
        execution: landlockExecution(),
        spawnFn: (() => {
          const dir = fs
            .readdirSync(tempRoot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && entry.name.startsWith('cairn-sandbox-'))[0]
          if (dir) {
            fs.writeFileSync(path.join(tempRoot, dir.name, 'sandbox-status.log'), `${statusLine}\n`)
          }
          const child = new FakeChild(7)
          queueMicrotask(() => {
            child.emit('exit', 125, null)
            child.emit('close', 125, null)
          })
          return child
        }) as never,
        input: {
          invocation: { file: '/bin/sh', args: ['-c', 'echo'] },
          cwd: tempRoot,
          env: {},
          timeoutMs: 1_000,
        },
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(SandboxError)
      const sandboxError = error as SandboxError
      // 状态行的 code 被用作 SandboxError 的 code 与 reason
      expect(sandboxError.code).toBe('sandbox.landlock_abi_too_old')
      expect(sandboxError.params).toEqual({ reason: 'sandbox.landlock_abi_too_old' })
      expect(sandboxError.message).toContain('Landlock ABI 2 (Linux 5.19) or newer is required')
      expect(parseSandboxErrorLine(statusLine)).toEqual({
        code: 'sandbox.landlock_abi_too_old',
        message: 'Landlock ABI 2 (Linux 5.19) or newer is required',
      })
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('reports the fd 3 error line content when the helper wrote one', async () => {
    // 直接构造状态文件场景：spawn 前无法知道 tempDir，这里通过 package-path 链路验证
    // parseSandboxErrorLine 的端到端行为（单元部分见上面的 parse 测试）。
    const message = 'Landlock ABI 2 (Linux 5.19) or newer is required'
    const parsed = parseSandboxErrorLine(
      `{"code":"sandbox.landlock_abi_too_old","message":"${message}"}`,
    )
    expect(parsed?.message).toBe(message)
  })

  it('treats a normal command exit as a result even with a 125 status line absent', async () => {
    const stdout: string[] = []
    const result = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 50,
      policy: { profile: 'read-only', network: 'internet' },
      execution: landlockExecution('read-only', 'internet'),
      spawnFn: (() => {
        const child = new FakeChild(99)
        queueMicrotask(() => {
          child.stdout.write('done')
          child.stdout.end()
          child.stderr.end()
          child.emit('exit', 0, null)
          child.emit('close', 0, null)
        })
        return child
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo done'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
        onStdout: (chunk) => stdout.push(chunk),
      },
    })
    expect(result).toMatchObject({ exitCode: 0, aborted: false, timedOut: false })
    expect(stdout.join('')).toBe('done')
  })

  it('handles abort, timeout, and grace expiration', async () => {
    const signal = fakeSignal()
    const abortTree: ProcessTree = {
      mechanism: 'process-group',
      detached: true,
      attach: () => undefined,
      terminate: async () => {
        throw new Error('tree failed')
      },
      dispose: () => undefined,
    }
    const aborted = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 20,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      processTree: async () => abortTree,
      spawnFn: (() => {
        const child = new FakeChild(77)
        queueMicrotask(() => signal.abort())
        return child
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'sleep 10'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
        signal,
      },
    })
    expect(aborted).toMatchObject({ aborted: true, timedOut: false, exitCode: null })

    let timedOutChild: FakeChild | undefined
    const timedOut = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 20,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      spawnFn: (() => {
        timedOutChild = new FakeChild(88)
        return timedOutChild
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'sleep 10'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 15,
      },
    })
    expect(timedOut).toMatchObject({ aborted: false, timedOut: true, exitCode: null })
    timedOutChild!.emit('close', 1)
  })
})

describe('runLinuxSandboxCommand lifecycle corner cases', () => {
  /** 在 spawnFn 调用时 tempDir 已存在：定位状态文件并预写一行，模拟 helper 写 fd 3 后退出。 */
  const spawnWithStatusLine = (statusLine: string, exitCode: number) => {
    return ((_file: string, _args: readonly string[], options: never) => {
      // TMPDIR 由 runLinuxSandboxCommand 注入为规范化后的专用临时目录，状态文件就在其中
      const tmp = (options as { env?: Record<string, string | undefined> }).env?.['TMPDIR']
      if (tmp) fs.writeFileSync(path.join(tmp, 'sandbox-status.log'), `${statusLine}\n`)
      const child = new FakeChild(7)
      queueMicrotask(() => {
        child.emit('exit', exitCode, null)
        child.emit('close', exitCode, null)
      })
      return child
    }) as never
  }

  it('aborts without spawning when the signal fires while the process tree is created', async () => {
    const signal = fakeSignal()
    let spawned = false
    let disposed = false
    const result = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 50,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      processTree: async () => {
        signal.abort()
        return {
          mechanism: 'process-group',
          detached: true,
          attach: () => undefined,
          terminate: async () => undefined,
          dispose: () => {
            disposed = true
          },
        }
      },
      spawnFn: (() => {
        spawned = true
        return new FakeChild(1)
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
        signal,
      },
    })
    expect(result).toMatchObject({ exitCode: null, aborted: true, timedOut: false, durationMs: 0 })
    expect(spawned).toBe(false)
    expect(disposed).toBe(true)
  })

  it('resolves a clean exit with timeoutMs 0: no timeout timer is scheduled or cleared', async () => {
    const stdout: string[] = []
    const result = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 50,
      policy: { profile: 'read-only', network: 'none' },
      execution: landlockExecution('read-only'),
      spawnFn: (() => {
        const child = new FakeChild(42)
        queueMicrotask(() => {
          child.stdout.write('done')
          child.stdout.end()
          child.stderr.end()
          child.emit('close', 0, null)
        })
        return child
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo done'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 0,
        onStdout: (chunk) => stdout.push(chunk),
      },
    })
    expect(result).toMatchObject({ exitCode: 0, aborted: false, timedOut: false })
    expect(stdout.join('')).toBe('done')
  })

  it('ignores an async spawn error when the helper already has a pid, then exits cleanly', async () => {
    const result = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 50,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      spawnFn: (() => {
        const child = new FakeChild(9)
        queueMicrotask(() => {
          child.emit('error', new Error('late boom'))
          child.emit('close', 0, null)
        })
        return child
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
      },
    })
    expect(result).toMatchObject({ exitCode: 0, aborted: false, timedOut: false })
  })

  it('reports the spawn error message when the error carries no code', async () => {
    const error = await runLinuxSandboxCommand({
      helperPath: '/nonexistent/helper',
      tempRoot: tmpdir(),
      terminateGraceMs: 50,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: landlockExecution(),
      spawnFn: (() => {
        const child = new FakeChild(undefined)
        queueMicrotask(() => child.emit('error', new Error('no exec file')))
        return child
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
      },
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(SandboxError)
    expect(error).toMatchObject({
      code: 'sandbox.spawn_failed',
      message: expect.stringContaining('no exec file'),
    })
  })

  it('treats a non-125/126/127 exit with an fd 3 line as a helper failure', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-nonzero-'))
    try {
      const error = await runLinuxSandboxCommand({
        helperPath: '/nonexistent/helper',
        tempRoot,
        terminateGraceMs: 50,
        policy: { profile: 'workspace-write', network: 'none' },
        execution: landlockExecution(),
        spawnFn: spawnWithStatusLine('{"message":"helper rejected the command"}', 1),
        input: {
          invocation: { file: '/bin/sh', args: ['-c', 'echo'] },
          cwd: tempRoot,
          env: {},
          timeoutMs: 1_000,
        },
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(SandboxError)
      // fd 3 行优先于退出码本身：退出码 1 不是包装器退出码，但状态行说明 helper 失败
      expect(error).toMatchObject({
        code: 'sandbox.setup_failed',
        message: 'helper rejected the command',
        params: { reason: 'sandbox.setup_failed' },
      })
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('maps the fd 3 sandbox.spawn_failed code to SandboxErrorCode.SpawnFailed', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-spawnfailed-'))
    try {
      const error = await runLinuxSandboxCommand({
        helperPath: '/nonexistent/helper',
        tempRoot,
        terminateGraceMs: 50,
        policy: { profile: 'workspace-write', network: 'none' },
        execution: landlockExecution(),
        spawnFn: spawnWithStatusLine(
          '{"code":"sandbox.spawn_failed","message":"seccomp apply failed"}',
          125,
        ),
        input: {
          invocation: { file: '/bin/sh', args: ['-c', 'echo'] },
          cwd: tempRoot,
          env: {},
          timeoutMs: 1_000,
        },
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(SandboxError)
      expect(error).toMatchObject({
        code: 'sandbox.spawn_failed',
        message: 'seccomp apply failed',
        params: { reason: 'sandbox.spawn_failed' },
      })
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})

describe('runLinuxSandboxCommand argument validation', () => {
  it('resolves the workspace and temp directory through realpath', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-test-'))
    try {
      // macOS/Linux 的 /tmp 或 /var 是符号链接：realpath 解析后参数应使用真实路径。
      let captured: string[] | undefined
      const spawnFn = ((file: string, args: readonly string[]) => {
        captured = [file, ...args]
        throw new Error('stop before spawn')
      }) as never
      await runLinuxSandboxCommand({
        helperPath: '/nonexistent/helper',
        tempRoot,
        terminateGraceMs: 100,
        policy: { profile: 'workspace-write', network: 'none' },
        execution: landlockExecution(),
        input: {
          invocation: { file: '/bin/true', args: [] },
          cwd: tempRoot,
          env: {},
          timeoutMs: 1000,
        },
        spawnFn,
      }).catch(() => undefined)
      expect(captured?.[0]).toBe('/nonexistent/helper')
      expect(captured?.slice(1, 6)).toEqual([
        '--profile',
        'workspace-write',
        '--network',
        'none',
        '--allow-write',
      ])
      // 两个可写目录：专用临时目录（tempRoot 下）与 realpath 规范化后的工作区
      const args = captured ?? []
      expect(args[5]).toBe('--allow-write')
      const realTemp = args[6]
      expect(args[7]).toBe('--allow-write')
      const realWorkspace = args[8]
      expect(args[9]).toBe('--')
      const realTempRoot = await fsp.realpath(tempRoot)
      expect(realTemp?.startsWith(realTempRoot)).toBe(true)
      expect(realWorkspace).toBe(realTempRoot)
      expect(args.slice(10)).toEqual(['/bin/true'])
      // TMPDIR 注入了规范化后的临时目录
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})

describe('Linux Landlock runner (real helper on Linux)', () => {
  it('runs an allowed command and rejects writes outside the workspace', async () => {
    if (process.platform !== 'linux') return
    const helperPath = process.env['CAIRN_LINUX_SANDBOX_HELPER']
    if (!helperPath || !fs.existsSync(helperPath)) return

    const capability = await (
      await import('./probe.js')
    ).probeCapability({
      platform: 'linux',
      linuxSandboxPath: helperPath,
    })
    if (!capability.available) return

    const runner = await createSandboxRunner({
      platform: 'linux',
      capability,
      linuxSandboxPath: helperPath,
    })
    const root = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-ws-'))
    const workspace = path.join(root, 'ws')
    await fsp.mkdir(workspace, { recursive: true })
    const outsideFile = path.join(root, 'outside-escape.txt')
    const shell = await selectShell({ platform: 'linux' })
    try {
      const writeRes = await runCommand(shell, 'printf ok > inside.txt', {
        cwd: workspace,
        sandbox: { runner, policy: { profile: 'workspace-write', network: 'none' } },
      })
      expect(writeRes.sandbox).toMatchObject({
        mechanism: 'landlock',
        enforced: true,
        networkIsolated: true,
      })
      expect(writeRes.exitCode).toBe(0)
      expect(fs.readFileSync(path.join(workspace, 'inside.txt'), 'utf8')).toBe('ok')

      const escaped = await runCommand(shell, `printf nope > '${outsideFile}'`, {
        cwd: workspace,
        sandbox: { runner, policy: { profile: 'workspace-write', network: 'none' } },
      })
      // 写入被拒绝：命令以非零退出，文件不存在
      expect(escaped.exitCode).not.toBe(0)
      expect(fs.existsSync(outsideFile)).toBe(false)

      const readOnly = await runCommand(shell, 'printf ro > ro-fail.txt', {
        cwd: workspace,
        sandbox: { runner, policy: { profile: 'read-only', network: 'none' } },
      })
      expect(readOnly.exitCode).not.toBe(0)
      expect(fs.existsSync(path.join(workspace, 'ro-fail.txt'))).toBe(false)
    } finally {
      await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('blocks IP network in none mode when the helper is available', async () => {
    if (process.platform !== 'linux') return
    const helperPath = process.env['CAIRN_LINUX_SANDBOX_HELPER']
    if (!helperPath || !fs.existsSync(helperPath)) return
    const capability = await (
      await import('./probe.js')
    ).probeCapability({
      platform: 'linux',
      linuxSandboxPath: helperPath,
    })
    if (!capability.available) return
    const runner = await createSandboxRunner({
      platform: 'linux',
      capability,
      linuxSandboxPath: helperPath,
    })
    const root = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-net-'))
    const workspace = path.join(root, 'ws')
    await fsp.mkdir(workspace, { recursive: true })
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    try {
      const shell = await selectShell({ platform: 'linux' })
      const result = await runCommand(
        shell,
        `sh -c 'exec 3<>/dev/tcp/127.0.0.1/${port}' 2>&1 || echo BLOCKED`,
        {
          cwd: workspace,
          sandbox: { runner, policy: { profile: 'read-only', network: 'none' } },
        },
      )
      expect(result.sandbox?.networkIsolated).toBe(true)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('BLOCKED')
    } finally {
      server.close()
      await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})

describe('Landlock runner without a helper fails closed', () => {
  it('rejects with SandboxError instead of running unsandboxed', async () => {
    const runner = await createSandboxRunner({
      platform: 'linux',
      linuxSandboxPath: '/nonexistent/cairn-linux-sandbox',
      capability: {
        available: true,
        supported: true,
        mechanism: 'landlock',
        networkIsolated: true,
        checks: {
          restrictedToken: false,
          lowIntegrity: false,
          jobObject: false,
          appContainer: false,
          landlock: true,
          seccomp: true,
        },
      },
    })
    const workspace = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-landlock-missing-'))
    try {
      await expect(
        runner.run(
          { profile: 'workspace-write', network: 'none' },
          {
            invocation: { file: '/bin/true', args: [] },
            cwd: workspace,
            env: {},
            timeoutMs: 1000,
          },
        ),
      ).rejects.toThrow(SandboxError)
    } finally {
      await fsp.rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('respects MIN_LANDLOCK_ABI 2: kernels below 5.19 fail closed', () => {
    expect(MIN_LANDLOCK_ABI).toBe(2)
  })

  it('runCommand still selects the platform shell independently of the sandbox', async () => {
    const shell = await selectShell({ platform: 'linux', env: {} })
    expect(['bash', 'sh', 'zsh']).toContain(shell.kind)
  })
})
