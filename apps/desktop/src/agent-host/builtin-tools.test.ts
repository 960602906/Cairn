import { createToolRegistry } from '@cairn/core'
import { ARTIFACT_DIR_ENV, sandboxExecution } from '@cairn/protocol'
import * as tools from '@cairn/tools'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSandboxRunner } from '@cairn/shell'
import { createBuiltinTools } from './builtin-tools.js'
import type { SandboxCapability, SandboxPolicy, SandboxRunner } from '@cairn/shell'

/** 捕获 createSandboxRunner 的实参，其余 @cairn/shell 导出保持真实实现。 */
const createRunnerCalls: Array<{
  mechanism: string
  capability: SandboxCapability
  linuxSandboxPath?: string
}> = []
vi.mock('@cairn/shell', async (importOriginal) => {
  const actual = await importOriginal<object>()
  return {
    ...actual,
    createSandboxRunner: vi.fn((options: { mechanism: string; capability: SandboxCapability }) => {
      createRunnerCalls.push(options)
      // 注册阶段只创建 runner 并读取 executionFor；不执行命令，按真实语义派生描述
      return Promise.resolve({
        capability: options.capability,
        executionFor: (policy: SandboxPolicy) => sandboxExecution(policy, options.capability),
        run: async () => undefined,
      } as never as SandboxRunner)
    }),
  }
})

const shell = { kind: 'bash' as const, exe: '/bin/bash' }

const capability = {
  available: true,
  supported: true,
  mechanism: 'restricted-token' as const,
  networkIsolated: false,
  checks: {
    restrictedToken: true,
    lowIntegrity: true,
    jobObject: true,
    appContainer: false,
  },
}

