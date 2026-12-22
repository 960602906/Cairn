import { describe, expect, it, vi } from 'vitest'
import type { SandboxCapability, SandboxNativeApi, SandboxRunner } from '@cairn/shell'
import type { EventEnvelope, Settings, UnsequencedEvent } from '@cairn/protocol'
import { createSandboxService } from './sandbox-service.js'
import type { startSandboxNetworkProxy } from './sandbox-network-proxy.js'

const capability = (overrides: Partial<SandboxCapability> = {}): SandboxCapability => ({
  available: true,
  supported: true,
  mechanism: 'restricted-token',
  networkIsolated: false,
  checks: { restrictedToken: true, lowIntegrity: true, jobObject: true, appContainer: false },
  ...overrides,
})

const runner: SandboxRunner = {
  capability: capability(),
  executionFor: () => ({
    profile: 'workspace-write',
    network: 'none',
    mechanism: 'restricted-token',
    enforced: true,
    networkIsolated: false,
  }),
  run: async () => {
    throw new Error('not used')
  },
}

const nativeApi = (deleted: string[]): SandboxNativeApi =>
  ({
    deleteAppContainer: (name: string) => deleted.push(name),
  }) as unknown as SandboxNativeApi

function setup(
  options: {
    settings?: Partial<Settings>
    env?: NodeJS.ProcessEnv
    platform?: NodeJS.Platform
    probe?: (
      mechanism: 'restricted-token' | 'appcontainer' | 'seatbelt' | 'landlock',
    ) => Promise<SandboxCapability>
    createRunner?: () => Promise<SandboxRunner>
    api?: () => Promise<SandboxNativeApi | undefined>
    startProxy?: typeof startSandboxNetworkProxy
    events?: { publish: (batch: UnsequencedEvent[]) => EventEnvelope[] }
    onError?: (error: unknown) => void
  } = {},
) {
  const onError = options.onError ?? vi.fn()
  const settings: Settings = {
    locale: 'zh-CN',
    providers: [],
    ...options.settings,
  }
  const probe = vi.fn(options.probe ?? (async () => capability()))
  const createRunner = vi.fn(options.createRunner ?? (async () => runner))
  const service = createSandboxService({
    platform: options.platform ?? 'win32',
    env: options.env ?? {},
    settings: () => settings,
    identity: 'Cairn|C:\\Users\\someone\\AppData',
    probe,
    createRunner,
    onError,
    ...(options.api ? { api: options.api } : {}),
    ...(options.startProxy ? { startProxy: options.startProxy } : {}),
    ...(options.events ? { events: options.events } : {}),
  })
  return { service, probe, createRunner, onError, settings }
}

