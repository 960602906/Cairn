/**
 * 主进程分层与按路径按需规则发现服务（M14 R-03）。
 *
 * 职责：
 * - 安全扫描 `<workspace>/.cairn/rules/**\/*.md` 与（兼容开启时）`<workspace>/.claude/rules/**\/*.md`；
 * - 沿触达路径的祖先目录发现子目录 `AGENTS.md` / `AGENTS.override.md`（排除根目录）；
 * - 强安全边界：所有候选文件经 `realpathSync` 校验必须位于工作区内，扫描设深度（5）、文件数（100）
 *   与单文件字节（8 KB）硬上限，并记录已访问目录 inode 防止符号链接循环。
 */
import { createHash } from 'node:crypto'
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import {
  assembleScopedRules,
  decodeAgentsMd,
  matchScopedRule,
  normalizeRulePath,
  parseRuleFrontmatter,
  SCOPED_RULE_MAX_FILE_BYTES,
  SCOPED_RULE_TRUNCATION_NOTE,
  type ScopedRuleEntry,
  type ScopedRuleKind,
  type ScopedRuleOrigin,
} from '@cairn/core'
import type {
  ClaudeCompatMode,
  ProjectRuleInspectItem,
  ProjectRulesInspectResult,
} from '@cairn/protocol'
import { inspectRootInstructions } from './agents-md.js'

export const MAX_RULE_SCAN_DEPTH = 5
export const MAX_RULE_SCAN_FILES = 100

export interface ResolveScopedRulesOptions {
  readonly readScopedRules: boolean
  readonly claudeCompatMode?: ClaudeCompatMode
  readonly accessedPaths: readonly string[]
  readonly caseInsensitive?: boolean
}

export interface ResolvedScopedRulesResult {
  readonly text?: string
  readonly rules: readonly {
    readonly relPath: string
    readonly kind: ScopedRuleKind
    readonly origin: ScopedRuleOrigin
    readonly sha256: string
    readonly body: string
    readonly bytes: number
    readonly truncated: boolean
  }[]
  readonly dropped: number
  readonly totalBytes: number
  readonly truncated: boolean
}

interface ScannedRuleFile {
  readonly relPath: string
  readonly dedupKey: string
  readonly origin: 'cairn' | 'claude'
  readonly kind: 'always' | 'path'
  readonly paths?: readonly string[]
  readonly description?: string
  readonly warning?: string
  readonly sha256: string
  readonly body: string
  readonly bytes: number
  readonly truncated: boolean
}

function safeRealpath(target: string): string | undefined {
  try {
    return realpathSync(target)
  } catch {
    return undefined
  }
}

function isInsideRoot(realRoot: string, realTarget: string, caseInsensitive: boolean): boolean {
  const r = caseInsensitive ? realRoot.toLowerCase() : realRoot
  const t = caseInsensitive ? realTarget.toLowerCase() : realTarget
  if (t === r) return true
  const prefix = r.endsWith(sep) ? r : `${r}${sep}`
  return t.startsWith(prefix)
}

function readBoundedFile(
  absPath: string,
  maxBytes = SCOPED_RULE_MAX_FILE_BYTES,
):
  | {
      readonly text: string
      readonly sha256: string
      readonly bytes: number
      readonly truncated: boolean
    }
  | undefined {
  const stat = statSync(absPath)
  if (!stat.isFile()) return undefined
  const total = stat.size
  const toRead = Math.min(total, maxBytes)
  const buf = Buffer.alloc(toRead)
  const fd = openSync(absPath, 'r')
  try {
    let offset = 0
    while (offset < toRead) {
      offset += readSync(fd, buf, offset, toRead - offset, offset)
    }
  } finally {
    closeSync(fd)
  }
  const decoded = decodeAgentsMd(buf.subarray(0, toRead), total, maxBytes)
  if (!decoded) return undefined
  const body = decoded.truncated
    ? `${decoded.text.replace(/\n\n\[Truncated:[^\]]*\]$/, '')}\n\n${SCOPED_RULE_TRUNCATION_NOTE}`
    : decoded.text
  return {
    text: body,
    sha256: createHash('sha256').update(decoded.included).digest('hex'),
    bytes: total,
    truncated: decoded.truncated,
  }
}

