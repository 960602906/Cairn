import { expect, test } from './app.js'
import { chatRequests, configureProvider, projectDir, rpc } from './session.js'
import type { ScheduledTask, SessionSummary } from '@cairn/protocol'
import { startMockModel } from '../scripts/mock-model.js'

test.describe('定时任务（ADR-0053）', () => {
  test('一次性任务到点新建普通会话、发送 Prompt 并自动停用', async ({ launch, userData }) => {
    test.setTimeout(120_000)
    const mock = await startMockModel({ reply: '定时任务完成' })
    try {
      const { window } = await launch()
      await configureProvider(window, mock.baseUrl, 'test-key')
      await window.reload()

      const projectPath = projectDir(userData)
      await rpc<{ sessionId: string }>(window, 'session.create', {
        projectPath,
        title: '临时会话',
      })

      const at = Date.now() + 3_000
      const created = await rpc<ScheduledTask>(window, 'schedule.create', {
        title: '定时整理',
        projectPath,
        prompt: '整理昨天的提交并生成报告',
        spec: { kind: 'once', at },
        permissionMode: 'read-only',
        enabled: true,
      })
      expect(created.taskId).toBeTruthy()
      expect(created.nextRunAt).toBe(at)

      await expect
        .poll(
          async () => {
            const result = await rpc<{ tasks: ScheduledTask[] }>(window, 'schedule.list', {})
            return result.tasks[0]?.runCount ?? 0
          },
          { timeout: 30_000 },
        )
        .toBeGreaterThan(0)

      await expect
        .poll(
          async () => {
            const result = await rpc<{ tasks: ScheduledTask[] }>(window, 'schedule.list', {})
            return result.tasks[0]?.lastStatus
          },
          { timeout: 30_000 },
        )
        .toBe('completed')

      const tasks = (await rpc<{ tasks: ScheduledTask[] }>(window, 'schedule.list', {})).tasks
      expect(tasks[0]).toMatchObject({
        enabled: false,
        runCount: 1,
        lastStatus: 'completed',
      })
      expect(tasks[0]?.nextRunAt).toBeUndefined()
      expect(tasks[0]?.lastSessionId).toBeTruthy()
      expect(tasks[0]?.recentRuns?.[0]).toMatchObject({
        status: 'completed',
        sessionId: tasks[0]?.lastSessionId,
      })

      const sessions = (await rpc<{ sessions: SessionSummary[] }>(window, 'session.list', {}))
        .sessions
      const scheduled = sessions.find((session) => session.title === '定时整理')
      expect(scheduled).toMatchObject({ kind: 'normal' })

      // 定时任务会话是普通会话：用户可以直接继续追问。
      const continued = await rpc<{ messageId: string }>(window, 'session.prompt', {
        sessionId: scheduled!.sessionId,
        content: [{ type: 'text', text: '继续整理' }],
      })
      expect(continued.messageId).toBeTruthy()

      const prompts = chatRequests(mock.requests)
      expect(
        prompts.some((request) => JSON.stringify(request).includes('整理昨天的提交并生成报告')),
      ).toBe(true)
    } finally {
      await mock.close()
    }
  })

  test('应用关闭期间不触发，启动后停用错过的一次性任务', async ({ launch, userData }) => {
    test.setTimeout(120_000)
    const first = await launch()
    const projectPath = projectDir(userData)
    await rpc<{ sessionId: string }>(first.window, 'session.create', {
      projectPath,
      title: '临时会话',
    })

    const at = Date.now() + 5_000
    await rpc<ScheduledTask>(first.window, 'schedule.create', {
      title: '关闭期间',
      projectPath,
      prompt: '不应该运行',
      spec: { kind: 'once', at },
      permissionMode: 'read-only',
      enabled: true,
    })
    await first.close()
    // 等到触发点之后再启动，验证不补跑。
    await new Promise((resolve) => setTimeout(resolve, 6_000))

    const second = await launch()
    const tasks = (await rpc<{ tasks: ScheduledTask[] }>(second.window, 'schedule.list', {})).tasks
    const task = tasks.find((item) => item.title === '关闭期间')
    expect(task).toMatchObject({ enabled: false, runCount: 0 })
    expect(task?.nextRunAt).toBeUndefined()

    const sessions = (await rpc<{ sessions: SessionSummary[] }>(second.window, 'session.list', {}))
      .sessions
    expect(sessions.some((session) => session.title === '关闭期间')).toBe(false)
    await second.close()
  })

  test('侧栏入口位于搜索对话下方并打开定时任务设置', async ({ launch }) => {
    const { window } = await launch()
    const search = window.getByRole('button', { name: '搜索对话' })
    const scheduled = window.getByRole('button', { name: '定时任务' })
    await expect(search).toBeVisible()
    await expect(scheduled).toBeVisible()

    // 直接检查 DOM 顺序：定时任务紧跟在搜索对话之后。
    const nextText = await search.evaluate(
      (element) => element.nextElementSibling?.textContent ?? '',
    )
    expect(nextText).toContain('定时任务')

    await scheduled.click()
    await expect(window.getByRole('heading', { name: '定时任务' })).toBeVisible()
  })
})
