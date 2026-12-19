// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { AgentSummary, TeamDraftFields } from '@cairn/protocol'
import { TeamPatternSection } from './TeamSections.js'

const i18n = createI18n('zh-CN')

afterEach(cleanup)

const agent = (agentId: string, name: string): AgentSummary => ({
  agentId,
  name: { 'zh-CN': name },
  description: {},
  source: 'builtin',
  archived: false,
  status: 'published',
  version: 1,
  hasDraft: false,
  modelMode: 'inherit',
  updatedAt: 1,
})

const fields = (patch: Partial<TeamDraftFields> = {}): TeamDraftFields => ({
  name: { 'zh-CN': '团队' },
  description: {},
  coordinator: '',
  members: [],
  pattern: 'pipeline',
  pipeline: [],
  ...patch,
})

function renderSection(
  value: TeamDraftFields,
  agents: readonly AgentSummary[] = [],
): ReturnType<typeof vi.fn> {
  const onChange = vi.fn()
  render(
    <I18nextProvider i18n={i18n}>
      <TeamPatternSection
        fields={value}
        agents={agents}
        validation={undefined}
        onChange={onChange}
      />
    </I18nextProvider>,
  )
  return onChange
}

describe('TeamPatternSection', () => {
  it('does not add a pipeline stage when no coordinator or member can fill it', () => {
    // 审查循环的引用让「添加阶段」可用，但主控与成员都为空，阶段没有可用的 Agent。
    const onChange = renderSection(
      fields({
        reviewLoop: { maker: 'builtin.coder', checker: 'builtin.reviewer', maxRounds: 3 },
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: '添加阶段' }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ignores choosing the empty agent option in a review loop', () => {
    const onChange = renderSection(
      fields({
        pattern: 'review-loop',
        reviewLoop: { maker: 'builtin.coder', checker: 'builtin.reviewer', maxRounds: 3 },
      }),
      [agent('builtin.coder', '编程助手'), agent('builtin.reviewer', '审查员')],
    )
    fireEvent.change(screen.getByRole('combobox', { name: '执行者（maker）' }), {
      target: { value: '' },
    })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('creates a review loop when the first agent is chosen', () => {
    const onChange = renderSection(
      fields({ pattern: 'review-loop', coordinator: 'builtin.coder' }),
      [agent('builtin.coder', '编程助手'), agent('builtin.reviewer', '审查员')],
    )
    fireEvent.change(screen.getByRole('combobox', { name: '执行者（maker）' }), {
      target: { value: 'builtin.coder' },
    })
    expect(onChange).toHaveBeenCalledWith({
      reviewLoop: { maker: 'builtin.coder', checker: 'builtin.coder', maxRounds: 3 },
    })
  })
})
