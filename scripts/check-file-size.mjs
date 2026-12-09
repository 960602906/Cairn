// @ts-check
/**
 * 源文件大小门禁（M11-06）：非测试、非生成的源文件不超过 800 行。
 *
 * - 扫描 `packages/*\/src`、`apps/*\/src`，跳过 `dist` / `out` / `node_modules`、测试文件、
 *   类型声明、测试夹具目录（`src/testing`）。
 * - 超过 800 行的文件必须在 `scripts/file-size-allowlist.json` 中登记，并写理由与计划处理时间。
 * - 豁免清单只能缩小：当前行数不得超过登记值；拆分到 800 行以内后必须从清单移除。
 *
 * 用法：node scripts/check-file-size.mjs
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const MAX_LINES = 800
export const ROOTS = ['packages', 'apps']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'testing'])
const SOURCE_FILE = /\.[cm]?[jt]sx?$/

/**
 * @typedef {{ path: string, lines: number, reason: string, plan: string }} AllowlistEntry
 * @typedef {{ files: AllowlistEntry[] }} AllowlistFile
 */

/**
 * 列出某个包的 `src` 下需要检查的源文件（相对仓库根目录）。
 * @param {string} root
 */
export function sourceFiles(root) {
  /** @type {string[]} */
  const out = []
  /** @param {string} dir */
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!SOURCE_FILE.test(entry.name)) continue
      if (entry.name.endsWith('.d.ts') || entry.name.includes('.test.')) continue
      out.push(full)
    }
  }
  for (const group of ROOTS) {
    const groupDir = join(root, group)
    if (!existsSync(groupDir)) continue
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const src = join(groupDir, entry.name, 'src')
      if (existsSync(src)) walk(src)
    }
  }
  return out.map((file) => relative(root, file).replaceAll('\\', '/'))
}

/**
 * 行数按物理行计算（与 `wc -l` 一致：末尾换行不算额外一行）。
 * @param {string} content
 */
export function countLines(content) {
  if (content === '') return 0
  return content.split('\n').length - (content.endsWith('\n') ? 1 : 0)
}

/**
 * @param {Record<string, number>} linesByFile 相对路径 → 行数
 * @param {Record<string, AllowlistEntry>} allowlist
 * @returns {string[]}
 */
export function checkSizes(linesByFile, allowlist) {
  /** @type {string[]} */
  const violations = []
  for (const [file, lines] of Object.entries(linesByFile)) {
    const entry = allowlist[file]
    if (lines <= MAX_LINES) {
      if (entry !== undefined) {
        violations.push(`${file}: ${lines} 行已不超过 ${MAX_LINES} 行，请从豁免清单移除`)
      }
      continue
    }
    if (entry === undefined) {
      violations.push(`${file}: ${lines} 行，超过 ${MAX_LINES} 行且不在豁免清单`)
      continue
    }
    if (lines > entry.lines) {
      violations.push(`${file}: ${lines} 行，超过豁免记录 ${entry.lines} 行（豁免清单只能缩小）`)
    }
  }
  for (const [file, entry] of Object.entries(allowlist)) {
    if (linesByFile[file] === undefined) {
      violations.push(`${file}: 豁免清单中的文件不存在（记录 ${entry.lines} 行）`)
    }
  }
  return violations
}

/** @param {string} root */
export function checkAll(root = process.cwd()) {
  const allowlistFile = join(root, 'scripts', 'file-size-allowlist.json')
  /** @type {AllowlistFile} */
  const allowlist = existsSync(allowlistFile)
    ? JSON.parse(readFileSync(allowlistFile, 'utf8'))
    : { files: [] }
  /** @type {Record<string, AllowlistEntry>} */
  const byPath = {}
  for (const entry of allowlist.files) byPath[entry.path] = entry

  /** @type {Record<string, number>} */
  const linesByFile = {}
  for (const file of sourceFiles(root)) {
    linesByFile[file] = countLines(readFileSync(resolve(root, file), 'utf8'))
  }
  return { violations: checkSizes(linesByFile, byPath), files: linesByFile, allowlist: byPath }
}

/* v8 ignore start -- CLI 入口只在命令行运行；单元测试直接覆盖 checkSizes */
function main() {
  const { violations, files, allowlist } = checkAll()
  if (violations.length > 0) {
    for (const violation of violations) console.error(violation)
    process.exitCode = 1
    return
  }
  console.log(
    `file size check passed (${Object.keys(files).length} files, ` +
      `${Object.keys(allowlist).length} allowlisted)`,
  )
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
/* v8 ignore stop */
