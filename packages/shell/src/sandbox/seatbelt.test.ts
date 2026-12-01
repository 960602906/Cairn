import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { ProcessTree } from '../process-tree.js'
import { runCommand } from '../run.js'
import { selectShell } from '../select.js'
import { createSandboxRunner } from './restricted.js'
import {
  buildSeatbeltProfile,
  escapeSeatbeltString,
  probeSeatbelt,
  runSeatbeltCommand,
} from './seatbelt.js'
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

const seatbeltExecution = (
  profile: SandboxExecution['profile'] = 'workspace-write',
  network: SandboxExecution['network'] = 'none',
): SandboxExecution => ({
  profile,
  network,
  mechanism: 'seatbelt',
  enforced: true,
  networkIsolated: true,
})

describe('macOS Seatbelt SBPL builder', () => {
  it('escapes backslashes, quotes, and keeps spaces/Unicode intact', () => {
    expect(escapeSeatbeltString('/Users/项目 "test"\\dir')).toBe('/Users/项目 \\"test\\"\\\\dir')
    expect(() => escapeSeatbeltString('/bad\0path')).toThrow(SandboxError)
  })

  it('builds read-only, workspace-write, and network rules accurately', () => {
    const roNone = buildSeatbeltProfile({
      policy: { profile: 'read-only', network: 'none' },
      tempDir: '/private/tmp/sb-1',
    })
    expect(roNone).toContain('(deny default)')
    expect(roNone).toContain('(subpath "/private/tmp/sb-1")')
    expect(roNone).toContain('(deny network*)')
    expect(roNone).not.toContain('(allow network*)')

    const rwPrivate = buildSeatbeltProfile({
      policy: { profile: 'workspace-write', network: 'private' },
      tempDir: '/private/tmp/sb-2',
      workspaceDir: '/Users/dev/project',
    })
    expect(rwPrivate).toContain('(subpath "/private/tmp/sb-2")')
    expect(rwPrivate).toContain('(subpath "/Users/dev/project")')
    expect(rwPrivate).toContain('(remote ip "localhost:*")')
    expect(rwPrivate).not.toContain('(deny network*)')

    const roInternet = buildSeatbeltProfile({
      policy: { profile: 'read-only', network: 'internet' },
      tempDir: '/private/tmp/sb-3',
    })
    expect(roInternet).toContain('(allow network*)')

    expect(() =>
      buildSeatbeltProfile({
        policy: { profile: 'workspace-write', network: 'none' },
        tempDir: '/private/tmp/sb-4',
      }),
    ).toThrow(SandboxError)
  })
})

describe('probeSeatbelt', () => {
  it('returns true only when sandbox-exec exits cleanly with 0', async () => {
    const okSpawn = (() => {
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('close', 0))
      return child
    }) as never
    expect(await probeSeatbelt({ spawnFn: okSpawn })).toBe(true)

    const failExit = (() => {
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('close', 1))
      return child
    }) as never
    expect(await probeSeatbelt({ spawnFn: failExit })).toBe(false)

    const errorChild = (() => {
      const child = new EventEmitter()
      queueMicrotask(() => {
        child.emit('error', new Error('ENOENT'))
        child.emit('close', null)
      })
      return child
    }) as never
    expect(await probeSeatbelt({ spawnFn: errorChild })).toBe(false)

    const throwSpawn = (() => {
      throw new Error('spawn sync boom')
    }) as never
    expect(await probeSeatbelt({ spawnFn: throwSpawn })).toBe(false)
  })
})

