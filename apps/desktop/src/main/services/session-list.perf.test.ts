/**
 * 会话列表性能（M11-01）：`large` 夹具（500 个会话、约 20 万个事件）上调用 `session.list`。
 * 列表只读轻量头部（标题/时间来自会话记录，状态来自定向事件读取），不重放完整历史。
 * 只在 `CAIRN_PERF=1` 下运行，结果写入 `test-results/perf/`，由 `pnpm test:perf` 末尾的基线检查比较。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { perfSample, type PerfSample } from '@cairn/core/testing'
import { openSqliteStorage } from '@cairn/storage'
import { generateSynthDatabase } from '../../../e2e/fixtures/synth-db.js'
import { createSessionEventService } from './event-service.js'
import { createSessionManager } from './session-manager.js'

const RUNS = 5

const dir = mkdtempSync(path.join(tmpdir(), 'cairn-session-list-perf-'))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

function writeSample(sample: PerfSample): void {
  const out = path.join(process.cwd(), 'test-results', 'perf')
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${sample.name}.json`), `${JSON.stringify(sample, null, 2)}\n`)
  console.log(
    `perf ${sample.name}: median ${sample.medianMs.toFixed(1)} ms, p95 ${sample.p95Ms.toFixed(1)} ms`,
  )
}

describe.runIf(process.env['CAIRN_PERF'] === '1')('session list performance', () => {
  it('lists 500 sessions with 200k events', { timeout: 180_000 }, () => {
    const file = path.join(dir, 'cairn.db')
    const generated = generateSynthDatabase(file, 'large', {
      projectRoot: path.join(dir, 'projects'),
    })
    expect(generated.sessions.length).toBe(500)
    expect(generated.eventCount).toBeGreaterThan(190_000)

    const storage = openSqliteStorage({ file })
    try {
      const events = createSessionEventService({ storage })
      const manager = createSessionManager({
        storage,
        events,
        supervisor: {
          startHost: async () => {
            throw new Error('session.list 不应启动宿主')
          },
        },
        runDefaults: {
          agent: { id: 'default', version: 1 },
          model: { providerId: 'deepseek', modelId: 'deepseek-v4.1-flash' },
          mode: 'interactive',
          limits: {},
        },
      })

      // 预热：首次 list 会准备语句并填充 SQLite 缓存，不计入样本。
      expect(manager.list({}).sessions.length).toBe(500)

      const runs: number[] = []
      for (let run = 0; run < RUNS; run++) {
        const startedAt = performance.now()
        const listed = manager.list({})
        runs.push(performance.now() - startedAt)
        expect(listed.sessions.length).toBe(500)
      }

      writeSample(perfSample('session-list.large', runs))
    } finally {
      storage.close()
    }
  })
})
