import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BASELINE_SCALE,
  MIN_LIMIT_MS,
  evaluateBaseline,
  readSamples,
} from './check-perf-baseline.mjs'

const baseline = {
  tests: {
    'perf.a': { default: { medianMs: 100 } },
    'perf.b': { darwin: { medianMs: 200 }, linux: { medianMs: 500 } },
  },
}

describe('readSamples', () => {
  it('reads JSON samples and ignores other files', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'perf-samples-'))
    try {
      writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ name: 'a', medianMs: 1 }))
      writeFileSync(path.join(dir, 'notes.txt'), 'ignored')
      mkdirSync(path.join(dir, 'nested.json'))
      expect(readSamples(dir)).toEqual([{ name: 'a', medianMs: 1 }])
      expect(readSamples(path.join(dir, 'missing'))).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('evaluateBaseline', () => {
  it('passes samples within baseline × scale', () => {
    const result = evaluateBaseline(
      [{ name: 'perf.a', medianMs: 100 * BASELINE_SCALE }],
      baseline,
      'linux',
    )
    expect(result.failures).toEqual([])
    expect(result.compared).toEqual([
      { name: 'perf.a', medianMs: 150, limitMs: 100 * BASELINE_SCALE },
    ])
  })

  it('fails samples above baseline × scale and prefers the platform entry', () => {
    const result = evaluateBaseline(
      [
        { name: 'perf.a', medianMs: 151 },
        { name: 'perf.b', medianMs: 751 },
      ],
      baseline,
      'linux',
    )
    expect(result.failures.map((failure) => failure.name)).toEqual(['perf.a', 'perf.b'])
  })

  it('applies a floor to sub-millisecond baselines', () => {
    const result = evaluateBaseline(
      [{ name: 'perf.tiny', medianMs: MIN_LIMIT_MS - 1 }],
      { tests: { 'perf.tiny': { default: { medianMs: 1 } } } },
      'darwin',
    )
    expect(result.compared[0]?.limitMs).toBe(MIN_LIMIT_MS)
    expect(result.failures).toEqual([])
  })

  it('falls back to default and reports missing baselines and missing samples', () => {
    const result = evaluateBaseline(
      [
        { name: 'perf.a', medianMs: 120 },
        { name: 'perf.unknown', medianMs: 1 },
      ],
      baseline,
      'linux',
    )
    expect(result.failures).toEqual([])
    expect(result.missingBaseline).toEqual(['perf.unknown'])
    expect(result.missingSamples).toEqual(['perf.b'])
  })
})
