// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { ProviderConfig, RunInspectResult, RunSnapshot } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { contextBreakdown, formatContextSharePercent } from '../context-breakdown.js'
import { formatCompactTokens } from '../format.js'
import type { SessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { TooltipProvider } from '../ui/index.js'
import { ContextUsage } from './ContextUsage.js'

afterEach(cleanup)

const capabilities = {
  contextWindow: 1_049_000,
  maxOutputTokens: 8_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsReasoning: false,
}

const providers: ProviderConfig[] = [
  {
    id: 'p1',
    kind: 'openai',
    displayName: '测试',
    baseUrl: 'https://example.com',
    models: [{ id: 'fast', ...capabilities }],
  },
]

const model = { providerId: 'p1', modelId: 'fast' }

const breakdownSnapshot = (patch: Partial<RunSnapshot> = {}): RunSnapshot => ({
  snapshotId: 'snap1',
  sessionId: 's1',
  runId: 'r1',
  agent: { id: 'builtin.coder', version: 1 },
  model,
  createdAt: 10,
  tokens: 100,
  systemPrompt: [
    { title: 'Base', text: 'base', tokens: 1800 },
    { title: 'Skills', text: 'skills', tokens: 423 },
    { title: 'Memory', text: 'memory', tokens: 662 },
  ],
  skills: [],
  tools: [{ name: 'read_file', description: 'read', tokens: 2400 }],
  history: { messages: 40, tokens: 245_000, preview: [] },
  compaction: { summary: 'a'.repeat(3048), coversTurns: ['t0', 't1'] },
  memory: {
    ids: ['m1', 'm2', 'm3'],
    entries: 9,
    dropped: 3,
    truncated: true,
    items: [
      { memoryId: 'm1', scope: 'session', content: '用户要简洁回复' },
      { memoryId: 'm2', scope: 'project', content: '项目固定使用 pnpm' },
      { memoryId: 'm3', scope: 'global', content: '提交信息用中文' },
      { memoryId: 'm4', scope: 'session', content: '第四条记忆' },
    ],
  },
  ...patch,
})

function renderUsage({
  tokens = 449_000,
  inspection,
}: {
  readonly tokens?: number | undefined
  readonly inspection?: RunInspectResult
} = {}) {
  const inspectRun = vi.fn(async () => undefined)
  const onOpenChange = vi.fn()
  const store = createStore<Record<string, unknown>>(() => ({
    inspectRun,
    settings: { providers },
    inspections:
      inspection === undefined
        ? {}
        : { 's1:root': { loading: false, result: inspection, error: undefined } },
  })) as unknown as SessionStore
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <TooltipProvider>
        <SessionStoreProvider store={store}>
          <ContextUsage
            sessionId="s1"
            model={model}
            tokens={tokens}
            open
            onOpenChange={onOpenChange}
          />
        </SessionStoreProvider>
      </TooltipProvider>
    </I18nextProvider>,
  )
  return { inspectRun, onOpenChange }
}