describe('createSandboxService', () => {
  it('starts allowlist proxy, injects proxyPort and publishes sandbox.network.blocked', async () => {
    const published: UnsequencedEvent[] = []
    const fakeProxy = {
      port: 18_001,
      token: 'secret',
      env: () => ({
        HTTP_PROXY: 'http://cairn:secret@127.0.0.1:18001',
        HTTPS_PROXY: 'http://cairn:secret@127.0.0.1:18001',
      }),
      close: async () => undefined,
    }
    const startProxy: typeof startSandboxNetworkProxy = vi.fn(async (opts) => {
      opts.onBlocked?.({
        host: 'evil.test',
        port: 443,
        method: 'CONNECT',
        reason: 'domain_not_allowed',
      })
      return fakeProxy
    })
    const { service } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: ['example.com'],
      },
      startProxy,
      events: {
        publish: (batch) => {
          published.push(...batch)
          return []
        },
      },
    })
    const sandboxCtx = await service.forCommands({ sessionId: 's1', runId: 'r1' })
    expect(startProxy).toHaveBeenCalled()
    expect(sandboxCtx?.policy.proxyPort).toBe(18_001)
    expect(sandboxCtx?.proxyEnv?.HTTP_PROXY).toContain('127.0.0.1:18001')
    expect(published).toEqual([
      expect.objectContaining({
        type: 'sandbox.network.blocked',
        payload: expect.objectContaining({ host: 'evil.test' }),
      }),
    ])
    await service.shutdown()
  })

  it('exposes proxyPort on policy() after the allowlist proxy starts', async () => {
    const fakeProxy = {
      port: 18_004,
      token: 't',
      env: () => ({ HTTP_PROXY: 'http://127.0.0.1:18004' }),
      close: async () => undefined,
    }
    const { service } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: ['example.com'],
      },
      startProxy: vi.fn(async () => fakeProxy),
    })
    expect(service.policy().proxyPort).toBeUndefined()
    await service.forCommands({ sessionId: 's1', runId: 'r1' })
    expect(service.policy().proxyPort).toBe(18_004)
    await service.shutdown()
  })

  it('reuses the same allowlist proxy across repeated forCommands calls', async () => {
    const fakeProxy = {
      port: 18_002,
      token: 't',
      env: () => ({ HTTP_PROXY: 'http://127.0.0.1:18002' }),
      close: async () => undefined,
    }
    const startProxy = vi.fn(async () => fakeProxy)
    const { service } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: ['example.com'],
      },
      startProxy,
    })
    await service.forCommands({ sessionId: 's1', runId: 'r1' })
    await service.forCommands({ sessionId: 's1', runId: 'r2' })
    expect(startProxy).toHaveBeenCalledTimes(1)
    await service.shutdown()
  })

  it('omits allowedDomains on policy when the allowlist is empty', async () => {
    const fakeProxy = {
      port: 18_006,
      token: 't',
      env: () => ({}),
      close: async () => undefined,
    }
    const { service } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: [],
      },
      startProxy: vi.fn(async () => fakeProxy),
    })
    const ctx = await service.forCommands({ sessionId: 's1', runId: 'r1' })
    expect(ctx?.policy.allowedDomains).toBeUndefined()
    expect(ctx?.policy.network).toBe('allowlist')
    await service.shutdown()
  })

  it('keeps running when the allowlist proxy fails to start', async () => {
    const onError = vi.fn()
    const startProxy = vi.fn(async () => {
      throw new Error('proxy bind failed')
    })
    const { service } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: ['example.com'],
      },
      startProxy,
      onError,
    })
    const ctx = await service.forCommands({ sessionId: 's1', runId: 'r1' })
    expect(ctx?.policy.proxyPort).toBeUndefined()
    expect(ctx?.proxyEnv).toBeUndefined()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'proxy bind failed' }))
    await service.shutdown()
  })

  it('does not publish blocked events without an audit context', async () => {
    const published: UnsequencedEvent[] = []
    const startProxy: typeof startSandboxNetworkProxy = vi.fn(async (opts) => {
      opts.onBlocked?.({
        host: 'blocked.test',
        port: 443,
        method: 'CONNECT',
        reason: 'domain_not_allowed',
      })
      return {
        port: 18_005,
        token: 't',
        env: () => ({}),
        close: async () => undefined,
      }
    })
    const { service } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: [],
      },
      startProxy,
      events: { publish: (batch) => (published.push(...batch), []) },
    })
    await service.forCommands()
    expect(published).toHaveLength(0)
    await service.shutdown()
  })

  it('swallows publish errors from sandbox.network.blocked', async () => {
    const onError = vi.fn()
    const startProxy: typeof startSandboxNetworkProxy = vi.fn(async (opts) => {
      opts.onBlocked?.({
        host: 'blocked.test',
        port: 443,
        method: 'CONNECT',
        reason: 'domain_not_allowed',
      })
      return {
        port: 18_003,
        token: 't',
        env: () => ({}),
        close: async () => undefined,
      }
    })
    const { service } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: [],
      },
      startProxy,
      onError,
      events: {
        publish: () => {
          throw new Error('db down')
        },
      },
    })
    await service.forCommands({ sessionId: 's1', runId: 'r1' })
    expect(onError).toHaveBeenCalled()
    await service.shutdown()
  })

  it('defaults the platform and environment to the current process', async () => {
    const probe = vi.fn(async () => capability())
    const service = createSandboxService({
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'Cairn|C:\\Users\\someone\\AppData',
      probe,
    })
    await expect(service.capability()).resolves.toEqual(capability())
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('uses the built-in probe and runner when none are injected', async () => {
    // Linux 机制是 landlock；helper 缺失时失败关闭
    const linux = createSandboxService({
      platform: 'linux',
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'x',
      probe: async (mechanism) => {
        expect(mechanism).toBe('landlock')
        return capability({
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
        })
      },
    })
    expect((await linux.diagnostics()).mechanism).toBe('landlock')
    expect(await linux.capability()).toMatchObject({
      available: true,
      mechanism: 'landlock',
      networkIsolated: true,
    })
    await expect(linux.cleanup()).resolves.toBeUndefined()

    // 未注入 probe 时走真实探测：当前环境（非 Linux CI 或无 helper）失败关闭
    const unsupported = createSandboxService({
      platform: 'linux',
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'x',
    })
    const probed = await unsupported.capability()
    expect(probed.available).toBe(false)
    expect(probed.supported).toBe(true)

    const supported = createSandboxService({
      platform: 'linux',
      env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' },
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'x',
      probe: async () => capability({ mechanism: 'appcontainer', networkIsolated: true }),
    })
    const commands = await supported.forCommands()
    expect(commands?.runner.capability.mechanism).toBe('appcontainer')
    expect(commands?.policy).toEqual({ profile: 'danger-full-access', network: 'internet' })
    await expect(supported.cleanup()).resolves.toBeUndefined()

    const plain = createSandboxService({
      platform: 'linux',
      env: {},
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'x',
      probe: async () => capability(),
    })
    expect((await plain.forCommands())?.runner.capability.mechanism).toBe('restricted-token')
  })

  it('uses danger-full-access with internet and ask-on-unavailable by default', async () => {
    const { service } = setup()
    expect(service.policy()).toEqual({ profile: 'danger-full-access', network: 'internet' })
    expect(service.unavailable()).toBe('ask')
    expect(await service.execution()).toMatchObject({
      profile: 'danger-full-access',
      mechanism: 'none',
      enforced: false,
    })
  })

  it('reads the sandbox settings and ignores nothing silently', async () => {
    const { service } = setup({
      settings: {
        sandboxProfile: 'read-only',
        sandboxNetwork: 'private',
        sandboxUnavailable: 'ask',
      },
    })
    expect(service.policy()).toEqual({ profile: 'read-only', network: 'private' })
    expect(service.unavailable()).toBe('ask')
    expect(await service.hostInit()).toMatchObject({
      policy: { profile: 'read-only', network: 'private' },
      unavailable: 'ask',
    })
  })

  it('probes the capability once and reuses it', async () => {
    const { service, probe } = setup()
    await service.capability()
    await service.capability()
    await service.execution()
    await service.hostInit()
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('fails closed with a diagnosable reason when probing throws', async () => {
    const { service, onError, probe } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'none',
        sandboxUnavailable: 'deny',
      },
      probe: async () => {
        throw new Error('probe boom')
      },
    })
    const result = await service.capability()
    expect(result).toMatchObject({
      available: false,
      supported: true,
      mechanism: 'none',
      reason: 'sandbox.probe_failed',
    })
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'probe boom' }))
    expect(await service.execution()).toMatchObject({
      mechanism: 'none',
      enforced: false,
      reason: 'sandbox.probe_failed',
    })
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1))
  })

  it('marks an unsupported platform as not supported when probing throws', async () => {
    const { service } = setup({
      platform: 'freebsd',
      probe: async () => {
        throw new Error('nope')
      },
    })
    expect(await service.capability()).toMatchObject({ supported: false })

    // Linux 已支持命令沙箱（ADR-0054）：探测失败时保持 supported=true，仅 available=false
    const linux = setup({
      platform: 'linux',
      probe: async () => {
        throw new Error('nope')
      },
    })
    expect(await linux.service.capability()).toMatchObject({ supported: true, available: false })
  })

  it('does not hand out a runner when the sandbox is unavailable', async () => {
    const { service, createRunner } = setup({
      settings: {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'none',
        sandboxUnavailable: 'deny',
      },
      probe: async () =>
        capability({ available: false, mechanism: 'none', reason: 'sandbox.native_unavailable' }),
    })
    expect(await service.forCommands()).toBeUndefined()
    expect(createRunner).not.toHaveBeenCalled()
    expect(await service.execution()).toMatchObject({
      mechanism: 'none',
      enforced: false,
      reason: 'sandbox.native_unavailable',
    })
  })

  it('creates the runner from the probed capability for background commands', async () => {
    const { service, createRunner } = setup()
    const commands = await service.forCommands()
    expect(commands).toEqual({
      runner,
      policy: { profile: 'danger-full-access', network: 'internet' },
    })
    expect(createRunner).toHaveBeenCalledWith({
      mechanism: 'restricted-token',
      capability: capability(),
    })
    await service.forCommands()
    expect(createRunner).toHaveBeenCalledTimes(1)
  })

  it('retries runner creation after a failure and reports the error', async () => {
    const createRunner = vi
      .fn<() => Promise<SandboxRunner>>()
      .mockRejectedValueOnce(new Error('koffi missing'))
      .mockResolvedValue(runner)
    const { service, onError } = setup({ createRunner })
    await expect(service.forCommands()).rejects.toThrow('koffi missing')
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'koffi missing' }))
    expect(await service.forCommands()).toMatchObject({ runner })
  })

  it('derives a stable, opaque AppContainer name only for the experimental mechanism', async () => {
    const first = setup({ env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' } })
    const second = setup({ env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' } })
    const init = await first.service.hostInit()
    expect(init.appContainerName).toBe((await second.service.hostInit()).appContainerName)
    expect(init.appContainerName).toMatch(/^com\.cairn\.sandbox\.[a-f0-9]{1,50}$/)
    expect(init.appContainerName).not.toContain('someone')
    await first.service.forCommands()
    expect(first.createRunner).toHaveBeenCalledWith(
      expect.objectContaining({
        mechanism: 'appcontainer',
        appContainerName: init.appContainerName,
      }),
    )

    const otherIdentity = createSandboxService({
      platform: 'win32',
      env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' },
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'Cairn|D:\\other',
      probe: async () => capability(),
      createRunner: async () => runner,
    })
    expect((await otherIdentity.hostInit()).appContainerName).not.toBe(init.appContainerName)
    expect((await setup().service.hostInit()).appContainerName).toBeUndefined()
  })

  it('reports diagnostics without paths or user names', async () => {
    const { service } = setup()
    const diagnostics = await service.diagnostics()
    expect(diagnostics).toEqual({
      platform: 'win32',
      mechanism: 'restricted-token',
      policy: { profile: 'danger-full-access', network: 'internet' },
      unavailable: 'ask',
      capability: capability(),
    })
    const text = JSON.stringify(diagnostics)
    expect(text).not.toContain('someone')
    expect(text).not.toContain('AppData')
    // M6-05：诊断区分具体平台，其他平台归为 other
    expect((await setup({ platform: 'linux' }).service.diagnostics()).platform).toBe('linux')
    expect((await setup({ platform: 'darwin' }).service.diagnostics()).platform).toBe('darwin')
    expect((await setup({ platform: 'freebsd' }).service.diagnostics()).platform).toBe('other')
  })

  it('deletes the experimental AppContainer profile on cleanup only when named', async () => {
    const deleted: string[] = []
    const appContainer = setup({
      env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' },
      api: async () => nativeApi(deleted),
    })
    await appContainer.service.cleanup()
    expect(deleted).toHaveLength(1)
    expect(deleted[0]).toMatch(/^com\.cairn\.sandbox\./)

    const restricted = setup({ api: async () => nativeApi(deleted) })
    await restricted.service.cleanup()
    expect(deleted).toHaveLength(1)

    const missingApi = setup({
      env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' },
      api: async () => undefined,
    })
    await expect(missingApi.service.cleanup()).resolves.toBeUndefined()
  })

  it('passes the Linux sandbox path through the default probe and runner (ADR-0054)', async () => {
    const deleted: string[] = []
    // 未注入 probe/createRunner：走默认路径；helper 不存在时真实探测失败关闭，
    // 但 defaultProbe 与 defaultCreateRunner 内部的 linuxSandboxPath 透传分支已被执行。
    const service = createSandboxService({
      platform: 'linux',
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'x',
      linuxSandboxPath: '/opt/cairn/bin/cairn-linux-sandbox',
    })
    await expect(service.forCommands()).resolves.toBeUndefined()
    // defaultProbe 的透传分支同样执行（capability 惰性触发一次真实探测）
    expect(await service.capability()).toMatchObject({ available: false, supported: true })

    // 注入 probe + createRunner：捕获 defaultCreateRunner 透传给 shell 的实参
    const created: unknown[] = []
    const withRunner = createSandboxService({
      platform: 'linux',
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'x',
      linuxSandboxPath: '/opt/cairn/bin/cairn-linux-sandbox',
      probe: async () => capability({ mechanism: 'landlock', networkIsolated: true }),
      createRunner: async (input) => {
        created.push(input)
        return runner
      },
    })
    const commands = await withRunner.forCommands()
    expect(commands?.runner).toBe(runner)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      mechanism: 'landlock',
      capability: { mechanism: 'landlock' },
    })
    // landlock 机制不生成 AppContainer 名称
    expect((created[0] as { appContainerName?: string }).appContainerName).toBeUndefined()

    // AppContainer 实验机制（win32）下 defaultCreateRunner 生成配置名并透传 linuxSandboxPath
    const appContainerService = createSandboxService({
      platform: 'win32',
      env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' },
      settings: () => ({ locale: 'zh-CN', providers: [] }),
      identity: 'Cairn|/tmp/data',
      linuxSandboxPath: '/opt/cairn/bin/cairn-linux-sandbox',
      probe: async () => capability({ mechanism: 'appcontainer' }),
    })
    const acCommands = await appContainerService.forCommands()
    expect(acCommands?.runner.capability.mechanism).toBe('appcontainer')

    // cleanup 未注入 api 时走 loadSandboxNativeApi 回退（非 win32 返回 undefined，不删配置）
    const appContainer = setup({
      env: { CAIRN_SANDBOX_MECHANISM: 'appcontainer' },
    })
    await expect(appContainer.service.cleanup()).resolves.toBeUndefined()
    expect(deleted).toEqual([])
  })

  it('uses Seatbelt on macOS and marks probe failures as supported but unavailable', async () => {
    const probe = vi.fn(async () =>
      capability({
        mechanism: 'seatbelt',
        networkIsolated: true,
        checks: {
          restrictedToken: false,
          lowIntegrity: false,
          jobObject: false,
          appContainer: false,
          seatbelt: true,
        },
      }),
    )
    const mac = setup({ platform: 'darwin', probe })
    expect(await mac.service.diagnostics()).toMatchObject({
      platform: 'darwin',
      mechanism: 'seatbelt',
      capability: { mechanism: 'seatbelt', networkIsolated: true },
    })
    expect(probe).toHaveBeenCalledWith('seatbelt')

    const failedMac = setup({
      platform: 'darwin',
      probe: async () => {
        throw new Error('boom')
      },
    })
    expect(await failedMac.service.capability()).toMatchObject({
      supported: true,
      available: false,
      mechanism: 'none',
      checks: { seatbelt: false },
      reason: 'sandbox.probe_failed',
    })
  })
})
