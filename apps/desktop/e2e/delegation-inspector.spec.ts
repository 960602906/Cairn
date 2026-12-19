/**
 * 多 Agent 委派界面（M4-05）：父运行并行派出两个只读子运行；主对话只留协调结果，
 * 子 Agent 完整对话在右侧「子 Agent」面板展示。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import {
  createSession,
  projectDir,
  runStatus,
  sendPrompt,
  sessionPanel,
  setAgentOnSession,
} from './session.js'

const ARTIFACTS = path.resolve(
  import.meta.dirname,
  '../../../.cache/cairn-visual-check/background-tasks',
)
mkdirSync(ARTIFACTS, { recursive: true })

async function request<T>(window: Page, method: string, params: object): Promise<T> {
  const reply = (await window.evaluate(
    async ([m, p]) => {
      const cairn = (
        globalThis as unknown as { cairn: { request(m: string, p: object): Promise<unknown> } }
      ).cairn
      return cairn.request(m as string, p as object)
    },
    [method, params] as const,
  )) as { ok: boolean; result?: unknown; error?: unknown }
  if (!reply.ok) throw new Error(`${method}: ${JSON.stringify(reply.error)}`)
  return reply.result as T
}

async function configureModel(window: Page, baseUrl: string) {
  await window.evaluate(async (url) => {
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
          baseUrl: url,
          models: [
            {
              id: 'e2e-model',
              contextWindow: 32_000,
              maxOutputTokens: 1_000,
              supportsTools: true,
              supportsParallelToolCalls: true,
              supportsReasoning: false,
            },
          ],
        },
      ],
      defaultModel: { providerId: 'local', modelId: 'e2e-model' },
    })
  }, baseUrl)
  await window.reload()
}

const baseDraft = {
  model: { mode: 'inherit' as const },
  skills: { allow: ['*'] },
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' as const },
  memory: { scopes: ['session', 'project'] as const, write: 'never' as const },
}

async function createAgent(
  window: Page,
  draft: Record<string, unknown>,
): Promise<{ agentId: string; version: number }> {
  const saved = await request<{ agentId: string; published?: { version: number } }>(
    window,
    'agent.saveDraft',
    { definition: draft },
  )
  const published = await request<{ published?: { version: number } }>(window, 'agent.publish', {
    agentId: saved.agentId,
  })
  return { agentId: saved.agentId, version: published.published?.version ?? 1 }
}

test('并行子运行的委派卡片与子 Agent 对话', async ({ launch, userData }) => {
  let mock: Awaited<ReturnType<typeof startMockModel>> | undefined
  try {
    const { window } = await launch()
    await window.evaluate(async () => {
      const cairn = (globalThis as unknown as { cairn: { ready(): Promise<unknown> } }).cairn
      await cairn.ready()
    })
    const child = await createAgent(window, {
      ...baseDraft,
      name: { 'zh-CN': '只读检查员', 'en-US': 'Read-only reviewer' },
      description: { 'zh-CN': '只读检查', 'en-US': 'Read-only review' },
      instructions: '',
      tools: { allow: ['read'] },
      permissions: 'read-only',
    })
    const lead = await createAgent(window, {
      ...baseDraft,
      name: { 'zh-CN': '委派协调员', 'en-US': 'Delegation lead' },
      description: { 'zh-CN': '并行委派', 'en-US': 'Delegates in parallel' },
      instructions: '',
      tools: { allow: ['*'] },
      permissions: 'ask',
      delegation: {
        enabled: true,
        allowedAgents: [child.agentId],
        maxDepth: 1,
        maxChildrenPerTurn: 2,
        maxParallel: 2,
        defaultWorkspace: 'shared',
        mergeReview: 'user',
      },
    })
    mock = await startMockModel({
      reply: '父运行完成',
      parallelToolCalls: [
        {
          name: 'delegate',
          arguments: {
            agent: child.agentId,
            task: '检查登录流程',
            brief: { goal: '检查登录流程', deliverable: '一句话结论' },
            workspace: 'shared',
          },
        },
        {
          name: 'delegate',
          arguments: {
            agent: child.agentId,
            task: '检查权限规则',
            brief: { goal: '检查权限规则', deliverable: '一句话结论' },
            workspace: 'shared',
          },
        },
      ],
    })
    await configureModel(window, mock.baseUrl)
    const project = projectDir(userData)
    await createSession(window, project, '委派会话')
    await setAgentOnSession(window, '委派会话', { id: lead.agentId, version: lead.version })

    await sendPrompt(window, '并行检查')
    await expect(
      window.getByRole('list', { name: '消息' }).getByText('父运行完成').first(),
    ).toBeVisible({ timeout: 30_000 })
    // 子 Agent 的助手消息与工具时间线不进主对话，只留两张紧凑委派卡。
    const messages = window.getByRole('list', { name: '消息' })
    await expect(messages.getByTestId('compact-delegation-card')).toHaveCount(2)
    await expect(messages.getByText('只读检查员', { exact: true })).toHaveCount(2)
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
    await expect(window.getByRole('article', { name: /委派任务/ })).toHaveCount(0)

    // 从 /delegation 打开子 Agent 详情并读取该子运行的对话；后台任务列表同样能看到这两条。
    const composer = window.getByLabel('输入消息')
    await composer.fill('/delegation')
    await composer.press('Enter')
    const detail = sessionPanel(window).getByRole('region', { name: '委派' })
    await expect(detail).toBeVisible({ timeout: 15_000 })
    await expect(detail.getByRole('list', { name: '消息' })).toBeVisible({ timeout: 15_000 })
    await expect(detail.getByText('只读检查员').first()).toBeVisible()
    await expect(detail.getByRole('list', { name: '运行树' })).toHaveCount(0)

    await sessionPanel(window).getByRole('button', { name: '打开其他面板' }).click()
    await window.getByRole('menuitem', { name: '运行' }).click()
    await sessionPanel(window).getByRole('radio', { name: '后台' }).click()
    const finished = sessionPanel(window).getByRole('region', { name: '已完成' })
    await expect(finished).toContainText('检查登录流程')
    await expect(finished).toContainText('检查权限规则')
    await window.mouse.move(900, 400)
    await window.screenshot({ path: path.join(ARTIFACTS, 'delegation-light.png') })
    await window.screenshot({
      clip: { x: 850, y: 80, width: 350, height: 260 },
      path: path.join(ARTIFACTS, 'delegation-zoom.png'),
    })
  } finally {
    await mock?.close()
  }
})