describe('createBuiltinTools', () => {
  beforeEach(() => {
    createRunnerCalls.length = 0
  })
  it('registers the built-in tools and selects the shell once', async () => {
    const selectShell = vi.fn(async () => shell)
    const register = createBuiltinTools({ binDir: '/app/out/bin', selectShell })
    const first = createToolRegistry()
    // 返回 shell 的名称，写入系统提示词（M1-13b）
    await expect(register(first)).resolves.toMatchObject({ shell: 'bash' })
    expect(first.list().map((t) => [t.name, t.category])).toEqual([
      ['read_file', 'read'],
      ['list_dir', 'read'],
      ['search', 'read'],
      ['write_file', 'write'],
      ['edit_file', 'write'],
      ['run_command', 'execute'],
    ])
    await register(createToolRegistry())
    expect(selectShell).toHaveBeenCalledTimes(1)
    expect(selectShell).toHaveBeenCalledWith('auto')
  })

  it('passes the shell preference from the settings (M2-09)', async () => {
    const selectShell = vi.fn(async () => ({ kind: 'cmd' as const, exe: 'cmd.exe' }))
    const register = createBuiltinTools({ binDir: '/bin', selectShell })
    await expect(register(createToolRegistry(), '/w', 'cmd')).resolves.toMatchObject({
      shell: 'cmd.exe',
    })
    expect(selectShell).toHaveBeenCalledWith('cmd')
  })

  it('injects sandbox allowlist proxy env into run_command (M15-07)', async () => {
    const proxyEnv = {
      HTTP_PROXY: 'http://cairn:secret@127.0.0.1:18001',
      HTTPS_PROXY: 'http://cairn:secret@127.0.0.1:18001',
      NO_PROXY: 'localhost,127.0.0.1',
    }
    const spy = vi.spyOn(tools, 'registerExecuteTools')
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    await register(registry, '/w', 'auto', {
      policy: { profile: 'workspace-write', network: 'allowlist', proxyPort: 18_001 },
      capability,
      unavailable: 'deny',
      proxyEnv,
    })
    expect(spy).toHaveBeenCalledWith(registry, expect.objectContaining({ extraEnv: proxyEnv }))
    spy.mockRestore()
  })

  it('hands the artifacts directory to run_command when provided (ADR-0059)', async () => {
    const spy = vi.spyOn(tools, 'registerExecuteTools')
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    await register(registry, '/w', 'auto', undefined, '/data/artifacts/s1')
    expect(registry.get('run_command')).toBeDefined()
    expect(spy).toHaveBeenCalledWith(
      registry,
      expect.objectContaining({
        extraEnv: { [ARTIFACT_DIR_ENV]: '/data/artifacts/s1' },
      }),
    )
    spy.mockRestore()
  })

  it('merges artifact dir and allowlist proxy env for run_command (M15-07)', async () => {
    const proxyEnv = {
      HTTP_PROXY: 'http://127.0.0.1:18001',
      HTTPS_PROXY: 'http://127.0.0.1:18001',
    }
    const spy = vi.spyOn(tools, 'registerExecuteTools')
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    await register(
      registry,
      '/w',
      'auto',
      {
        policy: { profile: 'workspace-write', network: 'allowlist', proxyPort: 18_001 },
        capability,
        unavailable: 'deny',
        proxyEnv,
      },
      '/data/artifacts/s1',
    )
    expect(spy).toHaveBeenCalledWith(
      registry,
      expect.objectContaining({
        extraEnv: { [ARTIFACT_DIR_ENV]: '/data/artifacts/s1', ...proxyEnv },
      }),
    )
    spy.mockRestore()
  })

  it('uses the real shell selection by default', async () => {
    const register = createBuiltinTools({ binDir: '/bin' })
    const result = await register(createToolRegistry())
    expect(result.shell.length).toBeGreaterThan(0)
  })

  it('selects the shell again after a failure', async () => {
    const selectShell = vi
      .fn<() => Promise<typeof shell>>()
      .mockRejectedValueOnce(new Error('no shell'))
      .mockResolvedValue(shell)
    const register = createBuiltinTools({ binDir: '/bin', selectShell })
    await expect(register(createToolRegistry())).rejects.toThrow('no shell')
    await register(createToolRegistry())
    expect(selectShell).toHaveBeenCalledTimes(2)
  })

  it('declares the sandbox on run_command when the capability is available (M5-04)', async () => {
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    await register(registry, '/w', 'auto', {
      policy: { profile: 'workspace-write', network: 'none' },
      capability,
      unavailable: 'deny',
    })
    expect(registry.get('run_command')?.sandbox).toEqual({
      profile: 'workspace-write',
      network: 'none',
      mechanism: 'restricted-token',
      enforced: true,
      networkIsolated: false,
    })
  })

  it('keeps the experimental AppContainer execution when the host selected it', async () => {
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    await register(registry, '/w', 'auto', {
      policy: { profile: 'read-only', network: 'internet' },
      capability: {
        ...capability,
        mechanism: 'appcontainer',
        networkIsolated: true,
        checks: { ...capability.checks, appContainer: true },
      },
      unavailable: 'deny',
      appContainerName: 'com.cairn.sandbox.test',
    })
    expect(registry.get('run_command')?.sandbox).toMatchObject({
      profile: 'read-only',
      network: 'internet',
      mechanism: 'appcontainer',
      networkIsolated: true,
    })
  })

  it('passes the bundled Linux helper path (binDir) to the runner (ADR-0054)', async () => {
    const register = createBuiltinTools({ binDir: '/app/out/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    await register(registry, '/w', 'auto', {
      policy: { profile: 'workspace-write', network: 'none' },
      capability: {
        ...capability,
        mechanism: 'landlock',
        networkIsolated: true,
        checks: { ...capability.checks, landlock: true, seccomp: true },
      },
      unavailable: 'deny',
    })
    expect(createRunnerCalls).toHaveLength(1)
    // 缺省会解析到 Electron 可执行文件旁（非打包 e2e 下不存在）；必须显式指向 out/bin
    expect(createRunnerCalls[0]).toMatchObject({
      linuxSandboxPath: '/app/out/bin/cairn-linux-sandbox',
      capability: { mechanism: 'landlock' },
    })
  })

  it('marks commands as unsandboxed when the sandbox is unavailable', async () => {
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    await register(registry, '/w', 'auto', {
      policy: { profile: 'workspace-write', network: 'none' },
      capability: {
        ...capability,
        available: false,
        mechanism: 'none',
        reason: 'sandbox.restricted_token_unavailable',
      },
      unavailable: 'deny',
    })
    expect(registry.get('run_command')?.sandbox).toEqual({
      profile: 'workspace-write',
      network: 'none',
      mechanism: 'none',
      enforced: false,
      networkIsolated: false,
      reason: 'sandbox.restricted_token_unavailable',
    })
  })
  it('rejects registration when the sandbox runner fails to start', async () => {
    vi.mocked(createSandboxRunner).mockRejectedValueOnce(new Error('runner failed'))
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    await expect(
      register(createToolRegistry(), '/w', 'auto', {
        policy: { profile: 'workspace-write', network: 'none' },
        capability,
        unavailable: 'deny',
      }),
    ).rejects.toThrow('runner failed')
  })

  it('marks the sandbox unusable and drops the runner after a child start failure', async () => {
    const onUnusable = vi.fn()
    const register = createBuiltinTools({ binDir: '/bin', selectShell: async () => shell })
    const registry = createToolRegistry()
    const spy = vi.spyOn(tools, 'registerExecuteTools')
    await register(registry, '/w', 'auto', {
      policy: { profile: 'workspace-write', network: 'none' },
      capability,
      unavailable: 'deny',
      onUnusable,
    })
    const opts = spy.mock.calls.at(-1)![1] as {
      sandbox?: () => unknown
      execution?: () => unknown
      onSandboxStartFailure?: () => void
    }
    expect(opts.sandbox?.()).toBeDefined()
    opts.onSandboxStartFailure?.()
    expect(onUnusable).toHaveBeenCalledTimes(1)
    expect(opts.sandbox?.()).toBeUndefined()
    expect(opts.execution?.()).toMatchObject({ reason: 'sandbox.unavailable' })
    opts.onSandboxStartFailure?.()
    expect(onUnusable).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('accepts secondary roots for the sandbox from host init', async () => {
    const register = createBuiltinTools({
      binDir: '/bin',
      selectShell: async () => shell,
      getSecondaryRoots: () => ['/work/extra'],
    })
    const registry = createToolRegistry()
    await register(registry, '/w', 'auto', {
      policy: { profile: 'workspace-write', network: 'none' },
      capability,
      unavailable: 'deny',
    })
    expect(registry.get('run_command')).toBeDefined()
  })
})
