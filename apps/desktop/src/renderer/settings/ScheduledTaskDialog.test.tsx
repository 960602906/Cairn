// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { ScheduledTask } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { SessionStoreProvider } from '../store-context.js'
import type { SessionStore } from '../session-store.js'
import { ScheduledTaskDialog } from './ScheduledTaskDialog.js'

const i18n = createI18n('zh-CN')

const baseTask: ScheduledTask = {
  taskId: 't1',
  title: '夜间构建摘要',
  projectPath: '/work',
  prompt: '汇总构建',
  permissionMode: 'auto',
  agent: { id: 'agent-1', version: 1 },
  model: { providerId: 'p1', modelId: 'm1' },
  spec: { kind: 'cron', expression: '0 22 * * *' },
  enabled: true,
  nextRunAt: Date.now() + 86_400_000,
  runCount: 21,
  lastStatus: 'skipped',
  createdAt: 1,
  updatedAt: 1,
}

function makeStore(overrides: Record<string, unknown> = {}) {
  return createStore<Record<string, unknown>>(() => ({
    createSchedule: vi.fn(async () => ({ ok: true, result: baseTask })),
    updateSchedule: vi.fn(async () => ({ ok: true, result: baseTask })),
    previewSchedule: vi.fn(async () => ({
      ok: true,
      result: { runs: [Date.now() + 86_400_000] },
    })),
    agents: [
      {
        agentId: 'agent-1',
        name: { 'zh-CN': '代码审阅', 'en-US': 'Review' },
        description: { 'zh-CN': '', 'en-US': '' },
        source: { kind: 'builtin', id: 'builtin' },
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ],
    settings: {
      providers: [
        {
          id: 'p1',
          displayName: '供应商一',
          kind: 'vendor',
          models: [
            {
              id: 'm1',
              displayName: '快',
              enabled: true,
              contextWindow: 128_000,
              supportsTools: true,
              supportsReasoning: false,
            },
          ],
        },
      ],
    },
    projects: [{ projectId: 'p1', name: 'desktop', path: '/work' }],
    ...overrides,
  })) as unknown as SessionStore
}

afterEach(cleanup)

describe('ScheduledTaskDialog agent/model round-trip', () => {
  it('edit keeps agent and model when advanced is untouched', async () => {
    const store = makeStore()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            task={baseTask}
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      expect(store.getState().updateSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: 't1',
          agent: { id: 'agent-1', version: 1 },
          model: { providerId: 'p1', modelId: 'm1' },
        }),
      )
    })
  })
})
