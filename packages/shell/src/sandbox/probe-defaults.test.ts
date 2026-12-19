import { describe, expect, it, vi } from 'vitest'

const loadCalls = vi.hoisted(() => [] as NodeJS.Platform[])

vi.mock('./windows-api.js', () => ({
  loadSandboxNativeApi: async (platform: NodeJS.Platform) => {
    loadCalls.push(platform)
    return {
      createRestrictedToken: () => 1n,
      closeHandle: () => undefined,
      deriveAppContainer: () => 2n,
    }
  },
}))

vi.mock('./job.js', () => ({
  createSandboxJob: async () => undefined,
}))

const { probeCapability } = await import('./probe.js')

describe('probeCapability 的默认参数', () => {
  it('不传平台时使用当前平台，不传 api 时按平台加载', async () => {
    const capability = await probeCapability({ api: null })
    if (process.platform === 'win32') {
      expect(capability).toMatchObject({ supported: true, reason: 'sandbox.native_unavailable' })
    } else if (process.platform === 'darwin') {
      expect(capability).toMatchObject({ supported: true })
    } else if (process.platform === 'linux') {
      // Linux 通过 helper 探测；CI 容器没有 Landlock 时失败关闭而不是声称可用
      expect(capability).toMatchObject({ supported: true, available: false })
    } else {
      expect(capability).toMatchObject({
        supported: false,
        reason: 'sandbox.platform_unsupported',
      })
    }
    expect(loadCalls).toEqual([])

    const loaded = await probeCapability({ platform: 'win32' })
    expect(loadCalls).toEqual(['win32'])
    // 默认 jobFactory 不可用：受限令牌可用但作业对象不可用，整体不可用
    expect(loaded).toMatchObject({
      available: false,
      checks: { restrictedToken: true, lowIntegrity: true, jobObject: false },
      reason: 'sandbox.restricted_token_unavailable',
    })
  })
})
