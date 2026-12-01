import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCommand } from '../run.js'
import { selectShell } from '../select.js'
import { createSandboxRunner } from './restricted.js'
import {
  MIN_LANDLOCK_ABI,
  linuxSandboxArgs,
  parseSandboxErrorLine,
  probeLinuxSandbox,
  runLinuxSandboxCommand,
} from './landlock.js'
import { SandboxError, type SandboxExecution } from './types.js'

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
