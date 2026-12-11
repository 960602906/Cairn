/**
 * 长会话「快照 + 尾部增量」打开路径（ADR-0064），对应主进程 `getView` / `session.subscribe`。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { decodeSessionViewSnapshot, reduceSessionEvents } from '@cairn/core'
import {
  buildSynthDataset,
  perfSample,
  seedSessionViewSnapshots,
  writeSynthDataset,
  type PerfSample,
} from '@cairn/core/testing'
import { openSqliteStorage } from './storage.js'

const RUNS = 5
const dir = mkdtempSync(path.join(tmpdir(), 'cairn-snapshot-open-perf-'))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

function writeSample(sample: PerfSample): void {
  const out = path.join(process.cwd(), 'test-results', 'perf')
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${sample.name}.json`), `${JSON.stringify(sample, null, 2)}\n`)
  console.log(
    `perf ${sample.name}: median ${sample.medianMs.toFixed(1)} ms, p95 ${sample.p95Ms.toFixed(1)} ms`,
  )
}

describe.runIf(process.env['CAIRN_PERF'] === '1')('session view snapshot open', () => {
  it('loads snapshot and applies empty tail', { timeout: 180_000 }, () => {
    const dataset = buildSynthDataset('long-session', { projectRoot: path.join(dir, 'projects') })
    const session = dataset.sessions[0]
    expect(session).toBeDefined()
    const storage = openSqliteStorage({ file: path.join(dir, 'cairn-snapshot.db') })
    try {
      writeSynthDataset(storage, dataset)
      seedSessionViewSnapshots(storage.sessionViewSnapshots, dataset)
      const sessionId = session!.sessionId
      const record = storage.sessionViewSnapshots.get(sessionId)
      expect(record).toBeDefined()

      const runs: number[] = []
      for (let run = 0; run < RUNS; run++) {
        const startedAt = performance.now()
        const snapshot = decodeSessionViewSnapshot({
          sessionId,
          seq: record!.seq,
          version: record!.version,
          payload: record!.payload,
        })
        expect(snapshot).toBeDefined()
        const tail = storage.events.readAfter(sessionId, snapshot!.lastSeq)
        expect(tail.length).toBe(0)
        reduceSessionEvents(snapshot!, tail)
        runs.push(performance.now() - startedAt)
      }

      writeSample(perfSample('session-view.open-long-session-with-snapshot', runs))
    } finally {
      storage.close()
    }
  })
})
