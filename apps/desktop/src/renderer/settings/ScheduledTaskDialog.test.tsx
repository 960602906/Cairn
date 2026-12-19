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

  it('create submits weekdays cron after full-access confirm', async () => {
    const createSchedule = vi.fn(async () => ({ ok: true, result: baseTask }))
    const store = makeStore({ createSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    await userEvent.type(screen.getByLabelText('名称'), '晨间摘要')
    await userEvent.type(screen.getByLabelText('Prompt'), '汇总变更')
    await userEvent.click(screen.getByRole('radio', { name: '完全访问' }))
    await userEvent.click(
      screen.getByRole('checkbox', { name: /我明白这个任务会以完全访问权限运行/ }),
    )
    await userEvent.click(screen.getByRole('button', { name: '创建' }))

    await waitFor(() => {
      expect(createSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '晨间摘要',
          permissionMode: 'full-access',
          spec: expect.objectContaining({ kind: 'cron', expression: '0 9 * * *' }),
        }),
      )
    })
  })

  it('creates a one-time schedule', async () => {
    const createSchedule = vi.fn(async () => ({ ok: true, result: baseTask }))
    const store = makeStore({ createSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.type(screen.getByLabelText('名称'), '一次性')
    await userEvent.type(screen.getByLabelText('Prompt'), 'run')
    await userEvent.click(screen.getByRole('radio', { name: '一次性' }))
    await userEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => {
      expect(createSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ spec: { kind: 'once', at: expect.any(Number) } }),
      )
    })
  })

  it('edits a one-time task', async () => {
    const updateSchedule = vi.fn(async () => ({ ok: true, result: baseTask }))
    const onceTask = {
      ...baseTask,
      spec: { kind: 'once' as const, at: Date.now() + 3_600_000 },
    }
    const store = makeStore({ updateSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            task={onceTask}
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      expect(updateSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 't1', spec: expect.objectContaining({ kind: 'once' }) }),
      )
    })
  })

  it('creates a custom cron schedule', async () => {
    const createSchedule = vi.fn(async () => ({ ok: true, result: baseTask }))
    const store = makeStore({ createSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.type(screen.getByLabelText('名称'), '自定义')
    await userEvent.type(screen.getByLabelText('Prompt'), 'run')
    await userEvent.selectOptions(screen.getByLabelText('频率'), 'custom')
    const cron = screen.getByLabelText('Cron 表达式')
    await userEvent.clear(cron)
    await userEvent.type(cron, '0 9 * * 1-5')
    await userEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => {
      expect(createSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ spec: { kind: 'cron', expression: '0 9 * * 1-5' } }),
      )
    })
  })

  it('creates an hourly cron schedule', async () => {
    const createSchedule = vi.fn(async () => ({ ok: true, result: baseTask }))
    const store = makeStore({ createSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.type(screen.getByLabelText('名称'), '小时报')
    await userEvent.type(screen.getByLabelText('Prompt'), 'tick')
    await userEvent.selectOptions(screen.getByLabelText('频率'), 'hourly')
    await userEvent.clear(screen.getByLabelText('间隔（小时）'))
    await userEvent.type(screen.getByLabelText('间隔（小时）'), '4')
    await userEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => {
      expect(createSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          spec: { kind: 'cron', expression: '0 */4 * * *' },
        }),
      )
    })
  })

  it('shows preview errors from the host', async () => {
    const store = makeStore({
      previewSchedule: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'schedule.invalid_spec' },
      })),
    })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.type(screen.getByLabelText('名称'), 'X')
    await userEvent.type(screen.getByLabelText('Prompt'), 'Y')
    await waitFor(
      () => {
        expect(screen.getByText(/无效|invalid/i)).toBeTruthy()
      },
      { timeout: 3000 },
    )
  })

  it('disables save for past one-time schedules and unconfirmed full-access', async () => {
    const pastTask = {
      ...baseTask,
      spec: { kind: 'once' as const, at: Date.now() - 60_000 },
    }
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={makeStore()}>
          <ScheduledTaskDialog
            open
            task={pastTask}
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)

    cleanup()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={makeStore()}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('radio', { name: '完全访问' }))
    expect((screen.getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('surfaces translated save errors', async () => {
    const createSchedule = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'schedule.invalid_spec' },
    }))
    const store = makeStore({ createSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.type(screen.getByLabelText('名称'), 'X')
    await userEvent.type(screen.getByLabelText('Prompt'), 'Y')
    await userEvent.click(screen.getByRole('button', { name: '创建' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })

  it('submits worktree: true when the isolated worktree switch is toggled on', async () => {
    const createSchedule = vi.fn(async () => ({ ok: true as const, task: {} as never }))
    const store = makeStore({ createSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.type(screen.getByLabelText('名称'), '隔离定时')
    await userEvent.type(screen.getByLabelText('Prompt'), '跑巡检')
    await userEvent.click(screen.getByRole('switch', { name: '在独立 Worktree 中运行' }))
    await userEvent.click(screen.getByRole('button', { name: '创建' }))
    expect(createSchedule).toHaveBeenCalledWith(expect.objectContaining({ worktree: true }))
  })

  it('submits worktree: false when editing a worktree task and toggling it off', async () => {
    const updateSchedule = vi.fn(async () => ({ ok: true as const, task: {} as never }))
    const store = makeStore({ updateSchedule })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ScheduledTaskDialog
            open
            task={{
              taskId: 't-wt',
              title: '旧隔离任务',
              projectPath: '/work',
              prompt: '巡检',
              permissionMode: 'read-only',
              spec: { kind: 'cron', expression: '0 9 * * *' },
              enabled: true,
              worktree: true,
              runCount: 0,
              createdAt: 1,
              updatedAt: 1,
            }}
            projects={[{ projectId: 'p1', name: 'desktop', path: '/work', createdAt: 1 }]}
            onOpenChange={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('switch', { name: '在独立 Worktree 中运行' }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(updateSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 't-wt', worktree: false }),
    )
  })
})
