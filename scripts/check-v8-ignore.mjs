// @ts-check
/**
 * `v8 ignore` 审计（P2-12）：覆盖率门槛有一部分依赖 66 处 `v8 ignore` 豁免，必须定期审计、
 * 避免把真实缺口也忽略掉。这个检查把审计变成持续强制的约定：
 *
 * - 每处 `v8 ignore next` / `next N` / `start` 必须在同一行带 `-- 理由`：写的人必须说清
 *   为什么这条分支覆盖不到，审计时读理由就能判断是真豁免还是掩盖缺口；
 * - `start` 必须在同一文件里有配对的 `stop`，且不能先出现 `stop`。
 *
 * 用法：node scripts/check-v8-ignore.mjs
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOTS = ['packages', 'apps/desktop/src']

/** 需要带同行理由的指令；`stop` 是配对标记，不需要理由。 */
const DIRECTIVE = /\bv8 ignore\s+(next(?:\s+\d+)?|start)(\s+--)?/g
const START = /\bv8 ignore start\b/g
const STOP = /\bv8 ignore stop\b/g

/**
 * @param {string} dir
 * @returns {string[]}
 */
export function sourceFiles(dir) {
  /** @type {string[]} */
  const out = []
  /** @param {string} current */
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') continue
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
    }
  }
  walk(dir)
  return out
}

/**
 * 检查一份文件，返回违规行（`<行号>: <问题>`）；没有违规时为空数组。
 * @param {string} file
 * @param {string} content
 * @returns {string[]}
 */
export function checkFile(file, content) {
  const violations = []
  const lines = content.split('\n')
  let depth = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    for (const match of line.matchAll(DIRECTIVE)) {
      if (match[2] === undefined) {
        violations.push(`${file}:${index + 1}: v8 ignore ${match[1]} 缺少同一行的「-- 理由」`)
      }
    }
    const starts = line.match(START)?.length ?? 0
    const stops = line.match(STOP)?.length ?? 0
    depth += starts - stops
    if (depth < 0) {
      violations.push(`${file}:${index + 1}: v8 ignore stop 出现在配对 start 之前`)
      depth = 0
    }
  }
  if (depth > 0) violations.push(`${file}: v8 ignore start 没有配对的 stop`)
  return violations
}

export function checkAll() {
  const files = ROOTS.flatMap(sourceFiles)
  return files.flatMap((file) => checkFile(file, readFileSync(file, 'utf8')))
}

const violations = checkAll()
if (violations.length > 0) {
  for (const violation of violations) console.error(violation)
  process.exit(1)
}
console.log(`v8 ignore audit passed (${ROOTS.flatMap(sourceFiles).length} files)`)
