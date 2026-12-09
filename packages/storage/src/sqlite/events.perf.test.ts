/**
 * 事件读取性能（M11-01）：`long-session` 夹具（1 个会话、2000 轮、约 3 万个事件）上
 * 按会话读取全部事件、按 `afterSeq` 读取尾部。只在 `CAIRN_PERF=1` 下运行，结果写入
 * `test-results/perf/`，由 `pnpm test:perf` 末尾的基线检查统一比较。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  buildSynthDataset,
  perfSample,
  writeSynthDataset,
  type PerfSample,
} from '@cairn/core/testing'
import { openSqliteStorage } from './storage.js'

const RUNS = 5
const TAIL_RUNS = 20

const dir = mkdtempSync(path.join(tmpdir(), 'cairn-events-perf-'))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

function writeSample(sample: PerfSample): void {
  const out = path.join(process.cwd(), 'test-results', 'perf')
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${sample.name}.json`), `${JSON.stringify(sample, null, 2)}\n`)
  console.log(
    `perf ${sample.name}: median ${sample.medianMs.toFixed(1)} ms, p95 ${sample.p95Ms.toFixed(1)} ms`,
  )
}

describe.runIf(process.env['CAIRN_PERF'] === '1')('event storage performance', () => {
  it('reads a long session and its tail', { timeout: 180_000 }, () => {
    const dataset = buildSynthDataset('long-session', { projectRoot: path.join(dir, 'projects') })
    const session = dataset.sessions[0]
    expect(session).toBeDefined()
    const storage = openSqliteStorage({ file: path.join(dir, 'cairn.db') })
    try {
      writeSynthDataset(storage, dataset)
      const sessionId = session!.sessionId
      const maxSeq = storage.events.maxSeq(sessionId)
      expect(maxSeq).toBeGreaterThan(20_000)

      const allRuns: number[] = []
      for (let run = 0; run < RUNS; run++) {
        const startedAt = performance.now()
        const events = storage.events.readAfter(sessionId, 0)
        allRuns.push(performance.now() - startedAt)
        expect(events.length).toBe(maxSeq)
      }

      const tailRuns: number[] = []
      for (let run = 0; run < TAIL_RUNS; run++) {
        const startedAt = performance.now()
        const events = storage.events.readAfter(sessionId, maxSeq - 500)
        tailRuns.push(performance.now() - startedAt)
        expect(events.length).toBeGreaterThanOrEqual(400)
      }

      writeSample(perfSample('storage.events.read-all-long-session', allRuns))
      writeSample(perfSample('storage.events.read-tail-long-session', tailRuns))
    } finally {
      storage.close()
    }
  })
})
