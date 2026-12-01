import { describe, expect, it } from 'vitest'
import { sandboxPlatformSupport } from './platform.js'

describe('sandboxPlatformSupport', () => {
  it('Windows 与 macOS 支持命令沙箱', () => {
    expect(sandboxPlatformSupport('win32')).toEqual({ supported: true })
    expect(sandboxPlatformSupport('darwin')).toEqual({ supported: true })
  })

  it('Linux 明确不支持，并给出原因', () => {
    expect(sandboxPlatformSupport('linux')).toEqual({
      supported: false,
      reason: 'sandbox.platform_unsupported_linux',
    })
  })

  it('其他平台使用通用原因', () => {
    expect(sandboxPlatformSupport('freebsd')).toEqual({
      supported: false,
      reason: 'sandbox.platform_unsupported',
    })
  })
})