describe('runSeatbeltCommand lifecycle', () => {
  it('returns immediately when already aborted before or right before spawn', async () => {
    const preAborted = fakeSignal()
    preAborted.abort()
    const result = await runSeatbeltCommand({
      tempRoot: tmpdir(),
      terminateGraceMs: 100,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: seatbeltExecution(),
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 1_000,
        signal: preAborted,
      },
    })
    expect(result).toMatchObject({ aborted: true, exitCode: null, timedOut: false })

    const raceSignal = fakeSignal()
    let spawned = false
    const raceResult = await runSeatbeltCommand({
      tempRoot: tmpdir(),
      terminateGraceMs: 100,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: seatbeltExecution(),
      processTree: async () => {
        raceSignal.abort()
        return {
          mechanism: 'process-group',
          detached: true,
          attach: () => undefined,
          terminate: async () => undefined,
          dispose: () => undefined,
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
        signal: raceSignal,
      },
    })
    expect(spawned).toBe(false)
    expect(raceResult).toMatchObject({ aborted: true, exitCode: null })
  })

  it('fails closed when workspace cannot be resolved or spawn fails', async () => {
    const missing = path.join(tmpdir(), `cairn-missing-${Date.now()}`)
    await expect(
      runSeatbeltCommand({
        tempRoot: tmpdir(),
        terminateGraceMs: 100,
        policy: { profile: 'workspace-write', network: 'none' },
        execution: seatbeltExecution(),
        input: {
          invocation: { file: '/bin/sh', args: ['-c', 'echo hi'] },
          cwd: missing,
          env: {},
          timeoutMs: 1_000,
        },
      }),
    ).rejects.toMatchObject({ code: 'sandbox.setup_failed' })

    const syncError = await runSeatbeltCommand({
      tempRoot: tmpdir(),
      terminateGraceMs: 100,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: seatbeltExecution(),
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

    const asyncError = await runSeatbeltCommand({
      tempRoot: tmpdir(),
      terminateGraceMs: 100,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: seatbeltExecution(),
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

  it('streams UTF-8 output, handles abort, timeout, and grace expiration', async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    const ok = await runSeatbeltCommand({
      tempRoot: tmpdir(),
      terminateGraceMs: 50,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: seatbeltExecution(),
      spawnFn: (() => {
        const child = new FakeChild(42)
        queueMicrotask(() => {
          const text = Buffer.from('你好世界')
          child.stdout.write(text.subarray(0, 4))
          child.stdout.write(text.subarray(4))
          child.stderr.write('warn\n')
          child.stdout.end()
          child.stderr.end()
          child.emit('exit', 0, null)
          child.emit('close', 0, null)
        })
        return child
      }) as never,
      input: {
        invocation: { file: '/bin/sh', args: ['-c', 'echo'] },
        cwd: tmpdir(),
        env: {},
        timeoutMs: 0,
        onStdout: (chunk) => stdout.push(chunk),
        onStderr: (chunk) => stderr.push(chunk),
      },
    })
    expect(ok.exitCode).toBe(0)
    expect(stdout.join('')).toBe('你好世界')
    expect(stderr.join('')).toBe('warn\n')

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
    const aborted = await runSeatbeltCommand({
      tempRoot: tmpdir(),
      terminateGraceMs: 20,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: seatbeltExecution(),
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
    const timedOut = await runSeatbeltCommand({
      tempRoot: tmpdir(),
      terminateGraceMs: 20,
      policy: { profile: 'workspace-write', network: 'none' },
      execution: seatbeltExecution(),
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

describe.runIf(process.platform === 'darwin')('macOS Seatbelt real sandbox', () => {
  it('enforces workspace-write and read-only filesystem boundaries (including symlinks and CJK paths)', async () => {
    const root = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-seatbelt-e2e-'))
    const workspace = path.join(root, '项目 目录')
    const outsideDir = path.join(root, 'outside')
    await fsp.mkdir(workspace, { recursive: true })
    await fsp.mkdir(outsideDir, { recursive: true })
    const outsideFile = path.join(outsideDir, 'escape.txt')
    const symlinkInWorkspace = path.join(workspace, 'escape-link.txt')
    await fsp.symlink(outsideFile, symlinkInWorkspace)

    try {
      const shell = await selectShell({ platform: 'darwin' })
      const runner = await createSandboxRunner({ platform: 'darwin', tempRoot: root })
      expect(runner.capability).toMatchObject({
        available: true,
        supported: true,
        mechanism: 'seatbelt',
        networkIsolated: true,
        checks: { seatbelt: true },
      })

      const writeRes = await runCommand(
        shell,
        [
          'printf "ok" > inside.txt',
          'printf "tmp" > "$TMPDIR/scratch.txt"',
          `printf "nope" > "${outsideFile}"`,
        ].join('; '),
        {
          cwd: workspace,
          sandbox: { runner, policy: { profile: 'workspace-write', network: 'none' } },
        },
      )
      expect(writeRes.sandbox).toEqual({
        profile: 'workspace-write',
        network: 'none',
        mechanism: 'seatbelt',
        enforced: true,
        networkIsolated: true,
      })
      expect(writeRes.exitCode).not.toBe(0)
      expect(fs.readFileSync(path.join(workspace, 'inside.txt'), 'utf8')).toBe('ok')
      expect(fs.existsSync(outsideFile)).toBe(false)

      const symlinkRes = await runCommand(shell, `printf "nope" > "${symlinkInWorkspace}"`, {
        cwd: workspace,
        sandbox: { runner, policy: { profile: 'workspace-write', network: 'none' } },
      })
      expect(symlinkRes.exitCode).not.toBe(0)
      expect(fs.existsSync(outsideFile)).toBe(false)

      const readOnlyRes = await runCommand(shell, 'printf "ro" > ro-fail.txt', {
        cwd: workspace,
        sandbox: { runner, policy: { profile: 'read-only', network: 'none' } },
      })
      expect(readOnlyRes.exitCode).not.toBe(0)
      expect(fs.existsSync(path.join(workspace, 'ro-fail.txt'))).toBe(false)
    } finally {
      await fsp.rm(root, { recursive: true, force: true })
    }
  })

  it('enforces network=none and network=private isolation', async () => {
    const root = await fsp.mkdtemp(path.join(tmpdir(), 'cairn-seatbelt-net-'))
    const workspace = path.join(root, 'ws')
    await fsp.mkdir(workspace, { recursive: true })
    const server = net.createServer((socket) => {
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok')
    })

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
      const address = server.address() as net.AddressInfo
      const shell = await selectShell({ platform: 'darwin' })
      const runner = await createSandboxRunner({ platform: 'darwin', tempRoot: root })

      const noneRes = await runCommand(
        shell,
        `/usr/bin/curl -sS --max-time 2 http://127.0.0.1:${address.port}`,
        {
          cwd: workspace,
          sandbox: { runner, policy: { profile: 'read-only', network: 'none' } },
        },
      )
      expect(noneRes.exitCode).not.toBe(0)

      const privLocal = await runCommand(
        shell,
        `/usr/bin/curl --noproxy '*' -sS --max-time 2 http://localhost:${address.port}`,
        {
          cwd: workspace,
          sandbox: { runner, policy: { profile: 'read-only', network: 'private' } },
        },
      )
      expect(privLocal.exitCode).toBe(0)
      expect(privLocal.stdout).toBe('ok')

      const privRemote = await runCommand(
        shell,
        "/usr/bin/curl --noproxy '*' -sS --max-time 2 http://1.1.1.1:80",
        {
          cwd: workspace,
          sandbox: { runner, policy: { profile: 'read-only', network: 'private' } },
        },
      )
      expect(privRemote.exitCode).not.toBe(0)
    } finally {
      server.close()
      await fsp.rm(root, { recursive: true, force: true })
    }
  })
})
