/**
 * 记忆可纠正的真实模型验收（M10-01，ADR-0062）：`remember` → 用户确认 → 注入 → `update_memory`
 * 更正 → 旧内容不再注入。只在本地手动运行，CI 没有模型凭据。
 *
 * 需要 `DEEPSEEK_API_KEY`（见 `docs/dev/local-testing.md`）与 `CAIRN_REAL_MODEL=1`：
 *
 * ```powershell
 * $env:CAIRN_REAL_MODEL = '1'
 * pnpm e2e memory-real-model.spec.ts
 * ```
 *
 * 断言的是运行检查器保存的真实系统提示词（`run_snapshots`）：更正前含旧内容，更正后不再含旧内容；
 * 数据库里旧条 `superseded_by` 指向新条，事件日志里有 `memory.accepted`（`origin: correct`）。
 */
import Database from 'better-sqlite3'
import { expect, test } from './app.js'
import { databaseFile, ofType, readEvents } from './database.js'
import { configureProvider, createSession, projectDir, runStatus, sendPrompt } from './session.js'

const KEY = process.env['DEEPSEEK_API_KEY']

test.skip(
  KEY === undefined || process.env['CAIRN_REAL_MODEL'] !== '1',
  '真实模型实测需要 DEEPSEEK_API_KEY 与 CAIRN_REAL_MODEL=1（见 docs/dev/local-testing.md）',
)

const modelEnv = {
  CAIRN_RUNTIME: 'pi',
  CAIRN_MODEL_KIND: 'openai',
  CAIRN_MODEL_BASE_URL: 'https://api.deepseek.com',
  CAIRN_MODEL_ID: 'deepseek-flash',
  CAIRN_MODEL_API_KEY: KEY ?? '',
}

interface SnapshotRow {
  readonly data: string
}

interface MemoryRow {
  readonly content: string
  readonly superseded_by: string | null
  readonly source: string
}

/** 每次模型调用保存的系统提示词快照，按时间顺序。 */
function snapshots(userData: string): string[] {
  const db = new Database(databaseFile(userData), { readonly: true, fileMustExist: true })
  try {
    return db
      .prepare<[], SnapshotRow>('SELECT data FROM run_snapshots ORDER BY created_at')
      .all()
      .map((row) => row.data)
  } finally {
    db.close()
  }
}

function memoryRows(userData: string): MemoryRow[] {
  const db = new Database(databaseFile(userData), { readonly: true, fileMustExist: true })
  try {
    return db
      .prepare<[], MemoryRow>(
        'SELECT content, superseded_by, source FROM memory_entries ORDER BY created_at',
      )
      .all()
  } finally {
    db.close()
  }
}

/** 最近一次模型调用里 `# Memory` 段的内容；没有注入记忆时为空串。 */
function latestMemorySection(userData: string): string {
  const raw = snapshots(userData).at(-1)
  if (raw === undefined) return ''
  const parsed = JSON.parse(raw) as {
    readonly systemPrompt?: readonly { readonly title?: string; readonly text?: string }[]
  }
  return parsed.systemPrompt?.find((section) => section.title === 'Memory')?.text ?? ''
}

/** 发一条输入并等这一轮完成；真实模型可能较慢，单独放宽超时。 */
async function sendAndWait(window: Parameters<typeof sendPrompt>[0], text: string) {
  await sendPrompt(window, text)
  await expect(runStatus(window)).toHaveText('空闲', { timeout: 180_000 })
}

test('真实模型：remember → 更正 → 旧内容不再注入', async ({ launch, userData }) => {
  test.setTimeout(300_000)
  const { window, close } = await launch({ env: modelEnv })
  await createSession(window, projectDir(userData), '记忆真实验收')

  // 1. 模型调用 remember；提议卡片出现，用户确认。
  await sendAndWait(
    window,
    '请调用 remember 工具记住：「本项目的提交信息用中文」，scope 用 project。只调用这一个工具，不要回复其他内容。',
  )
  const proposal = window.getByRole('article', { name: '把这条记下来？' })
  await expect(proposal).toBeVisible({ timeout: 60_000 })
  await expect(proposal).toContainText('提交信息用中文')
  await proposal.getByRole('button', { name: '记住' }).click()
  await expect(proposal).toHaveCount(0)

  // 2. 下一轮的系统提示词带上这条记忆。
  await sendAndWait(window, '只回复「OK」，不要使用任何工具。')
  expect(latestMemorySection(userData)).toContain('提交信息用中文')

  // 3. 用户纠正：模型调用 update_memory，memoryId 来自 remember 的工具结果。
  await sendAndWait(
    window,
    '刚才记住的那条不对：请调用 update_memory 把它更正为「本项目的提交信息用英文」。memoryId 用 remember 工具返回的 id（对话历史里有）。只调用这一个工具，不要回复其他内容。',
  )

  // 4. 再下一轮：旧内容不再注入，新内容出现。
  await sendAndWait(window, '只回复「OK」，不要使用任何工具。')
  const memory = latestMemorySection(userData)
  expect(memory).toContain('提交信息用英文')
  expect(memory).not.toContain('提交信息用中文')

  await close()

  // 5. 取代链与审计事件：旧条被新条取代，更正走 memory.accepted（origin: correct）。
  const events = readEvents(userData)
  expect(
    ofType(events, 'memory.accepted').some((event) => event.payload['origin'] === 'correct'),
  ).toBe(true)
  const rows = memoryRows(userData)
  expect(rows.find((row) => row.content.includes('提交信息用中文'))?.superseded_by).toBeTruthy()
  expect(
    rows.find((row) => row.content.includes('提交信息用英文'))?.superseded_by ?? null,
  ).toBeNull()
})

test('真实模型：未说「记住」也能从对话自动提议（M10-02）', async ({ launch, userData }) => {
  test.setTimeout(300_000)
  const { window, close } = await launch()
  // 自动提取走主进程的辅助模型解析，必须在设置里配置真实提供方（环境变量的模型不经过这里）。
  await configureProvider(window, 'https://api.deepseek.com', KEY ?? '', 'deepseek', {
    id: 'deepseek-flash',
    contextWindow: 1_000_000,
    maxOutputTokens: 384_000,
  })
  await createSession(window, projectDir(userData), '自动记忆真实验收')

  // 只陈述约定，明确不要调用工具；提取器在回合结束后用真实模型生成提议。
  await sendAndWait(
    window,
    '这个项目的提交信息全部用中文写，以后也都这样。不要调用任何工具，只回复「知道了」。',
  )
  const proposal = window.getByRole('article', { name: '把这条记下来？' }).first()
  await expect(proposal).toBeVisible({ timeout: 120_000 })
  await expect(proposal).toContainText('中文')
  await proposal.getByRole('button', { name: '记住' }).click()

  // 确认后，下一轮注入这条自动提取的记忆。
  await sendAndWait(window, '只回复「OK」，不要使用任何工具。')
  expect(latestMemorySection(userData)).toContain('中文')

  await close()

  // 来源记为 extract，证明不是模型显式调用 remember 写进去的。
  const extracted = memoryRows(userData).filter((row) => row.source === 'extract')
  expect(extracted.some((row) => row.content.includes('中文'))).toBe(true)
})
