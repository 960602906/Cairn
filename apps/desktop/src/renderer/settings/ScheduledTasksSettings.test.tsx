// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { ScheduledTask } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { ScheduledTasksSettings } from './ScheduledTasksSettings.js'

const i18n = createI18n('zh-CN')

const task: ScheduledTask = {
  taskId: 't1',
  title: '每日整理',
  projectPath: '/work',
  prompt: '整理昨天的提交',
  permissionMode: 'read-only',
  spec: { kind: 'cron', expression: '0 9 * * 1-5' },
  enabled: true,
  nextRunAt: Date.parse('2026-12-02T09:00:00+08:00'),
  lastStatus: 'completed',
  runCount: 3,
  createdAt: 1,
  updatedAt: 1,
}

const projects = [{ projectId: 'p1', name: 'Demo', path: '/work' }]

function makeStore(overrides: Record<string, unknown> = {}) {
  return createStore<Record<string, unknown>>(() => ({
    schedule: [task],
    scheduleLoaded: true,
    projects,
    refreshSchedule: vi.fn(async () => undefined),
    runScheduleNow: vi.fn(async () => ({ ok: true, result: { sessionId: 's1' } })),
    setScheduleEnabled: vi.fn(async () => ({ ok: true, result: task })),
    removeSchedule: vi.fn(async () => ({ ok: true, result: undefined })),
    createSchedule: vi.fn(async () => ({ ok: true, result: task })),
    updateSchedule: vi.fn(async () => ({ ok: true, result: task })),
    previewSchedule: vi.fn(async () => ({
      ok: true,
      result: { runs: [Date.parse('2026-12-02T09:00:00+08:00')] },
    })),
    agents: [],
    settings: { providers: [] },
    ...overrides,
  })) as unknown as SessionStore
}

const wrap = (ui: ReactNode, store = makeStore()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
    </I18nextProvider>,
  )

afterEach(cleanup)

