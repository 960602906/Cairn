import { describe, expect, it } from 'vitest'
import type { JobObject } from '../job-object.js'
import { probeCapability } from './probe.js'
import type { SandboxNativeApi } from './windows-api.js'

const job = (): JobObject => ({
  assign: () => true,
  terminate: () => true,
  close: () => undefined,
})

function api(overrides: Partial<SandboxNativeApi> = {}): SandboxNativeApi {
  return {
    currentUserSid: () => 'S-1-5-21-1',
    createRestrictedToken: () => 1n,
    openInheritableFile: () => 2n,
    openNul: () => 3n,
    closeHandle: () => undefined,
    resumeThread: () => undefined,
    spawn: () => ({ pid: 1, process: 4n, thread: 5n }),
    hasExited: () => true,
    exitCode: () => 0,
    terminate: () => undefined,
    appContainer: () => ({ sid: 6n, sidString: 'S-1-15-2-1' }),
    deriveAppContainer: () => 6n,
    deleteAppContainer: () => undefined,
    sidFromString: () => 7n,
    sidToString: () => 'S-1-15-2-1',
    ...overrides,
  }
}

describe('probeCapability', () => {
  it('probes Linux via the helper, leaves unknown platforms unsupported, supports macOS Seatbelt', async () => {
    // helper 缺失：Linux 失败关闭，原因指向包装器不可用
    const linux = await probeCapability({ platform: 'linux', linuxSandboxPath: '/nonexistent' })
    expect(linux).toMatchObject({
      supported: true,
      available: false,
      mechanism: 'none',
      networkIsolated: false,
      checks: { landlock: false, seccomp: false },
      reason: 'sandbox.helper_unavailable',
    })
    // helper 报告 ABI 过旧（< 2）：内核缺少 Landlock，失败关闭
    const linuxOld = await probeCapability({
      platform: 'linux',
      linuxSandboxProbe: async () => ({ landlockAbi: 1, seccomp: true }),
    })
    expect(linuxOld).toMatchObject({
      available: false,
      mechanism: 'none',
      checks: { landlock: false, seccomp: true },
      reason: 'sandbox.landlock_abi_too_old',
    })
    // ABI 足够但 seccomp 不可用
    const linuxNoSeccomp = await probeCapability({
      platform: 'linux',
      linuxSandboxProbe: async () => ({ landlockAbi: 4, seccomp: false }),
    })
    expect(linuxNoSeccomp).toMatchObject({
      available: false,
      mechanism: 'none',
      checks: { landlock: true, seccomp: false },
      reason: 'sandbox.seccomp_unavailable',
    })
    // 探测本身崩溃：保守结果
    const linuxCrash = await probeCapability({
      platform: 'linux',
      linuxSandboxProbe: async () => {
        throw new Error('probe crash')
      },
    })
    expect(linuxCrash).toMatchObject({ available: false, reason: 'sandbox.helper_unavailable' })
    // helper 可用：Landlock + seccomp 生效，网络隔离真实
    const linuxOk = await probeCapability({
      platform: 'linux',
      linuxSandboxProbe: async () => ({ landlockAbi: 4, seccomp: true }),
    })
    expect(linuxOk).toMatchObject({
      supported: true,
      available: true,
      mechanism: 'landlock',
      networkIsolated: true,
      checks: { landlock: true, seccomp: true },
    })
    expect(await probeCapability({ platform: 'freebsd' })).toMatchObject({
      supported: false,
      reason: 'sandbox.platform_unsupported',
    })

    const macOk = await probeCapability({
      platform: 'darwin',
      seatbeltProbe: async () => true,
    })
    expect(macOk).toMatchObject({
      supported: true,
      available: true,
      mechanism: 'seatbelt',
      networkIsolated: true,
      checks: { seatbelt: true },
    })

    const macUnavailable = await probeCapability({
      platform: 'darwin',
      seatbeltProbe: async () => false,
    })
    expect(macUnavailable).toMatchObject({
      supported: true,
      available: false,
      mechanism: 'none',
      networkIsolated: false,
      checks: { seatbelt: false },
      reason: 'sandbox.seatbelt_unavailable',
    })

    const macThrows = await probeCapability({
      platform: 'darwin',
      seatbeltProbe: async () => {
        throw new Error('probe crash')
      },
    })
    expect(macThrows).toMatchObject({
      supported: true,
      available: false,
      reason: 'sandbox.seatbelt_unavailable',
    })
  })

  it('reports native API load failure on Windows', async () => {
    const capability = await probeCapability({ platform: 'win32', api: null })
    expect(capability).toMatchObject({
      supported: true,
      available: false,
      reason: 'sandbox.native_unavailable',
    })
  })

  it('requires the restricted token, low integrity and job object', async () => {
    const capability = await probeCapability({
      platform: 'win32',
      api: api(),
      jobFactory: async () => job(),
    })
    expect(capability).toMatchObject({
      available: true,
      mechanism: 'restricted-token',
      networkIsolated: false,
      checks: {
        restrictedToken: true,
        lowIntegrity: true,
        jobObject: true,
        appContainer: true,
      },
    })
  })

  it('fails closed without a token or job object', async () => {
    const noToken = await probeCapability({
      platform: 'win32',
      api: api({
        createRestrictedToken: () => {
          throw new Error('denied')
        },
      }),
      jobFactory: async () => job(),
    })
    expect(noToken).toMatchObject({
      available: false,
      mechanism: 'none',
      reason: 'sandbox.restricted_token_unavailable',
      checks: { restrictedToken: false, jobObject: true },
    })
    const noJob = await probeCapability({
      platform: 'win32',
      api: api(),
      jobFactory: async () => undefined,
    })
    expect(noJob).toMatchObject({ available: false, checks: { jobObject: false } })
  })

  it('selects AppContainer only when requested and available', async () => {
    const appcontainer = await probeCapability({
      platform: 'win32',
      api: api(),
      mechanism: 'appcontainer',
      jobFactory: async () => job(),
    })
    expect(appcontainer).toMatchObject({
      available: true,
      mechanism: 'appcontainer',
      networkIsolated: true,
    })
    const unavailable = await probeCapability({
      platform: 'win32',
      api: api({
        deriveAppContainer: () => {
          throw new Error('missing')
        },
      }),
      mechanism: 'appcontainer',
      jobFactory: async () => job(),
    })
    expect(unavailable).toMatchObject({
      available: true,
      mechanism: 'restricted-token',
      reason: 'sandbox.appcontainer_unavailable',
    })
  })

  it('reports AppContainer unavailable when restricted token also fails', async () => {
    const capability = await probeCapability({
      platform: 'win32',
      api: api({
        createRestrictedToken: () => {
          throw new Error('denied')
        },
        deriveAppContainer: () => {
          throw new Error('missing')
        },
      }),
      mechanism: 'appcontainer',
      jobFactory: async () => job(),
    })
    expect(capability).toMatchObject({
      available: false,
      reason: 'sandbox.appcontainer_unavailable',
    })
  })
})
