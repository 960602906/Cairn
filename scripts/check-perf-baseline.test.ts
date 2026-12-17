import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BASELINE_SCALE,
  MIN_LIMIT_MS,
  evaluateBaseline,
  readSamples,
  runCheck,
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

function scratch(): string {
  return mkdtempSync(path.join(tmpdir(), 'perf-baseline-'))
}

function writeBaseline(root: string, value: unknown): void {
  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  writeFileSync(path.join(root, 'scripts', 'perf-baseline.json'), JSON.stringify(value))
}

function writeSample(root: string, value: unknown): void {
  const dir = path.join(root, 'test-results', 'perf')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'sample.json'), JSON.stringify(value))
}

function collector() {
  const logs: string[] = []
  const warns: string[] = []
  const errors: string[] = []
  return {
    output: {
      log: (message: string) => logs.push(message),
      warn: (message: string) => warns.push(message),
      error: (message: string) => errors.push(message),
    },
    logs,
    warns,
    errors,
  }
}

describe('runCheck', () => {
  it('skips without a baseline or without samples', () => {
    const root = scratch()
    try {
      const missingBaseline = collector()
      expect(runCheck({ root, env: {}, output: missingBaseline.output })).toBe(0)
      expect(missingBaseline.warns[0]).toContain('perf-baseline.json 不存在')

      writeBaseline(root, { tests: {} })
      const missingSamples = collector()
      expect(runCheck({ root, env: {}, output: missingSamples.output })).toBe(0)
      expect(missingSamples.warns[0]).toContain('没有 test-results/perf')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns 0 within the limit and 1 above it', () => {
    const root = scratch()
    try {
      writeBaseline(root, { tests: { 'perf.a': { default: { medianMs: 100 } } } })
      writeSample(root, { name: 'perf.a', medianMs: 120 })
      const pass = collector()
      expect(runCheck({ root, platform: 'darwin', env: {}, output: pass.output })).toBe(0)
      expect(pass.logs[0]).toContain('perf.a')

      writeSample(root, { name: 'perf.a', medianMs: 151 })
      const fail = collector()
      expect(runCheck({ root, platform: 'darwin', env: {}, output: fail.output })).toBe(1)
      expect(fail.errors[0]).toContain('perf baseline 超出')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails on missing results only when CAIRN_PERF=1', () => {
    const root = scratch()
    try {
      writeBaseline(root, {
        tests: {
          'perf.a': { default: { medianMs: 100 } },
          'perf.b': { default: { medianMs: 100 } },
        },
      })
      writeSample(root, { name: 'perf.a', medianMs: 100 })
      const lenient = collector()
      expect(runCheck({ root, platform: 'darwin', env: {}, output: lenient.output })).toBe(0)
      expect(lenient.warns[0]).toContain('缺少 perf.b')
      const strict = collector()
      expect(
        runCheck({ root, platform: 'darwin', env: { CAIRN_PERF: '1' }, output: strict.output }),
      ).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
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

  it('applies targetMs when it is stricter than baseline × scale', () => {
    const result = evaluateBaseline(
      [{ name: 'perf.a', medianMs: 120 }],
      { tests: { 'perf.a': { default: { medianMs: 100, targetMs: 110 } } } },
      'darwin',
    )
    expect(result.compared[0]).toEqual({
      name: 'perf.a',
      medianMs: 120,
      limitMs: 110,
      targetMs: 110,
    })
    expect(result.failures.map((failure) => failure.name)).toEqual(['perf.a'])
  })

  it('uses the default baseline when the platform entry is absent', () => {
    const result = evaluateBaseline(
      [{ name: 'perf.a', medianMs: 120 }],
      { tests: { 'perf.a': { default: { medianMs: 100 } } } },
      'win32',
    )
    expect(result.compared[0]?.limitMs).toBe(100 * BASELINE_SCALE)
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
