// @ts-check
/**
 * 性能基线门禁（M11-01）：读取 `test-results/perf/*.json`，与 `scripts/perf-baseline.json`
 * 中记录的基线比较。任一指标的中位数超过「基线 × 1.5」时失败。
 *
 * 基线按平台记录；缺少当前平台的条目时退回 `default`（首次基线在 macOS 上测得）。
 * 没有结果文件时只警告（例如本地忘了设置 `CAIRN_PERF=1`），不阻断。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** CI 机器波动大，先用宽门槛；M11-02 完成后再收紧。 */
export const BASELINE_SCALE = 1.5
/** 亚毫秒级指标的计时噪声很大，门槛至少给 10 ms。 */
export const MIN_LIMIT_MS = 10

/**
 * @typedef {{ name: string, medianMs: number, p95Ms?: number, runs?: number[] }} PerfSample
 * @typedef {{ medianMs: number, p95Ms?: number }} BaselineEntry
 * @typedef {{ default?: BaselineEntry } & Partial<Record<NodeJS.Platform, BaselineEntry>>} BaselineByPlatform
 * @typedef {{ tests: Record<string, BaselineByPlatform> }} PerfBaseline
 */

/**
 * @param {readonly PerfSample[]} samples
 * @param {PerfBaseline} baseline
 * @param {NodeJS.Platform} platform
 */
export function evaluateBaseline(samples, baseline, platform) {
  /** @type {{ name: string, medianMs: number, limitMs: number }[]} */
  const compared = []
  /** @type {{ name: string, medianMs: number, limitMs: number }[]} */
  const failures = []
  /** @type {string[]} */
  const missingBaseline = []
  const seen = new Set(samples.map((sample) => sample.name))

  for (const sample of samples) {
    const entry = baseline.tests[sample.name]?.[platform] ?? baseline.tests[sample.name]?.default
    if (entry === undefined) {
      missingBaseline.push(sample.name)
      continue
    }
    const limitMs = Math.max(entry.medianMs * BASELINE_SCALE, MIN_LIMIT_MS)
    compared.push({ name: sample.name, medianMs: sample.medianMs, limitMs })
    if (sample.medianMs > limitMs) {
      failures.push({ name: sample.name, medianMs: sample.medianMs, limitMs })
    }
  }

  const missingSamples = Object.keys(baseline.tests).filter((name) => !seen.has(name))
  return { compared, failures, missingBaseline, missingSamples }
}

/** @param {string} dir */
export function readSamples(dir) {
  if (!existsSync(dir)) return []
  /** @type {PerfSample[]} */
  const samples = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    samples.push(
      /** @type {PerfSample} */ (JSON.parse(readFileSync(path.join(dir, entry.name), 'utf8'))),
    )
  }
  return samples
}

function main() {
  const root = process.cwd()
  const baselineFile = path.join(root, 'scripts', 'perf-baseline.json')
  if (!existsSync(baselineFile)) {
    console.warn('perf baseline: scripts/perf-baseline.json 不存在，跳过门禁')
    return
  }
  /** @type {PerfBaseline} */
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'))
  const samples = readSamples(path.join(root, 'test-results', 'perf'))
  if (samples.length === 0) {
    console.warn('perf baseline: 没有 test-results/perf/*.json（需要 CAIRN_PERF=1），跳过门禁')
    return
  }

  const { compared, failures, missingBaseline, missingSamples } = evaluateBaseline(
    samples,
    baseline,
    process.platform,
  )
  for (const item of compared) {
    console.log(
      `perf baseline (${process.platform}): ${item.name} ${item.medianMs.toFixed(1)} ms ` +
        `<= ${item.limitMs.toFixed(1)} ms（基线 × ${BASELINE_SCALE}）`,
    )
  }
  for (const name of missingBaseline) console.log(`perf baseline: ${name} 没有基线记录，只上报`)
  for (const name of missingSamples)
    console.warn(`perf baseline: 缺少 ${name} 的结果（测试被跳过？）`)

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(
        `perf baseline 超出：${failure.name} ${failure.medianMs.toFixed(1)} ms > ` +
          `${failure.limitMs.toFixed(1)} ms（基线 × ${BASELINE_SCALE}）`,
      )
    }
    process.exitCode = 1
  }
  if (process.env['CAIRN_PERF'] === '1' && missingSamples.length > 0) {
    console.error('perf baseline: 有测试没有产出结果，门禁无法覆盖')
    process.exitCode = 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
