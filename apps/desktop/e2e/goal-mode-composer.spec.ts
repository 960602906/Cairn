/**
 * 目标模式入口（ModeMenu / `/goal`）与中途计划发送：界面开关、互斥、占位符，
 * 以及活动目标时以计划模式发送会先暂停目标（ADR-0047）。
 */
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import { ofType, readEvents } from './database.js'
import { createSession, projectDir, rpc, sendPrompt } from './session.js'

const capabilities = {
  contextWindow: 32_000,
  maxOutputTokens: 1_000,
  supportsTools: true,
  supportsParallelToolCalls: false,
  supportsReasoning: false,
}

async function configure(window: Page, baseUrl: string) {
  await window.evaluate(
    async ({ baseUrl, capabilities }) => {
      const cairn = (
        globalThis as unknown as {
          cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
        }
      ).cairn
      await cairn.ready()
      await cairn.request('settings.update', {
        providers: [
          {
            id: 'local',
            kind: 'openai',
            displayName: 'Local',
            baseUrl,
            models: [{ id: 'e2e-model', ...capabilities }],
          },
        ],
        defaultModel: { providerId: 'local', modelId: 'e2e-model' },
        permissionMode: 'ask',
      })
    },
    { baseUrl, capabilities },
  )
  await window.reload()
}

const modeButton = (window: Page) => window.getByRole('button', { name: /^切换 Agent：/ })
const permissionButton = (window: Page) => window.getByRole('button', { name: /权限模式：/ })
const resumeButton = (window: Page) => window.getByRole('button', { name: '继续目标' })

test('目标模式：菜单与 /goal 切换，发送可验证条件后启动目标', async ({ launch, userData }) => {
  test.setTimeout(120_000)
  const mock = await startMockModel({
    reply: '写好了。',
    toolCalls: [{ name: 'write_file', arguments: { path: 'app.txt', content: 'done\n' } }],
    replyByPrompt: {
      '# Goal evaluation':
        '{"verdict":"met","reason":"文件已写好","evidence":[{"kind":"file","ref":"file:app.txt"}]}',
    },
  })
  try {
    const { window } = await launch()
    await configure(window, mock.baseUrl)
    await createSession(window, projectDir(userData), '目标入口')

    // 裸 /goal 只切换目标模式，显示 · 目标，不立刻建目标。
    await sendPrompt(window, '/goal')
    await expect(modeButton(window)).toHaveAttribute('aria-label', '切换 Agent：目标')
    const input = window.getByLabel('输入消息')
    await expect(input).toHaveAttribute('placeholder', /测试全部通过/)

    // 与计划互斥。
    await modeButton(window).click()
    await window.getByRole('option', { name: /^计划/ }).click()
    await expect(modeButton(window)).toHaveAttribute('aria-label', '切换 Agent：计划')
    await expect(modeButton(window)).not.toHaveAttribute('aria-label', '切换 Agent：目标')

    await modeButton(window).click()
    await window.getByRole('option', { name: /^目标/ }).click()
    await sendPrompt(window, '帮我把这批测试全部跑绿。')

    await expect(window.getByRole('button', { name: '暂停目标' })).toBeVisible({ timeout: 30_000 })
    const created = ofType(readEvents(userData), 'goal.created')
    expect(created.length).toBeGreaterThan(0)
    expect(created[0]?.payload).toMatchObject({ condition: '把这批测试全部跑绿。' })
    const users = ofType(readEvents(userData), 'message.user')
    const first = users.find((event) => {
      const content = event.payload['content'] as { type: string; text?: string }[] | undefined
      return content?.some(
        (part) => part.type === 'text' && part.text === '帮我把这批测试全部跑绿。',
      )
    })
    expect(first).toBeTruthy()
  } finally {
    await mock.close()
  }
})