describe('ContextUsage popover', () => {
  it('renders the approved hero, estimate copy, sorted shares, and collapsed memory row', async () => {
    const snapshot = breakdownSnapshot()
    const breakdown = contextBreakdown(snapshot)
    const user = userEvent.setup()
    renderUsage({
      inspection: {
        tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
        snapshots: [snapshot],
        settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
      },
    })
    await user.click(screen.getByRole('button', { name: /上下文已用/ }))

    const popover = await screen.findByRole('dialog', { name: '上下文用量' })
    expect(within(popover).getByText('模型报告的占用')).toBeTruthy()
    expect(within(popover).getByText('43%')).toBeTruthy()
    expect(within(popover).getByText('449K')).toBeTruthy()
    expect(within(popover).getByText(/\/ 1049K tokens/)).toBeTruthy()

    expect(within(popover).getByText('构成估算')).toBeTruthy()
    expect(within(popover).getByText(`约 ${formatCompactTokens(breakdown.total)}`)).toBeTruthy()
    expect(within(popover).getByText('调用前的估算，与上方模型报告的用量口径不同。')).toBeTruthy()

    const breakdownList = within(popover).getByRole('list', { name: '上下文 token 明细' })
    const rows = within(breakdownList).getAllByRole('listitem')
    expect(rows).toHaveLength(breakdown.parts.length)
    breakdown.parts.forEach((part, index) => {
      const row = rows[index]!
      expect(row.textContent).toContain(formatCompactTokens(part.tokens))
      expect(row.textContent).toContain(formatContextSharePercent(part.tokens, breakdown.total))
    })
    expect(within(popover).queryByRole('img', { name: /上下文 token 占比/ })).toBeNull()

    const memoryToggle = within(popover).getByRole('button', { name: /^本轮注入的记忆/ })
    expect(memoryToggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(popover).getByText('9 条 · 3 条被裁剪')).toBeTruthy()
    expect(within(popover).queryByText('用户要简洁回复')).toBeNull()
    expect(within(popover).queryByText('m1')).toBeNull()
  })

  it('expands and collapses the injected memory list without showing memory ids', async () => {
    const user = userEvent.setup()
    renderUsage({
      inspection: {
        tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
        snapshots: [breakdownSnapshot()],
        settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
      },
    })
    await user.click(screen.getByRole('button', { name: /上下文已用/ }))
    const popover = await screen.findByRole('dialog', { name: '上下文用量' })
    const memoryToggle = within(popover).getByRole('button', { name: /^本轮注入的记忆/ })

    await user.click(memoryToggle)
    expect(memoryToggle.getAttribute('aria-expanded')).toBe('true')
    const list = within(popover).getByRole('list', { name: '本轮注入的记忆' })
    expect(within(list).getByText('用户要简洁回复')).toBeTruthy()
    expect(within(list).getByText('项目固定使用 pnpm')).toBeTruthy()
    expect(within(list).queryByText('m1')).toBeNull()

    await user.click(memoryToggle)
    expect(memoryToggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(popover).queryByRole('list', { name: '本轮注入的记忆' })).toBeNull()
  })

  it('renders memory count without dropped suffix when dropped is 0', async () => {
    const user = userEvent.setup()
    renderUsage({
      inspection: {
        tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
        snapshots: [
          breakdownSnapshot({
            memory: {
              ids: ['m1', 'm2'],
              entries: 2,
              dropped: 0,
              truncated: false,
              items: [
                { memoryId: 'm1', scope: 'session', content: '用户要简洁回复' },
                { memoryId: 'm2', scope: 'project', content: '项目固定使用 pnpm' },
              ],
            },
          }),
        ],
        settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
      },
    })
    await user.click(screen.getByRole('button', { name: /上下文已用/ }))
    const popover = await screen.findByRole('dialog', { name: '上下文用量' })
    expect(within(popover).getByText('2 条')).toBeTruthy()
  })

  it('expands and collapses injected scoped rules with dropped count', async () => {
    const user = userEvent.setup()
    renderUsage({
      inspection: {
        tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
        snapshots: [
          breakdownSnapshot({
            rules: {
              files: [
                {
                  relPath: 'packages/core/AGENTS.md',
                  kind: 'directory',
                  origin: 'agents-md',
                  sha256: 'a'.repeat(64),
                  bytes: 120,
                  truncated: false,
                },
                {
                  relPath: '.cairn/rules/sql.md',
                  kind: 'path',
                  origin: 'cairn',
                  sha256: 'b'.repeat(64),
                  bytes: 4096,
                  truncated: true,
                },
              ],
              dropped: 1,
              totalBytes: 4216,
              truncated: true,
            },
          }),
        ],
        settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
      },
    })
    await user.click(screen.getByRole('button', { name: /上下文已用/ }))
    const popover = await screen.findByRole('dialog', { name: '上下文用量' })
    const rulesToggle = within(popover).getByRole('button', { name: /^本轮注入的按需规则/ })
    expect(rulesToggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(popover).getByText('2 份 · 1 份被裁剪')).toBeTruthy()
    expect(within(popover).queryByText('packages/core/AGENTS.md')).toBeNull()

    await user.click(rulesToggle)
    expect(rulesToggle.getAttribute('aria-expanded')).toBe('true')
    const list = within(popover).getByRole('list', { name: '本轮注入的按需规则' })
    expect(within(list).getByText('packages/core/AGENTS.md')).toBeTruthy()
    expect(within(list).getByText('.cairn/rules/sql.md')).toBeTruthy()

    await user.click(rulesToggle)
    expect(rulesToggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(popover).queryByRole('list', { name: '本轮注入的按需规则' })).toBeNull()
  })

  it('renders scoped rules count without dropped suffix when dropped is 0', async () => {
    const user = userEvent.setup()
    renderUsage({
      inspection: {
        tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
        snapshots: [
          breakdownSnapshot({
            rules: {
              files: [
                {
                  relPath: 'packages/core/AGENTS.md',
                  kind: 'directory',
                  origin: 'agents-md',
                  sha256: 'a'.repeat(64),
                  bytes: 120,
                  truncated: false,
                },
              ],
              dropped: 0,
              totalBytes: 120,
              truncated: false,
            },
          }),
        ],
        settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
      },
    })
    await user.click(screen.getByRole('button', { name: /上下文已用/ }))
    const popover = await screen.findByRole('dialog', { name: '上下文用量' })
    expect(within(popover).getByText('1 份')).toBeTruthy()
  })
})
