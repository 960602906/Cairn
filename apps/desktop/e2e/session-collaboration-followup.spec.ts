/**
 * 跨会话协作验收跟进（8aec09b0 审阅项）：在真实应用进程、主进程服务、宿主与工具链上验证
 * 归档/缺失目标拒绝、截断消息 read_message 全文读取、worktree 合并冲突报告与 read_main_file。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import {
  configureProvider,
  createSession,
  openSession,
  projectDir,
  rpc,
  runStatus,
  sendPrompt,
} from './session.js'

type RawReply<T> =
  | { readonly ok: true; readonly result: T }
  | { readonly ok: false; readonly error: { readonly code?: string; readonly message?: string } }

async function rawRpc<T>(window: Page, method: string, params: object): Promise<RawReply<T>> {
  return (await window.evaluate(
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
  )) as RawReply<T>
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

type Scripts = Record<string, { name: string; arguments: Record<string, unknown> }[]>

test('跨会话消息：归档、不存在或自己的目标被拒绝', async ({ launch, userData }) => {
  const { window } = await launch()
  const project = projectDir(userData)
  const from = await createSession(window, project, '会话 A')
  const archived = await createSession(window, project, '会话 B')
  await rpc(window, 'session.archive', { sessionId: archived })

  const toArchived = await rawRpc(window, 'session.message.send', {
    fromSessionId: from,
    toSessionId: archived,
    kind: 'request',
    content: '发给归档会话',
  })
  expect(toArchived).toMatchObject({
    ok: false,
    error: { code: 'session_message.target_not_found' },
  })

  const toMissing = await rawRpc(window, 'session.message.send', {
    fromSessionId: from,
    toSessionId: 'missing-session',
    kind: 'note',
    content: '发给不存在的会话',
  })
  expect(toMissing).toMatchObject({
    ok: false,
    error: { code: 'session_message.target_not_found' },
  })

  const toSelf = await rawRpc(window, 'session.message.send', {
    fromSessionId: from,
    toSessionId: from,
    kind: 'note',
    content: '发给自己',
  })
  expect(toSelf).toMatchObject({
    ok: false,
    error: { code: 'session_message.self_send' },
  })

  // 三次拒绝都不能落库或写事件：收件箱与发件箱仍为空。
  const listed = await rpc<{ inbox: unknown[]; sent: unknown[] }>(window, 'session.message.list', {
    sessionId: from,
  })
  expect(listed.inbox).toHaveLength(0)
  expect(listed.sent).toHaveLength(0)
})

test('跨会话消息：截断预览用 read_message 读取全文', async ({ launch, userData }) => {
  const scripts: Scripts = {}
  const mock = await startMockModel({
    reply: '已读取完整消息',
    toolCallsByPrompt: scripts,
    title: '跨会话消息',
  })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-read-message')
    const project = projectDir(userData)
    const from = await createSession(window, project, '会话 A')
    const to = await createSession(window, project, '会话 B')

    const tail = 'TAIL-MARKER-READ-MESSAGE'
    const content = `前缀-${'a'.repeat(900)}-${tail}`
    const sent = await rpc<{ message: { messageId: string } }>(window, 'session.message.send', {
      fromSessionId: from,
      toSessionId: to,
      kind: 'request',
      title: '长消息',
      content,
    })
    scripts['读取完整消息'] = [
      { name: 'read_message', arguments: { messageId: sent.message.messageId } },
    ]

    await openSession(window, '会话 B')
    await sendPrompt(window, '读取完整消息')
    await expect(window.getByText('已读取完整消息')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })

    const bodies = mock.requests.map((request) => JSON.stringify(request.messages))
    const preview = bodies.find((body) =>
      body.includes(`call read_message with messageId ${sent.message.messageId}`),
    )
    expect(preview).toBeTruthy()
    expect(preview).not.toContain(tail)
    expect(bodies.some((body) => body.includes('"name":"read_message"'))).toBe(true)
    expect(bodies.some((body) => body.includes(tail) && body.includes('Message '))).toBe(true)

    const listed = await rpc<{ inbox: { messageId: string; status: string }[] }>(
      window,
      'session.message.list',
      { sessionId: to },
    )
    expect(
      listed.inbox.find((message) => message.messageId === sent.message.messageId)?.status,
    ).toBe('read')
  } finally {
    await mock.close()
  }
})

test('跨会话消息：worktree 合并冲突写回收件箱，Agent 用 read_main_file 读取主工作区', async ({
  launch,
  userData,
}) => {
  const scripts: Scripts = {}
  const mock = await startMockModel({
    reply: '完成',
    toolCallsByPrompt: scripts,
    replyByPrompt: {
      'A 写文件': 'A完成',
      'B 写文件': 'B完成',
      处理冲突: '已读主工作区',
      尝试读取非冲突文件: '非冲突文件被拒绝',
    },
    title: '冲突联调',
  })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-conflict')
    const project = projectDir(userData)
    const notes = path.join(project, 'notes.txt')
    writeFileSync(notes, 'base\n')
    writeFileSync(path.join(project, 'other.txt'), 'other-main\n')
    scripts['A 写文件'] = [
      { name: 'read_file', arguments: { path: 'notes.txt' } },
      { name: 'write_file', arguments: { path: 'notes.txt', content: 'main-A-version\n' } },
    ]
    scripts['B 写文件'] = [
      { name: 'read_file', arguments: { path: 'notes.txt' } },
      { name: 'write_file', arguments: { path: 'notes.txt', content: 'child-B-version\n' } },
    ]

    const sessionA = await createWorktreeSession(window, project, '会话 A')
    const sessionB = await createWorktreeSession(window, project, '会话 B')
    await window.reload()
    await window.waitForLoadState('domcontentloaded')

    await openSession(window, '会话 A')
    await sendPrompt(window, 'A 写文件')
    await expect(window.getByText('A完成')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })

    await openSession(window, '会话 B')
    await sendPrompt(window, 'B 写文件')
    await expect(window.getByText('B完成')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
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
    expect(appliedA.applied).toEqual(['notes.txt'])
    expect(readFileSync(notes, 'utf8')).toBe('main-A-version\n')

    const appliedB = await rpc<{ applied: string[]; conflicts: string[] }>(
      window,
      'changeset.apply',
      { sessionId: sessionB, changeSetId: changeSetB },
    )
    expect(appliedB.applied).toEqual([])
    expect(appliedB.conflicts).toEqual(['notes.txt'])
    expect(readFileSync(notes, 'utf8')).toBe('main-A-version\n')

    const inbox = await rpc<{ inbox: { kind: string; title?: string; content: string }[] }>(
      window,
      'session.message.list',
      { sessionId: sessionB },
    )
    const report = inbox.inbox.find(
      (message) => message.kind === 'request' && (message.title ?? '').includes('Merge conflict'),
    )
    expect(report).toBeTruthy()
    expect(report?.content).toContain('read_main_file')
    expect(report?.content).toContain('notes.txt')

    scripts['处理冲突'] = [{ name: 'read_main_file', arguments: { path: 'notes.txt' } }]
    await openSession(window, '会话 B')
    await sendPrompt(window, '处理冲突')
    await expect(window.getByText('已读主工作区')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })

    const bodies = mock.requests.map((request) => JSON.stringify(request.messages))
    expect(
      bodies.some(
        (body) => body.includes('Merge conflict in 1 file') && body.includes('read_main_file'),
      ),
    ).toBe(true)
    expect(bodies.some((body) => body.includes('"name":"read_main_file"'))).toBe(true)
    expect(bodies.some((body) => body.includes('Main workspace file: notes.txt'))).toBe(true)
    expect(bodies.some((body) => body.includes('main-A-version'))).toBe(true)

    // 非冲突路径即使存在于主工作区也不能用 read_main_file 读取。
    scripts['尝试读取非冲突文件'] = [{ name: 'read_main_file', arguments: { path: 'other.txt' } }]
    await sendPrompt(window, '尝试读取非冲突文件')
    await expect(window.getByText('非冲突文件被拒绝')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
    const afterReject = mock.requests.map((request) => JSON.stringify(request.messages))
    expect(
      afterReject.some((body) =>
        body.includes('this path is not a conflicted file in your change set'),
      ),
    ).toBe(true)
    expect(afterReject.some((body) => body.includes('Main workspace file: other.txt'))).toBe(false)
    expect(afterReject.some((body) => body.includes('other-main'))).toBe(false)
  } finally {
    await mock.close()
  }
})
