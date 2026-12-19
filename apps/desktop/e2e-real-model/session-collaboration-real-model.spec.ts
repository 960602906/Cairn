/**
 * 跨会话协作真实模型验收（手动运行，不进 CI）：
 * - 截断的未读消息预览，由真实模型调用 `read_message` 读取全文；
 * - 两个 worktree 会话修改同一文件产生合并冲突，冲突报告注入后真实模型用 `read_main_file`
 *   读取主工作区最新版本。
 *
 * 运行前先 `pnpm build`，再：
 * `pnpm --filter @cairn/desktop e2e:real-model session-collaboration-real-model.spec.ts`
 *
 * Key 从 `DEEPSEEK_API_KEY` 或本机 `~/.cairn-test.env`（0600，仓库外）读取；没有 Key 时跳过。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../e2e/app.js'
import {
  createSession,
  expandToolStep,
  openSession,
  projectDir,
  rpc,
  runStatus,
  sendPrompt,
} from '../e2e/session.js'

function apiKey(): string | undefined {
  const fromEnv = process.env.DEEPSEEK_API_KEY
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  try {
    const content = readFileSync(path.join(homedir(), '.cairn-test.env'), 'utf8')
    return /^DEEPSEEK_API_KEY=(.*)$/m.exec(content)?.[1]?.trim()
  } catch {
    return undefined
  }
}

const API_KEY = apiKey()

const deepseekCapabilities = {
  contextWindow: 1_000_000,
  maxOutputTokens: 384_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsReasoning: true,
}

const deepseekModel = { providerId: 'deepseek', modelId: 'deepseek-flash' }

const messageItems = (window: Page) =>
  window.getByRole('list', { name: '消息' }).locator('[data-stream-item]')

async function sendAndWait(window: Page, text: string) {
  const items = messageItems(window)
  const before = await items.count()
  await sendPrompt(window, text)
  await expect.poll(() => items.count(), { timeout: 180_000 }).toBeGreaterThanOrEqual(before + 2)
  await expect(runStatus(window)).toHaveText('空闲', { timeout: 180_000 })
  return (await items.last().textContent()) ?? ''
}

async function configureDeepSeek(window: Page, key: string) {
  await window.evaluate(
    async ({ secret, model, caps }) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            ready(): Promise<unknown>
            request(method: string, params: object): Promise<{ ok: boolean; error?: unknown }>
          }
        }
      ).cairn
      await cairn.ready()
      const stored = await cairn.request('credentials.set', {
        ref: 'deepseek-key',
        secret,
      })
      if (!stored.ok) throw new Error(`credentials.set: ${JSON.stringify(stored.error)}`)
      const updated = await cairn.request('settings.update', {
        providers: [
          {
            id: 'deepseek',
            kind: 'openai',
            displayName: 'DeepSeek',
            baseUrl: 'https://api.deepseek.com',
            credentialRef: 'deepseek-key',
            models: [{ id: 'deepseek-flash', ...caps }],
          },
        ],
        defaultModel: model,
        permissionMode: 'full-access',
      })
      if (!updated.ok) throw new Error(`settings.update: ${JSON.stringify(updated.error)}`)
    },
    { secret: key, model: deepseekModel, caps: deepseekCapabilities },
  )
}

async function createWorktreeSession(
  window: Page,
  projectPath: string,
  title: string,
): Promise<string> {
  const created = await rpc<{ sessionId: string }>(window, 'session.create', {
    projectPath,
    title,
    worktree: true,
  })
  return created.sessionId
}

test('真实模型：截断消息预览通过 read_message 读取全文', async ({ launch, userData }) => {
  test.skip(API_KEY === undefined, 'DEEPSEEK_API_KEY 未配置（~/.cairn-test.env）')
  test.setTimeout(300_000)
  const key = API_KEY!
  const running = await launch()
  try {
    const { window } = running
    await configureDeepSeek(window, key)
    const project = projectDir(userData)
    const from = await createSession(window, project, '会话 A')
    const to = await createSession(window, project, '会话 B')

    const tail = 'TAIL-MARKER-REAL-MODEL'
    const content = `长消息开头-${'a'.repeat(900)}-${tail}`
    await rpc(window, 'session.message.send', {
      fromSessionId: from,
      toSessionId: to,
      kind: 'request',
      title: '长消息',
      content,
    })

    await openSession(window, '会话 B')
    const reply = await sendAndWait(
      window,
      '你的收件箱里有一条来自其他会话的未读消息，系统提示里的预览被截断了。请调用 read_message 工具读取该消息全文，然后只回复全文末尾的标记（TAIL-MARKER-...）。',
    )
    expect(reply).toContain(tail)
    const step = await expandToolStep(window, 'read_message')
    await expect(step).toBeVisible()
  } finally {
    await running.close()
  }
})

test('真实模型：worktree 合并冲突注入后用 read_main_file 读取主工作区', async ({
  launch,
  userData,
}) => {
  test.skip(API_KEY === undefined, 'DEEPSEEK_API_KEY 未配置（~/.cairn-test.env）')
  test.setTimeout(300_000)
  const key = API_KEY!
  const running = await launch()
  try {
    const { window } = running
    await configureDeepSeek(window, key)
    const project = projectDir(userData)
    const notes = path.join(project, 'notes.txt')
    writeFileSync(notes, 'base\n')

    const sessionA = await createWorktreeSession(window, project, '会话 A')
    const sessionB = await createWorktreeSession(window, project, '会话 B')
    await window.reload()
    await window.waitForLoadState('domcontentloaded')

    await openSession(window, '会话 A')
    await sendAndWait(
      window,
      '请先用 read_file 完整读取工作区里的 notes.txt，再调用 write_file 工具把它的内容改为 main-A-version（只写这一行，不要修改其他文件）。',
    )
    await openSession(window, '会话 B')
    await sendAndWait(
      window,
      '请先用 read_file 完整读取工作区里的 notes.txt，再调用 write_file 工具把它的内容改为 child-B-version（只写这一行，不要修改其他文件）。',
    )
    expect(readFileSync(notes, 'utf8')).toBe('base\n')

    const changeSetA = (
      await rpc<{ changeSetId: string }>(window, 'changeset.create', { sessionId: sessionA })
    ).changeSetId
    const changeSetB = (
      await rpc<{ changeSetId: string }>(window, 'changeset.create', { sessionId: sessionB })
    ).changeSetId
    const appliedA = await rpc<{ applied: string[]; conflicts: string[] }>(
      window,
      'changeset.apply',
      { sessionId: sessionA, changeSetId: changeSetA },
    )
    expect(appliedA.applied).toContain('notes.txt')
    expect(readFileSync(notes, 'utf8')).toBe('main-A-version\n')

    const appliedB = await rpc<{ applied: string[]; conflicts: string[] }>(
      window,
      'changeset.apply',
      { sessionId: sessionB, changeSetId: changeSetB },
    )
    expect(appliedB.conflicts).toContain('notes.txt')
    expect(readFileSync(notes, 'utf8')).toBe('main-A-version\n')

    const inbox = await rpc<{ inbox: { kind: string; title?: string; content: string }[] }>(
      window,
      'session.message.list',
      { sessionId: sessionB },
    )
    const report = inbox.inbox.find(
      (message) => message.kind === 'request' && (message.title ?? '').includes('Merge conflict'),
    )
    expect(report?.content).toContain('read_main_file')

    await openSession(window, '会话 B')
    const reply = await sendAndWait(
      window,
      '合并冲突报告已写入你的收件箱。请调用 read_main_file 读取 notes.txt 的主工作区版本，并在回复中原样写出该文件内容。',
    )
    expect(reply).toContain('main-A-version')
    const step = await expandToolStep(window, 'read_main_file')
    await expect(step).toBeVisible()
  } finally {
    await running.close()
  }
})
