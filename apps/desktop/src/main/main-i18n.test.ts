import { describe, expect, it } from 'vitest'
import { mainT } from './main-i18n.js'

describe('mainT', () => {
  it('translates main-process notifications with parameters', () => {
    expect(
      mainT('zh-CN', 'notification.autoFix.gaveUp', { target: 'acme/app#7', attempts: 3 }),
    ).toBe('acme/app#7 · 已尝试 3 次，停止自动修复')
    expect(mainT('en-US', 'notification.activity.approval', { agent: 'Coder' })).toBe(
      'Coder · Approval needed',
    )
  })

  it('translates the close confirmation without plural forms', () => {
    expect(mainT('zh-CN', 'close.running', { running: 2 })).toBe('还有 2 个会话正在运行。')
    expect(mainT('en-US', 'close.running', { running: 2 })).toBe(
      '2 conversations are still running.',
    )
  })
})