describe('ScheduledTasksSettings（ADR-0053）', () => {
  it('列出任务、项目、计划与最近状态', async () => {
    wrap(<ScheduledTasksSettings />)
    expect(await screen.findByText('每日整理')).toBeTruthy()
    expect(screen.getByText(/Demo/)).toBeTruthy()
    expect(screen.getByText(/工作日 09:00/)).toBeTruthy()
    expect(screen.getByText(/已完成/)).toBeTruthy()
  })

  it('说明错过的 Cron 触发不会自动补跑且可以手动运行', async () => {
    const store = makeStore({
      schedule: [
        {
          ...task,
          lastStatus: 'skipped',
          recentRuns: [
            {
              runId: 'r1',
              taskId: task.taskId,
              scheduledFor: Date.parse('2026-12-01T09:00:00+08:00'),
              status: 'skipped',
              detail: 'missed',
              startedAt: Date.parse('2026-12-01T10:00:00+08:00'),
            },
          ],
        },
      ],
    })
    wrap(<ScheduledTasksSettings />, store)

    expect(await screen.findByText(/应用关闭期间错过/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '运行一次' }))
    expect(store.getState().runScheduleNow).toHaveBeenCalledWith(task.taskId)
  })

  it('显示空状态', async () => {
    wrap(<ScheduledTasksSettings />, makeStore({ schedule: [], scheduleLoaded: true }))
    expect(await screen.findByText('还没有定时任务')).toBeTruthy()
  })

  it('运行一次与启停调用对应动作', async () => {
    const store = makeStore()
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')

    await userEvent.click(screen.getByRole('button', { name: '运行一次' }))
    expect(store.getState().runScheduleNow).toHaveBeenCalledWith('t1')

    await userEvent.click(screen.getByRole('switch', { name: '启用' }))
    expect(store.getState().setScheduleEnabled).toHaveBeenCalledWith('t1', false)
  })

  it('删除前确认，确认后调用删除', async () => {
    const store = makeStore()
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')

    await userEvent.click(screen.getByRole('button', { name: '删除' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('删除“每日整理”？')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: '删除' }))
    expect(store.getState().removeSchedule).toHaveBeenCalledWith('t1')
  })

  it('运行一次与启停失败时显示错误', async () => {
    const store = makeStore({
      runScheduleNow: vi.fn(async () => ({
        ok: false,
        error: { code: 'schedule.not_found' },
      })),
      setScheduleEnabled: vi.fn(async () => ({
        ok: false,
        error: { code: 'schedule.closed' },
      })),
    })
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')

    await userEvent.click(screen.getByRole('button', { name: '运行一次' }))
    expect((await screen.findByRole('alert')).textContent).toContain('找不到该任务')
    await userEvent.click(screen.getByRole('switch', { name: '启用' }))
    expect((await screen.findByRole('alert')).textContent).toContain('正在退出')
  })

  it('删除失败时显示错误并保留确认框', async () => {
    const store = makeStore({
      removeSchedule: vi.fn(async () => ({
        ok: false,
        error: { code: 'schedule.not_found' },
      })),
    })
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')

    await userEvent.click(screen.getByRole('button', { name: '删除' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(document.body.textContent).toContain('找不到该任务'))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('取消删除关闭确认框', async () => {
    wrap(<ScheduledTasksSettings />)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getByRole('button', { name: '删除' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('空状态的新建按钮打开对话框', async () => {
    wrap(<ScheduledTasksSettings />, makeStore({ schedule: [], scheduleLoaded: true }))
    expect(await screen.findByText('还没有定时任务')).toBeTruthy()
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[1]!)
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('已启用且已安排、从未运行显示尚未运行', async () => {
    wrap(
      <ScheduledTasksSettings />,
      makeStore({
        schedule: [{ ...task, lastStatus: undefined, runCount: 0 }],
      }),
    )
    expect(await screen.findByText(/尚未运行/)).toBeTruthy()
  })

  it('一次性与停用任务显示对应摘要', async () => {
    wrap(
      <ScheduledTasksSettings />,
      makeStore({
        schedule: [
          {
            ...task,
            spec: { kind: 'once', at: Date.parse('2026-12-02T09:00:00+08:00') },
            enabled: false,
            nextRunAt: undefined,
            lastStatus: undefined,
          },
        ],
      }),
    )
    expect(await screen.findByText(/，一次/)).toBeTruthy()
    expect(screen.getByText(/已停用/)).toBeTruthy()
  })

  it('未知项目回退到路径，已安排未运行显示尚未运行', async () => {
    wrap(
      <ScheduledTasksSettings />,
      makeStore({
        schedule: [
          {
            ...task,
            projectPath: '/unknown',
            lastStatus: undefined,
            nextRunAt: Date.parse('2026-12-02T09:00:00+08:00'),
          },
        ],
      }),
    )
    expect(await screen.findByText(/\/unknown/)).toBeTruthy()
    expect(screen.getByText(/尚未运行/)).toBeTruthy()
    expect(screen.queryByText(/未安排/)).toBeNull()
  })

  it('加载中不显示空状态', () => {
    wrap(<ScheduledTasksSettings />, makeStore({ schedule: [], scheduleLoaded: false }))
    expect(screen.queryByText('还没有定时任务')).toBeNull()
  })

  it('创建对话框提交完整输入', async () => {
    const store = makeStore()
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')

    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.clear(screen.getByLabelText('名称'))
    await userEvent.type(screen.getByLabelText('名称'), '周报')
    await userEvent.clear(screen.getByLabelText('Prompt'))
    await userEvent.type(screen.getByLabelText('Prompt'), '生成本周周报')
    await userEvent.click(screen.getByRole('button', { name: '创建' }))

    await waitFor(() => {
      expect(store.getState().createSchedule).toHaveBeenCalledWith({
        title: '周报',
        projectPath: '/work',
        prompt: '生成本周周报',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'read-only',
        enabled: true,
      })
    })
  })

  it('完全访问必须勾选确认后才能保存', async () => {
    wrap(<ScheduledTasksSettings />)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.clear(screen.getByLabelText('名称'))
    await userEvent.type(screen.getByLabelText('名称'), '高风险任务')
    await userEvent.clear(screen.getByLabelText('Prompt'))
    await userEvent.type(screen.getByLabelText('Prompt'), '执行任务')
    await userEvent.click(screen.getByRole('radio', { name: /完全访问/ }))

    const save = screen.getByRole('button', { name: '创建' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(screen.getByRole('checkbox'))
    expect((save as HTMLButtonElement).disabled).toBe(false)
  })

  it('非法 Cron 在预览区显示错误', async () => {
    const store = makeStore({
      previewSchedule: vi.fn(async () => ({
        ok: false,
        error: { code: 'schedule.invalid_spec' },
      })),
    })
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.selectOptions(screen.getByLabelText('频率'), 'custom')
    const cron = screen.getByLabelText('Cron 表达式')
    await userEvent.clear(cron)
    await userEvent.type(cron, 'bad cron')

    expect(await screen.findByText(/计划无效/)).toBeTruthy()
  })

  it('必填项为空时禁用保存', async () => {
    wrap(<ScheduledTasksSettings />)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    const save = screen.getByRole('button', { name: '创建' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('名称'), '任务')
    expect(save.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Prompt'), '内容')
    expect(save.disabled).toBe(false)
  })

  it('没有项目时禁用保存', async () => {
    wrap(<ScheduledTasksSettings />, makeStore({ projects: [] }))
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.type(screen.getByLabelText('名称'), '任务')
    await userEvent.type(screen.getByLabelText('Prompt'), '内容')
    expect((screen.getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('一次性计划提交本地时间，过去时间时禁用保存', async () => {
    const store = makeStore()
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.type(screen.getByLabelText('名称'), '一次性任务')
    await userEvent.type(screen.getByLabelText('Prompt'), '执行一次')
    await userEvent.click(screen.getByRole('radio', { name: '一次性' }))

    fireEvent.change(screen.getByLabelText('日期'), { target: { value: '2020-01-01' } })
    fireEvent.change(screen.getByLabelText('时间'), { target: { value: '09:00' } })
    expect((screen.getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(true)

    const futureYear = new Date().getFullYear() + 1
    fireEvent.change(screen.getByLabelText('日期'), { target: { value: `${futureYear}-12-02` } })
    await userEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => {
      expect(store.getState().createSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          spec: { kind: 'once', at: new Date(futureYear, 11, 2, 9, 0).getTime() },
        }),
      )
    })
  })

  it('保存失败时就地显示错误', async () => {
    const store = makeStore({
      createSchedule: vi.fn(async () => ({
        ok: false,
        error: { code: 'schedule.invalid_spec' },
      })),
    })
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.type(screen.getByLabelText('名称'), '任务')
    await userEvent.type(screen.getByLabelText('Prompt'), '内容')
    await userEvent.click(screen.getByRole('button', { name: '创建' }))

    expect((await screen.findByRole('alert')).textContent).toContain('计划无效')
  })

  it('切换项目、权限与启用后提交', async () => {
    const store = makeStore({
      projects: [
        { projectId: 'p1', name: 'Demo', path: '/work' },
        { projectId: 'p2', name: 'Other', path: '/other' },
      ],
    })
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.type(screen.getByLabelText('名称'), '任务')
    await userEvent.type(screen.getByLabelText('Prompt'), '内容')
    await userEvent.selectOptions(screen.getByLabelText('项目'), '/other')
    await userEvent.click(screen.getByRole('radio', { name: /自动放行/ }))
    expect(screen.getByText(/直接放行/)).toBeTruthy()

    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getAllByRole('switch')[0]!)
    await userEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => {
      expect(store.getState().createSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          projectPath: '/other',
          permissionMode: 'auto',
          enabled: false,
        }),
      )
    })
  })

  it('预览为空时显示提示', async () => {
    const store = makeStore({
      previewSchedule: vi.fn(async () => ({ ok: true, result: { runs: [] } })),
    })
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await waitFor(() => expect(store.getState().previewSchedule).toHaveBeenCalled())
    expect(await screen.findByText('填写有效的计划后显示预览。')).toBeTruthy()
  })

  it('预览成功显示未来时间', async () => {
    const store = makeStore()
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await waitFor(() => expect(store.getState().previewSchedule).toHaveBeenCalled())
    expect(await screen.findByText(/接下来/)).toBeTruthy()
  })

  it('空 Cron 禁用保存并清空预览', async () => {
    wrap(<ScheduledTasksSettings />)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.type(screen.getByLabelText('名称'), '任务')
    await userEvent.type(screen.getByLabelText('Prompt'), '内容')
    await userEvent.selectOptions(screen.getByLabelText('频率'), 'custom')
    await userEvent.clear(screen.getByLabelText('Cron 表达式'))
    expect((screen.getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(true)
    expect(await screen.findByText('填写有效的计划后显示预览。')).toBeTruthy()
  })

  it('取消关闭对话框', async () => {
    wrap(<ScheduledTasksSettings />)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('关闭后忽略迟到的预览结果', async () => {
    wrap(<ScheduledTasksSettings />)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getAllByRole('button', { name: '新建定时任务' })[0]!)
    await userEvent.selectOptions(screen.getByLabelText('频率'), 'custom')
    const cron = screen.getByLabelText('Cron 表达式')
    await userEvent.clear(cron)
    await userEvent.type(cron, '0 9 * * *')
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('编辑任务提交 update 并带上 taskId', async () => {
    const store = makeStore()
    wrap(<ScheduledTasksSettings />, store)
    await screen.findByText('每日整理')
    await userEvent.click(screen.getByRole('button', { name: '编辑' }))
    await userEvent.clear(screen.getByLabelText('名称'))
    await userEvent.type(screen.getByLabelText('名称'), '新的名称')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(store.getState().updateSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 't1', title: '新的名称' }),
      )
    })
  })

  it('失败状态显示红色与最近失败详情，手动运行被跳过时给出提示', async () => {
    const store = makeStore({
      schedule: [
        {
          ...task,
          taskId: 't-fail',
          lastStatus: 'failed',
          recentRuns: [
            {
              taskId: 't-fail',
              runKey: 'rk1',
              status: 'failed',
              detail: '执行超时',
              startedAt: 1,
              finishedAt: 2,
            },
          ],
        },
      ],
      runScheduleNow: vi.fn(async () => ({ ok: true as const, result: {} })),
    })
    wrap(<ScheduledTasksSettings />, store)
    const status = await screen.findByText('失败')
    expect(status.className).toContain('text-danger')
    expect(screen.getByText('执行超时')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '运行一次' }))
    expect((await screen.findByRole('status')).textContent).toContain(
      '已有运行中的任务，本次手动触发已跳过或延后。',
    )
  })
})
