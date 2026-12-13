/**
 * 端到端测试的界面操作（M0-16b）。文案按 `launchApp` 默认固定的 `zh-CN` 书写。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect } from './app.js'

/** 一条消息：作者（"你" / "助手"）与文本。 */
export type ExpectedMessage = readonly [author: '你' | '助手', text: string]

/**
 * 标题、会话要点、压缩摘要的请求不是对话。断言模型请求时先去掉它们。
 */
const AUXILIARY_PROMPTS = [
  'You name a conversation.',
  'You keep a session brief.',
  'You summarize an earlier part of a coding session',
  'You extract durable memory',
] as const

export function chatRequests<T extends { readonly messages: unknown }>(
  requests: readonly T[],
): T[] {
  return requests.filter((request) => {
    const text = JSON.stringify(request.messages)
    return AUXILIARY_PROMPTS.every((phrase) => !text.includes(phrase))
  })
}

/** 在数据目录中准备一个项目目录，返回其绝对路径。 */
export function projectDir(userData: string): string {
  const dir = path.join(userData, 'project')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 顶栏读屏运行状态（`aria-atomic`）；不要用裸 `role=status`，消息里也可能有 status。 */
export const runStatus = (window: Page) => window.locator('[role="status"][aria-atomic="true"]')

/** 右侧工作台：1440px 以上是 complementary，窄窗口打开时是模态 dialog。 */
export const sessionPanel = (window: Page) =>
  window
    .getByRole('complementary', { name: '会话信息' })
    .or(window.getByRole('dialog', { name: '会话信息' }))

/** 点开一个收起的汇总，等它真正展开后再继续，避免重复点回收起状态。 */
async function expandCollapsed(window: Page, selector: string) {
  const collapsed = () => window.locator(`${selector}[aria-expanded="false"]`)
  for (;;) {
    const count = await collapsed().count()
    if (count === 0) return
    await collapsed().first().click()
    await expect(collapsed()).toHaveCount(count - 1)
  }
}

/**
 * 展开所有已收起的活动分组（工具调用一律归进活动分组，单步也是）。
 * 分组默认一律收起，运行中、失败、等待审批时也一样，只有用户点过组头才展开。
 */
export async function expandToolGroup(window: Page) {
  await expandCollapsed(window, '[data-activity-group]')
}

/**
 * 展开最近一次工具步骤（成功时只显示一行摘要），返回该步骤区域。
 * 展开后 `run_command` 的终端卡片才在 DOM 里。
 */
export async function expandToolStep(window: Page, name: string) {
  await expandToolGroup(window)
  const step = window.getByRole('region', { name: `调用工具：${name}` }).last()
  const collapsed = step.locator('button[aria-expanded="false"]')
  if ((await collapsed.count()) > 0) await collapsed.first().click()
  return step
}

interface RpcReply<T> {
  readonly ok: boolean
  readonly result?: T
  readonly error?: unknown
}

/** 调用一个主进程 RPC 并返回结果；失败时抛出带方法名的错误。 */
export async function rpc<T>(window: Page, method: string, params: object): Promise<T> {
  const reply = (await window.evaluate(
    async ([name, payload]) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            ready(): Promise<unknown>
            request(method: string, params: object): Promise<unknown>
          }
        }
      ).cairn
      await cairn.ready()
      return cairn.request(name as string, payload as object)
    },
    [method, params] as const,
  )) as RpcReply<T>
  if (!reply.ok) throw new Error(`${method}: ${JSON.stringify(reply.error)}`)
  return reply.result as T
}

/**
 * 用目录对话框“选中”技能来源（E2E 无法操作系统对话框）：替换主进程的
 * `dialog.showOpenDialog` 后调用 `skill.pickSource`，让安装来源像真实操作一样先被主进程确认（P1-2）。
 */
export async function pickSkillSource(
  app: ElectronApplication,
  window: Page,
  kind: 'directory' | 'zip',
  source: string,
): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as never
  }, source)
  await rpc(window, 'skill.pickSource', { kind })
}

/**
 * 配置一个 OpenAI 兼容供应商与凭据，供模拟模型服务使用（ADR-0051：各平台均可保存 Key）。
 */
