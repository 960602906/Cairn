/**
 * 长会话归约性能（M11-01）：对 `long-session` 夹具（1 个会话、2000 轮、约 3 万个事件）
 * 做完整归约，取 5 次中位数。只在 `CAIRN_PERF=1` 下运行，结果写入 `test-results/perf/`，
 * 由 `pnpm test:perf` 末尾的基线检查统一比较。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSessionView, reduceSessionEvents } from './session-view.js'
import { buildSynthDataset, perfSample, type PerfSample } from './testing/synth.js'

const RUNS = 5

function writeSample(sample: PerfSample): void {
  const dir = path.join(process.cwd(), 'test-results', 'perf')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, `${sample.name}.json`), `${JSON.stringify(sample, null, 2)}\n`)
  console.log(
    `perf ${sample.name}: median ${sample.medianMs.toFixed(1)} ms, p95 ${sample.p95Ms.toFixed(1)} ms`,
  )
}

describe.runIf(process.env['CAIRN_PERF'] === '1')('session-view performance', () => {
  it('reduces a 2000-turn session', { timeout: 120_000 }, () => {
    const dataset = buildSynthDataset('long-session')
    const session = dataset.sessions[0]
    expect(session).toBeDefined()
    expect(session!.events.length).toBeGreaterThan(20_000)

    const runs: number[] = []
    for (let run = 0; run < RUNS; run++) {
      const startedAt = performance.now()
      const view = reduceSessionEvents(createSessionView(session!.sessionId), session!.events)
      runs.push(performance.now() - startedAt)
      expect(view.messages.length).toBeGreaterThan(session!.turns)
    }

    const sample = perfSample('session-view.reduce-long-session', runs)
    writeSample(sample)
    expect(sample.medianMs).toBeGreaterThan(0)
  })
})
