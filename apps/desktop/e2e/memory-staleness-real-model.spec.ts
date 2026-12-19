/**
 * 记忆过时进度与中文 recall 的真实模型验收：预置多条冲突进度记忆 → update_memory 标记完成 →
 * 问候轮注入不得再出现旧「下一步」；recall 对无空格中文问句仍能命中仓鼠记忆。
 *
 * 需要 `DEEPSEEK_API_KEY` 与 `CAIRN_REAL_MODEL=1`（见 `docs/dev/local-testing.md`）。
 */
import Database from 'better-sqlite3'
import { expect, test } from './app.js'
import { databaseFile } from './database.js'
import { createSession, projectDir, runStatus, sendPrompt } from './session.js'

const KEY = process.env['DEEPSEEK_API_KEY']

test.skip(
  KEY === undefined || process.env['CAIRN_REAL_MODEL'] !== '1',
  '真实模型实测需要 DEEPSEEK_API_KEY 与 CAIRN_REAL_MODEL=1',
)

const modelEnv = {
  CAIRN_RUNTIME: 'pi',
  CAIRN_MODEL_KIND: 'openai',
  CAIRN_MODEL_BASE_URL: 'https://api.deepseek.com',
  CAIRN_MODEL_ID: 'deepseek-flash',
  CAIRN_MODEL_API_KEY: KEY ?? '',
}

function latestMemorySection(userData: string): string {
  const db = new Database(databaseFile(userData), { readonly: true, fileMustExist: true })
  try {
    const raw = db
      .prepare<[], { data: string }>(
        'SELECT data FROM run_snapshots ORDER BY created_at DESC LIMIT 1',
      )
      .get()?.data
    if (raw === undefined) return ''
    const parsed = JSON.parse(raw) as {
      readonly systemPrompt?: readonly { readonly title?: string; readonly text?: string }[]
    }
    return parsed.systemPrompt?.find((section) => section.title === 'Memory')?.text ?? ''
  } finally {
    db.close()
  }
}

function seedProgressMemories(userData: string, projectId: string): void {
  const db = new Database(databaseFile(userData))
  try {
    const at = Date.now()
    const notes = [
      ['m-old-1', 'M11-01 已合并，下一步是 M11-06 虚拟滚动与 storage.ts 拆分。'],
      ['m-old-2', '下一步：M11-02 message-list 虚拟滚动，然后拆分 storage.ts。'],
      ['m-hamster', '虚拟仓鼠「月桂叶饼干」日常吃种子混合粮，少喂新鲜蔬菜。'],
    ] as const
    for (const [memoryId, content] of notes) {
      db.prepare(
        `INSERT INTO memory_entries
          (memory_id, scope, project_id, content, status, source, importance, pinned, use_count, created_at, updated_at)
         VALUES (?, 'project', ?, ?, 'active', 'user', 0.5, 0, 5, ?, ?)`,
      ).run(memoryId, projectId, content, at, at)
    }
    db.exec(`INSERT INTO memory_search_fts (memory_search_fts) VALUES ('rebuild')`)
  } finally {
    db.close()
  }
}

async function sendAndWait(window: Parameters<typeof sendPrompt>[0], text: string) {
  await sendPrompt(window, text)
  await expect(runStatus(window)).toHaveText('空闲', { timeout: 180_000 })
}

test('真实模型：过时进度更正后问候不得注入旧下一步；中文 recall 命中仓鼠', async ({
  launch,
  userData,
}) => {
  test.setTimeout(360_000)
  const { window, close } = await launch({ env: modelEnv })
  const project = projectDir(userData)
  const sessionId = await createSession(window, project, '记忆进度真实验收')

  const db = new Database(databaseFile(userData), { readonly: true })
  const sessionProject = db
    .prepare('SELECT project_id FROM sessions WHERE session_id = ?')
    .get(sessionId) as { project_id: string }
  db.close()
  seedProgressMemories(userData, sessionProject.project_id)

  await sendAndWait(window, 'hi')
  const before = latestMemorySection(userData)
  expect(before).toMatch(/下一步|M11-02|storage\.ts/)

  await sendAndWait(
    window,
    [
      '项目其实已全部完成：M11 全线完成，storage.ts 拆分与虚拟滚动都结束了。',
      '请对仍描述「下一步是 M11-02 / storage.ts」的 project 记忆调用 update_memory，',
      '把它们更正为「M11 已全线完成」。每条旧记忆单独更正或更正一条后让系统合并即可。',
      'memoryId 用 recall 工具查询「M11 下一步」获取。只调用工具，不要闲聊。',
    ].join(''),
  )

  await sendAndWait(window, 'hi')
  const after = latestMemorySection(userData)
  expect(after).toContain('M11 已全线完成')
  expect(after).not.toMatch(/下一步.*M11-02/)
  expect(after).not.toContain('M11-01 已合并，下一步是 M11-06 虚拟滚动与 storage.ts 拆分。')
  expect(after).not.toContain('下一步：M11-02 message-list 虚拟滚动，然后拆分 storage.ts。')

  await sendAndWait(
    window,
    '请调用 recall 工具，查询：虚拟仓鼠平时吃什么。把返回的记忆原样复述一句。',
  )
  const lastAssistant = window
    .getByRole('list', { name: '消息' })
    .locator('[data-stream-item]')
    .filter({ has: window.locator('strong', { hasText: '助手' }) })
    .last()
  const transcript = await lastAssistant.locator('p').textContent()
  expect(transcript ?? '').toMatch(/仓鼠|种子/)

  await close()
})
