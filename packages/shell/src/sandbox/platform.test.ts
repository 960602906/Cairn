import { describe, expect, it } from 'vitest'
import { sandboxPlatformSupport } from './platform.js'

describe('sandboxPlatformSupport', () => {
  it('Windows、macOS 与 Linux 提供命令沙箱', () => {
    expect(sandboxPlatformSupport('win32')).toEqual({ supported: true })
    expect(sandboxPlatformSupport('darwin')).toEqual({ supported: true })
    expect(sandboxPlatformSupport('linux')).toEqual({ supported: true })
  })

  it('其他平台使用通用原因', () => {
    expect(sandboxPlatformSupport('freebsd')).toEqual({
      supported: false,
      reason: 'sandbox.platform_unsupported',
    })
  })
})
