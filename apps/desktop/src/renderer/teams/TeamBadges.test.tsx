// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { TeamSource } from '@cairn/protocol'
import { TeamOriginBadge } from './TeamBadges.js'

const i18n = createI18n('zh-CN')

afterEach(cleanup)

function renderBadge(source: TeamSource): string {
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <TeamOriginBadge source={source} />
    </I18nextProvider>,
  )
  return container.textContent ?? ''
}

describe('TeamOriginBadge', () => {
  it('hides user templates', () => {
    expect(renderBadge('user')).toBe('')
  })

  it.each([
    ['builtin', '内置'],
    ['official', '官方'],
    ['third-party', '第三方'],
    ['local', '本地文件'],
  ] as const)('labels %s teams', (source, label) => {
    cleanup()
    expect(renderBadge(source)).toContain(label)
  })
})
