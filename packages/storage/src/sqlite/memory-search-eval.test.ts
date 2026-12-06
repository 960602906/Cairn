import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openSqliteStorage } from './storage.js'

/**
 * 检索评价（M10-03，ADR-0062 §10）：中文与中英混排的 120 条语料，top-5 命中率 ≥ 0.90，
 * 且明显优于按更新时间 FIFO 的基线。离线、无嵌入，只走 FTS5 trigram + LIKE。
 */
const QUERIES = [
  '发布前检查',
  '测试命令',
  '提交信息格式',
  '依赖管理',
  '分支命名',
  '代码评审',
  '日志规范',
  '错误处理',
  '配置来源',
  '数据迁移',
  '接口版本',
  '权限模型',
  '缓存策略',
  '并发控制',
  '超时设置',
  '重试策略',
  '回滚流程',
  '监控告警',
  '文档更新',
  '安全审计',
] as const

const DISTRACTOR =
  '项目约定：写完代码后跑一遍检查并观察输出，必要时向周围同事确认，不要把临时路径写进说明。'

const dirs: string[] = []
function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-memory-eval-'))
  dirs.push(dir)
  return path.join(dir, 'cairn.db')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('记忆检索评价（M10-03）', () => {
  it('120 条中英语料的 top-5 命中率 ≥ 0.90，并优于 FIFO 基线', () => {
    let clock = 1
    const storage = openSqliteStorage({ file: tempFile(), now: () => clock++ })
    storage.projects.create({ projectId: 'p1', name: 'Eval', path: '/work/eval' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/eval',
      title: '检索评价',
    })

    const expected = new Map<string, string>()
    // 目标条目先创建（FIFO 会排在最后）， distractors 后创建，模拟条目增长后的真实场景。
    for (const [index, query] of QUERIES.entries()) {
      const memoryId = `target-${index}`
      storage.memories.create({
        memoryId,
        scope: 'project',
        projectId: 'p1',
        content: `${query}：这是本项目确认过的约定，适用于所有会话。`,
      })
      expected.set(query, memoryId)
    }
    for (let index = 0; index < 100; index += 1) {
      storage.memories.create({
        memoryId: `distractor-${index}`,
        scope: 'project',
        projectId: 'p1',
        content: `${DISTRACTOR}（${index}${index % 2 === 0 ? ' English note' : ''}）`,
      })
    }

    const topFiveHit = (entryId: string | undefined, ids: readonly string[]): boolean =>
      entryId !== undefined && ids.includes(entryId)

    let searchHits = 0
    let fifoHits = 0
    for (const query of QUERIES) {
      const found = storage.memories.search({
        query,
        projectId: 'p1',
        sessionId: 's1',
        scopes: ['project'],
        limit: 5,
      })
      if (
        topFiveHit(
          expected.get(query),
          found.map((entry) => entry.memoryId),
        )
      )
        searchHits += 1

      const fifo = storage.memories
        .list({ projectId: 'p1', sessionId: 's1', status: 'active' })
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5)
        .map((entry) => entry.memoryId)
      if (topFiveHit(expected.get(query), fifo)) fifoHits += 1
    }

    expect(searchHits / QUERIES.length).toBeGreaterThanOrEqual(0.9)
    expect(fifoHits).toBeLessThan(searchHits)

    // 纠正后旧条目不再被检索到（stale-after-correction = 0）。
    storage.memories.create({
      memoryId: 'corrected',
      scope: 'project',
      projectId: 'p1',
      content: '发布流程已更新：先跑完整检查',
    })
    storage.memories.supersede('target-0', 'corrected')
    expect(
      storage.memories.search({ query: '发布前检查', projectId: 'p1', sessionId: 's1' }),
    ).toEqual([])
    expect(
      storage.memories
        .search({ query: '完整检查', projectId: 'p1', sessionId: 's1' })
        .map((entry) => entry.memoryId),
    ).toEqual(['corrected'])

    storage.close()
  })
})