export async function configureProvider(
  window: Page,
  baseUrl: string,
  secret: string,
  id = 'acceptance',
  model: {
    readonly id?: string
    readonly contextWindow?: number
    readonly maxOutputTokens?: number
    readonly supportsTools?: boolean
    readonly supportsParallelToolCalls?: boolean
    readonly supportsReasoning?: boolean
  } = {},
): Promise<void> {
  const modelId = model.id ?? 'acceptance-model'
  const capabilities = {
    contextWindow: model.contextWindow ?? 32_000,
    maxOutputTokens: model.maxOutputTokens ?? 1_000,
    supportsTools: model.supportsTools ?? true,
    supportsParallelToolCalls: model.supportsParallelToolCalls ?? false,
    supportsReasoning: model.supportsReasoning ?? false,
  }
  await window.evaluate(
    async ({ url, key, providerId, selectedModel, modelCaps }) => {
      const cairn = (
        globalThis as unknown as {
          cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
        }
      ).cairn
      await cairn.ready()
      const stored = await cairn.request('credentials.set', {
        ref: `${providerId}-key`,
        secret: key,
      })
      const saved = stored as { ok: boolean; error?: { code?: string } }
      if (!saved.ok) {
        throw new Error(`credentials.set failed: ${JSON.stringify(saved.error)}`)
      }
      const updated = await cairn.request('settings.update', {
        providers: [
          {
            id: providerId,
            kind: 'openai',
            displayName: providerId,
            baseUrl: url,
            credentialRef: `${providerId}-key`,
            models: [
              selectedModel === 'acceptance-model'
                ? { id: selectedModel, ...modelCaps }
                : { id: selectedModel, displayName: selectedModel, ...modelCaps },
            ],
          },
        ],
        defaultModel: { providerId, modelId: selectedModel },
      })
      if (!(updated as { ok: boolean }).ok) throw new Error('settings.update failed')
    },
    { url: baseUrl, key: secret, providerId: id, selectedModel: modelId, modelCaps: capabilities },
  )
}

const messageItems = (window: Page) =>
  // 只取消息流自己的条目：工具时间线等嵌套列表不算消息。
  window.getByRole('list', { name: '消息' }).locator('[data-stream-item]')

/** 进行中（正在流式输出）的消息，或流式思考正文。 */
export const liveMessage = (window: Page) =>
  messageItems(window).filter({
    has: window.locator(
      '[aria-busy="true"], [data-thinking-body]:has(.stream-caret), [data-thinking-body] [aria-busy="true"]',
    ),
  })

/**
 * 新建会话，等待它成为当前会话。
 *
 * 新对话首页的标题来自第一条输入，不能预先指定标题，所以这里用同一个 `session.create`
 * 请求创建项目与会话，刷新界面后在侧栏打开。需要验证新对话首页本身的用例见
 * `git-bar.spec.ts` 与 `project-setup.spec.ts`。
 */
export async function createSession(
  window: Page,
  projectPath: string,
  title: string,
): Promise<string> {
  const created = await rpc<{ sessionId: string }>(window, 'session.create', {
    projectPath,
    ...(title === '' ? {} : { title }),
  })
  await window.reload()
  await window.waitForLoadState('domcontentloaded')
  await openSession(window, title === '' ? '未命名会话' : title)
  return created.sessionId
}

/** 在会话列表中选中会话。 */
export async function openSession(window: Page, title: string) {
  await window
    .getByRole('navigation', { name: '会话' })
    .getByRole('button', { name: title })
    .click()
  await expect(window.getByRole('heading', { level: 2, name: title })).toBeVisible()
}

/**
 * 给已有会话指定 Agent（`session.setAgent`）。选择器的界面用例见 `agent-picker.spec.ts`；
 * 委派、改动集等只需要一个指定 Agent 的用例直接用 RPC，不必绕开界面。
 */
export async function setAgentOnSession(
  window: Page,
  title: string,
  agent: { readonly id: string; readonly version: number },
): Promise<string> {
  const result = await window.evaluate(
    async ([sessionTitle, ref]) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            request(
              method: string,
              params: object,
            ): Promise<{ ok: boolean; result?: unknown; error?: unknown }>
          }
        }
      ).cairn
      const listed = await cairn.request('session.list', {})
      if (!listed.ok) return { error: listed.error }
      const sessions = (listed.result as { sessions: { sessionId: string; title: string }[] })
        .sessions
      const session = sessions.find((item) => item.title === sessionTitle)
      if (!session) return { error: 'session not found' }
      const applied = await cairn.request('session.setAgent', {
        sessionId: session.sessionId,
        agent: ref,
      })
      return applied.ok ? { sessionId: session.sessionId } : { error: applied.error }
    },
    [title, agent] as const,
  )
  if ('error' in result) throw new Error(`session.setAgent: ${JSON.stringify(result.error)}`)
  return result.sessionId
}