test('目标模式：活动目标中发送计划轮会暂停，且不自动恢复', async ({ launch, userData }) => {
  test.setTimeout(120_000)
  const mock = await startMockModel({
    reply: '还在做。',
    replyByPrompt: {
      '# Goal evaluation': '{"verdict":"not_met","reason":"还没做完"}',
    },
    // 判定拖延，给用户发送计划轮的窗口；用户消息优先于自动续轮。
    delayByPrompt: { '# Goal evaluation': 8_000 },
    toolCallsByPrompt: {
      计划一下: [
        {
          name: 'propose_plan',
          arguments: {
            goal: '先对齐方案',
            files: [],
            steps: [{ id: 'look', title: '看一眼' }],
            risks: '',
            verification: '无',
            markdown: '1. 看一眼',
          },
        },
      ],
    },
  })
  try {
    const { window } = await launch()
    await configure(window, mock.baseUrl)
    const sessionId = await createSession(window, projectDir(userData), '计划互斥')
    await rpc(window, 'goal.set', {
      sessionId,
      condition: '测试全部通过',
      prompt: '帮我把测试跑绿',
    })
    await expect(window.getByRole('button', { name: '暂停目标' })).toBeVisible({ timeout: 20_000 })
    await expect(window.getByText('还在做。')).toBeVisible({ timeout: 20_000 })

    // 仅打开菜单切换计划，不应暂停（仍显示暂停按钮 = 仍 active）。
    await modeButton(window).click()
    await window.getByRole('option', { name: /^计划/ }).click()
    await expect(modeButton(window)).toHaveAttribute('aria-label', '切换 Agent：计划')
    await expect(window.getByRole('button', { name: '暂停目标' })).toBeVisible()

    await sendPrompt(window, '计划一下')
    await expect(resumeButton(window)).toBeVisible({ timeout: 30_000 })
    const paused = ofType(readEvents(userData), 'goal.paused').filter(
      (event) => event.payload['reason'] === 'plan_mode',
    )
    expect(paused.length).toBeGreaterThan(0)

    // 取消计划后也不自动恢复。
    const cancel = window.getByRole('button', { name: '取消' })
    await expect(cancel).toBeVisible({ timeout: 20_000 })
    await cancel.click()
    await expect(resumeButton(window)).toBeVisible()
  } finally {
    await mock.close()
  }
})

test('目标模式：等待审批时发送计划会暂停并打断当前轮', async ({ launch, userData }) => {
  test.setTimeout(120_000)
  const mock = await startMockModel({
    reply: '还在做。',
    replyByPrompt: {
      '# Goal evaluation': '{"verdict":"not_met","reason":"还没做完"}',
    },
    delayByPrompt: { '# Goal evaluation': 30_000 },
    // toolCallsByPrompt 存在时不会回退到 toolCalls：首轮与计划轮都按用户文匹配。
    toolCallsByPrompt: {
      帮我把测试跑绿: [
        {
          name: 'run_command',
          arguments: { command: 'echo awaiting-approval' },
        },
      ],
      先出个计划: [
        {
          name: 'propose_plan',
          arguments: {
            goal: '先对齐方案',
            files: [],
            steps: [{ id: 'look', title: '看一眼' }],
            risks: '',
            verification: '无',
            markdown: '1. 看一眼',
          },
        },
      ],
    },
  })
  try {
    const { window } = await launch()
    await configure(window, mock.baseUrl)
    const sessionId = await createSession(window, projectDir(userData), '审批中计划')
    await rpc(window, 'goal.set', {
      sessionId,
      condition: '测试全部通过',
      prompt: '帮我把测试跑绿',
    })
    await expect(window.getByRole('button', { name: '暂停目标' })).toBeVisible({ timeout: 20_000 })
    const approval = window.getByRole('article', { name: '需要审批：run_command' })
    await expect(approval).toBeVisible({ timeout: 30_000 })
    await expect(window.getByText('echo awaiting-approval').first()).toBeVisible()

    // 仅切换计划不打断（运行中 AgentPicker 锁定，用快捷键切换计划模式）。
    await window.getByLabel('输入消息').focus()
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P')
    await expect(modeButton(window)).toHaveAttribute('aria-label', '切换 Agent：计划')
    await expect(window.getByRole('button', { name: '暂停目标' })).toBeVisible()
    await expect(approval).toBeVisible()

    await sendPrompt(window, '先出个计划')
    await expect(resumeButton(window)).toBeVisible({ timeout: 30_000 })
    const paused = ofType(readEvents(userData), 'goal.paused').filter(
      (event) => event.payload['reason'] === 'plan_mode',
    )
    expect(paused.length).toBeGreaterThan(0)
    // 计划卡出现；审批卡应已随 interrupt 消失。
    await expect(window.getByRole('button', { name: '取消' })).toBeVisible({ timeout: 30_000 })
    await expect(approval).toHaveCount(0)
  } finally {
    await mock.close()
  }
})

test('完全访问在模式菜单里是危险色', async ({ launch, userData }) => {
  test.setTimeout(60_000)
  const mock = await startMockModel({ reply: 'ok' })
  try {
    const { window } = await launch({ theme: 'dark' })
    await configure(window, mock.baseUrl)
    await createSession(window, projectDir(userData), '权限色')
    await permissionButton(window).click()
    const item = window.getByRole('menuitem', { name: /完全访问/ })
    await expect(item).toBeVisible()
    await expect(item).toHaveClass(/text-danger/)
    await item.click()
    await expect(permissionButton(window)).toHaveAttribute('aria-label', /完全访问/)
    await expect(permissionButton(window).locator('.text-danger').first()).toBeVisible()
  } finally {
    await mock.close()
  }
})