function scanRuleDirectory(
  realRoot: string,
  baseRelDir: string,
  origin: 'cairn' | 'claude',
  caseInsensitive: boolean,
  counter: { count: number },
): ScannedRuleFile[] {
  const realStart = safeRealpath(join(realRoot, baseRelDir))
  if (!realStart || !isInsideRoot(realRoot, realStart, caseInsensitive)) return []

  const results: ScannedRuleFile[] = []
  const visitedDirs = new Set<string>()

  const walk = (realDir: string, depth: number) => {
    if (depth > MAX_RULE_SCAN_DEPTH || counter.count >= MAX_RULE_SCAN_FILES) return
    const dirStat = statSync(realDir)
    const dirKey = `${dirStat.dev}:${dirStat.ino}`
    if (visitedDirs.has(dirKey)) return
    visitedDirs.add(dirKey)

    const entries = readdirSync(realDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )

    for (const entry of entries) {
      if (counter.count >= MAX_RULE_SCAN_FILES) break
      const childReal = safeRealpath(join(realDir, entry.name))
      if (!childReal || !isInsideRoot(realRoot, childReal, caseInsensitive)) continue

      const childStat = statSync(childReal)

      if (childStat.isDirectory()) {
        walk(childReal, depth + 1)
        continue
      }
      if (!childStat.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue

      counter.count += 1
      const loaded = readBoundedFile(childReal)
      if (!loaded) continue
      const parsed = parseRuleFrontmatter(loaded.text)
      if (parsed.body === '') continue

      const relPath = normalizeRulePath(relative(realRoot, childReal))
      const relInsideRules = normalizeRulePath(relative(realStart, childReal))
      const isAlways = parsed.alwaysApply === true || !parsed.paths || parsed.paths.length === 0

      results.push({
        relPath,
        dedupKey: caseInsensitive ? relInsideRules.toLowerCase() : relInsideRules,
        origin,
        kind: isAlways ? 'always' : 'path',
        ...(parsed.paths ? { paths: parsed.paths } : {}),
        ...(parsed.description ? { description: parsed.description } : {}),
        ...(parsed.warning ? { warning: parsed.warning } : {}),
        sha256: loaded.sha256,
        body: parsed.body,
        bytes: loaded.bytes,
        truncated: loaded.truncated,
      })
    }
  }

  walk(realStart, 0)
  return results
}

function scanAllRuleFiles(
  realRoot: string,
  compatMode: ClaudeCompatMode,
  caseInsensitive: boolean,
): ScannedRuleFile[] {
  const counter = { count: 0 }
  const cairnFiles = scanRuleDirectory(realRoot, '.cairn/rules', 'cairn', caseInsensitive, counter)
  if (compatMode === 'off') return cairnFiles

  const cairnKeys = new Set(cairnFiles.map((f) => f.dedupKey))
  const claudeFiles = scanRuleDirectory(
    realRoot,
    '.claude/rules',
    'claude',
    caseInsensitive,
    counter,
  )
  return [...cairnFiles, ...claudeFiles.filter((f) => !cairnKeys.has(f.dedupKey))]
}

function readNamedFileInDir(
  realRoot: string,
  absDir: string,
  canonicalName: 'AGENTS.md' | 'AGENTS.override.md',
  caseInsensitive: boolean,
): ScopedRuleEntry | undefined {
  const entries = readdirSync(absDir, { withFileTypes: true })
  const lower = canonicalName.toLowerCase()
  const names = entries
    .filter((e) => e.isFile() || e.isSymbolicLink())
    .map((e) => e.name)
    .filter((n) => n.toLowerCase() === lower)
    .sort()
  const name = names.find((n) => n === canonicalName) ?? names[0]
  if (!name) return undefined

  const realFile = safeRealpath(join(absDir, name))
  if (!realFile || !isInsideRoot(realRoot, realFile, caseInsensitive)) return undefined
  const loaded = readBoundedFile(realFile)
  if (!loaded) return undefined
  return {
    relPath: normalizeRulePath(relative(realRoot, realFile)),
    kind: 'directory',
    origin: canonicalName === 'AGENTS.override.md' ? 'agents-override' : 'agents-md',
    sha256: loaded.sha256,
    body: loaded.text,
    bytes: loaded.bytes,
    truncated: loaded.truncated,
  }
}

function toRelativeAccessedPath(workspacePath: string, realRoot: string, rawPath: string): string {
  if (!isAbsolute(rawPath)) return normalizeRulePath(rawPath)
  const resolved = safeRealpath(rawPath)
  const fromReal = normalizeRulePath(relative(realRoot, resolved ?? rawPath))
  if (fromReal !== '' && !fromReal.startsWith('..')) return fromReal
  return normalizeRulePath(relative(workspacePath, rawPath))
}

function collectDirectoryRules(
  workspacePath: string,
  realRoot: string,
  accessedPaths: readonly string[],
  caseInsensitive: boolean,
): ScopedRuleEntry[] {
  const dirs = new Set<string>()
  for (const rawPath of accessedPaths) {
    const rel = toRelativeAccessedPath(workspacePath, realRoot, rawPath)
    if (rel === '' || rel.startsWith('..')) continue
    let current = dirname(rel)
    while (current && current !== '.' && current !== '/') {
      dirs.add(current)
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }

  const out: ScopedRuleEntry[] = []
  for (const relDir of dirs) {
    const absDir = join(realRoot, relDir)
    const realDir = safeRealpath(absDir)
    if (!realDir || !isInsideRoot(realRoot, realDir, caseInsensitive)) continue
    const agents = readNamedFileInDir(realRoot, realDir, 'AGENTS.md', caseInsensitive)
    if (agents) out.push(agents)
    const override = readNamedFileInDir(realRoot, realDir, 'AGENTS.override.md', caseInsensitive)
    if (override) out.push(override)
  }
  return out
}

/** 根据本会话已触达的路径列表，解析并拼装适用的分层与路径规则。 */
export function resolveScopedRules(
  workspacePath: string,
  options: ResolveScopedRulesOptions,
): ResolvedScopedRulesResult {
  if (!options.readScopedRules) {
    return { rules: [], dropped: 0, totalBytes: 0, truncated: false }
  }
  const realRoot = safeRealpath(workspacePath)
  if (!realRoot) {
    return { rules: [], dropped: 0, totalBytes: 0, truncated: false }
  }

  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32'
  const compatMode = options.claudeCompatMode ?? 'fallback'
  const normalizedAccessed = options.accessedPaths
    .map((p) => toRelativeAccessedPath(workspacePath, realRoot, p))
    .filter((p) => p !== '' && !p.startsWith('..'))

  const scanned = scanAllRuleFiles(realRoot, compatMode, caseInsensitive)
  const matchedEntries: ScopedRuleEntry[] = []

  for (const file of scanned) {
    if (file.kind === 'always') {
      matchedEntries.push({
        relPath: file.relPath,
        kind: 'always',
        origin: file.origin,
        sha256: file.sha256,
        body: file.body,
        bytes: file.bytes,
        truncated: file.truncated,
      })
      continue
    }
    if (
      file.paths &&
      normalizedAccessed.some((rel) => matchScopedRule(rel, file.paths!, caseInsensitive))
    ) {
      matchedEntries.push({
        relPath: file.relPath,
        kind: 'path',
        origin: file.origin,
        sha256: file.sha256,
        body: file.body,
        bytes: file.bytes,
        truncated: file.truncated,
      })
    }
  }

  const dirRules = collectDirectoryRules(
    workspacePath,
    realRoot,
    normalizedAccessed,
    caseInsensitive,
  )
  const assembled = assembleScopedRules([...matchedEntries, ...dirRules])

  return {
    ...(assembled.text ? { text: assembled.text } : {}),
    rules: assembled.included.map((item) => ({
      relPath: item.relPath,
      kind: item.kind,
      origin: item.origin,
      sha256: item.sha256,
      body: item.body,
      bytes: item.bytes,
      truncated: item.truncated,
    })),
    dropped: assembled.droppedCount,
    totalBytes: assembled.totalBytes,
    truncated: assembled.truncated,
  }
}

/** 只读检查项目的根指令与规则文件清单（供 `project.rules.inspect` 与设置页展示）。 */
export function inspectProjectRules(
  workspacePath: string,
  options: {
    readonly readAgentsMd: boolean
    readonly readScopedRules: boolean
    readonly claudeCompatMode?: ClaudeCompatMode
    readonly caseInsensitive?: boolean
  },
): ProjectRulesInspectResult {
  const realRoot = safeRealpath(workspacePath)
  if (!realRoot) return { rootFiles: [], scopedFiles: [] }

  const compatMode = options.claudeCompatMode ?? 'fallback'
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32'
  const rootFiles = inspectRootInstructions(realRoot, {
    readAgentsMd: options.readAgentsMd,
    claudeCompatMode: compatMode,
  })

  if (!options.readScopedRules) {
    return { rootFiles, scopedFiles: [] }
  }

  const scanned = scanAllRuleFiles(realRoot, compatMode, caseInsensitive)
  const scopedFiles: ProjectRuleInspectItem[] = scanned.map((file) => ({
    relPath: file.relPath,
    kind: file.kind,
    origin: file.origin,
    bytes: file.bytes,
    truncated: file.truncated,
    ...(file.paths ? { paths: [...file.paths] } : {}),
    ...(file.description ? { description: file.description } : {}),
    ...(file.warning ? { warning: file.warning } : {}),
  }))

  return { rootFiles, scopedFiles }
}