/**
 * 创建并发布一个团队模板（M11-07 起审查循环 / 流水线只在对应模板的会话里注册）。
 * 只需要已发布版本，因此直接走 RPC，不必绕开团队编辑器。
 */
export async function createTeam(
  window: Page,
  definition: Record<string, unknown>,
): Promise<{ readonly teamId: string; readonly version: number }> {
  const saved = await rpc<{ teamId: string }>(window, 'team.saveDraft', { definition })
  const published = await rpc<{ published?: { version: number } }>(window, 'team.publish', {
    teamId: saved.teamId,
  })
  return { teamId: saved.teamId, version: published.published?.version ?? 0 }
}

/** 给已有会话绑定团队模板（`session.setTeam`）；主控 Agent 由模板决定。 */
export async function setTeamOnSession(
  window: Page,
  title: string,
  teamId: string,
): Promise<string> {
  const result = await window.evaluate(
    async ([sessionTitle, id]) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            request(
              method: string,
              params: object,
            ): Promise<{ ok: boolean; result?: unknown; error?: unknown }>
          }
        }
      ).cairn
      const listed = await cairn.request('session.list', {})
      if (!listed.ok) return { error: listed.error }
      const sessions = (listed.result as { sessions: { sessionId: string; title: string }[] })
        .sessions
      const session = sessions.find((item) => item.title === sessionTitle)
      if (!session) return { error: 'session not found' }
      const applied = await cairn.request('session.setTeam', {
        sessionId: session.sessionId,
        teamId: id,
      })
      return applied.ok ? { sessionId: session.sessionId } : { error: applied.error }
    },
    [title, teamId] as const,
  )
  if ('error' in result) throw new Error(`session.setTeam: ${JSON.stringify(result.error)}`)
  return result.sessionId
}

/** 用 Enter 发送一条输入。 */
export async function sendPrompt(window: Page, text: string) {
  const input = window.getByLabel('输入消息')
  await input.fill(text)
  await input.press('Enter')
}

/** 消息流中各条消息的正文（每条消息的段落）。 */
export async function messageTexts(window: Page): Promise<string[]> {
  return messageItems(window).locator('p').allTextContents()
}

/** 消息流恰好是这些消息，且没有进行中的消息。 */
export async function expectMessages(window: Page, messages: readonly ExpectedMessage[]) {
  const items = messageItems(window)
  await expect(items.locator('strong')).toHaveText(messages.map(([author]) => author))
  await expect(items.locator('p')).toHaveText(messages.map(([, text]) => text))
  await expect(liveMessage(window)).toHaveCount(0)
}

/** 发送一条输入并等待这一轮完成（FakeRuntime 原样回复），之后消息流为 `before` 加上这一问一答。 */
export async function converse(
  window: Page,
  text: string,
  before: readonly ExpectedMessage[] = [],
): Promise<ExpectedMessage[]> {
  await sendPrompt(window, text)
  const after: ExpectedMessage[] = [...before, ['你', text], ['助手', text]]
  await expectMessages(window, after)
  await expect(runStatus(window)).toHaveText('空闲')
  return after
}

/**
 * 在界面中记录进行中消息（`aria-busy`）每次变化后的文本，用于确认回复是流式出现的。
 * 返回读取函数，得到按出现顺序排列、相邻不重复的文本。须在发送之前调用。
 */
export async function recordLiveText(window: Page): Promise<() => Promise<string[]>> {
  await window.evaluate(`(() => {
    const seen = []
    globalThis.__cairnLiveText = seen
    const read = (root) => {
      const fromParagraph = root.querySelector('p')?.textContent ?? ''
      if (fromParagraph !== '') return fromParagraph
      const thinking = root.querySelector('[data-thinking-body]')
      return thinking?.textContent?.replace(/\\s+$/, '') ?? ''
    }
    new MutationObserver(() => {
      for (const item of document.querySelectorAll('[data-stream-item]')) {
        const busy =
          item.getAttribute('aria-busy') === 'true' ||
          item.querySelector('[data-thinking-body] .stream-caret') !== null
        if (!busy) continue
        const text = read(item)
        if (text !== '' && seen.at(-1) !== text) seen.push(text)
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })()`)
  return async () => (await window.evaluate('globalThis.__cairnLiveText')) as string[]
}
