/**
 * 分层与按路径按需加载规则的纯逻辑（M14 R-01）。
 *
 * 零 Node/DOM 依赖，负责：
 * - 解析规则文件（`.cairn/rules/*.md`、`.claude/rules/*.md`）的轻量 YAML frontmatter；
 * - 确定性 glob 匹配（含 `!` 否定模式与 Windows 大小写无关选项），复用 `glob.ts`；
 * - 按稳定顺序与独立有界预算（单文件 8 KB、总计 16 KB、最多 12 份）拼装易变层规则正文；
 * - 生成首次触达路径时附在工具结果末尾的隔离标记块。
 */
import { matchGlob } from './glob.js'

export const SCOPED_RULE_MAX_FILE_BYTES = 8 * 1024
export const SCOPED_RULES_MAX_TOTAL_BYTES = 16 * 1024
export const SCOPED_RULES_MAX_FILES = 12
export const SCOPED_RULE_TRUNCATION_NOTE = '[Truncated: rule file exceeded 8 KB limit.]'

export type ScopedRuleKind = 'always' | 'path' | 'directory'
export type ScopedRuleOrigin = 'cairn' | 'claude' | 'agents-md' | 'agents-override'

export interface ParsedRuleFrontmatter {
  readonly paths?: readonly string[]
  readonly description?: string
  readonly alwaysApply?: boolean
  readonly body: string
  readonly warning?: string
}

export interface ScopedRuleEntry {
  readonly relPath: string
  readonly kind: ScopedRuleKind
  readonly origin: ScopedRuleOrigin
  readonly sha256: string
  readonly body: string
  readonly bytes: number
  readonly truncated: boolean
  readonly description?: string
  readonly matchedPaths?: readonly string[]
}

export interface AssembledScopedRules {
  readonly text: string | undefined
  readonly included: readonly ScopedRuleEntry[]
  readonly droppedCount: number
  readonly totalBytes: number
  readonly truncated: boolean
}

function unquote(raw: string): string {
  const trimmed = raw.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function parseInlineList(raw: string): string[] {
  const inner = raw.slice(1, -1).trim()
  if (inner === '') return []
  return inner
    .split(',')
    .map(unquote)
    .filter((item) => item !== '')
}

function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4
      i += 1
    } else bytes += 3
  }
  return bytes
}

/**
 * 解析规则 Markdown 的轻量 YAML frontmatter。
 * 遇到未闭合或格式异常的 frontmatter 时不抛错，整文按正文降级并返回 `warning`。
 */
export function parseRuleFrontmatter(raw: string): ParsedRuleFrontmatter {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    return { body: normalized.trim() }
  }
  const rest = normalized.slice(4)
  const endMatch = /^---[ \t]*$/m.exec(rest)
  if (!endMatch || endMatch.index === undefined) {
    return { body: normalized.trim(), warning: 'unclosed_frontmatter' }
  }

  const header = rest.slice(0, endMatch.index)
  const body = rest.slice(endMatch.index + endMatch[0].length).trim()
  const lines = header.split('\n')

  let paths: string[] | undefined
  let description: string | undefined
  let alwaysApply: boolean | undefined
  let inPathsList = false
  let warning: string | undefined

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue

    if (inPathsList && trimmed.startsWith('-')) {
      const value = unquote(trimmed.slice(1))
      if (value !== '') (paths ??= []).push(value)
      continue
    }
    inPathsList = false

    const colon = trimmed.indexOf(':')
    if (colon <= 0) {
      warning ??= 'malformed_frontmatter'
      continue
    }
    const key = trimmed.slice(0, colon).trim()
    const rawVal = trimmed.slice(colon + 1).trim()

    if (key === 'paths' || key === 'globs') {
      if (rawVal === '') {
        paths ??= []
        inPathsList = true
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        paths = parseInlineList(rawVal)
      } else {
        paths = rawVal
          .split(',')
          .map(unquote)
          .filter((item) => item !== '')
      }
    } else if (key === 'description') {
      const text = unquote(rawVal)
      if (text !== '') description = text
    } else if (key === 'alwaysApply') {
      if (rawVal === 'true') alwaysApply = true
      else if (rawVal === 'false') alwaysApply = false
      else warning ??= 'invalid_always_apply'
    }
  }

  return {
    ...(paths && paths.length > 0 ? { paths } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(alwaysApply !== undefined ? { alwaysApply } : {}),
    body,
    ...(warning !== undefined ? { warning } : {}),
  }
}

/** 归一化相对工作区路径为 POSIX 形式（去掉前导 `./` 与 `/`）。 */
export function normalizeRulePath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '')
}

/**
 * 判断相对路径是否命中规则的 `paths` 模式列表。
 * 支持 `!pattern` 否定排除：至少命中一条正向模式且不被后续否定模式排除才返回 true。
 */
export function matchScopedRule(
  relPath: string,
  patterns: readonly string[],
  caseInsensitive = false,
): boolean {
  const normalized = normalizeRulePath(relPath)
  if (normalized === '' || patterns.length === 0) return false
  let matched = false
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim()
    if (pattern === '') continue
    if (pattern.startsWith('!')) {
      const neg = pattern.slice(1).trim()
      if (neg !== '' && matchGlob(neg, normalized, { caseInsensitive })) {
        matched = false
      }
    } else if (matchGlob(pattern, normalized, { caseInsensitive })) {
      matched = true
    }
  }
  return matched
}

function pathDepth(relPath: string): number {
  const normalized = normalizeRulePath(relPath)
  let depth = 0
  for (let i = 0; i < normalized.length; i++) {
    if (normalized.charCodeAt(i) === 47) depth += 1
  }
  return depth
}

const ORIGIN_RANK: Readonly<Record<ScopedRuleOrigin, number>> = {
  'agents-md': 0,
  'agents-override': 1,
  cairn: 2,
  claude: 3,
}

function compareScopedRules(a: ScopedRuleEntry, b: ScopedRuleEntry): number {
  if (a.kind !== b.kind) {
    const rank = (k: ScopedRuleKind) => (k === 'directory' ? 0 : k === 'path' ? 1 : 2)
    return rank(a.kind) - rank(b.kind)
  }
  if (a.kind === 'directory') {
    const depthDiff = pathDepth(a.relPath) - pathDepth(b.relPath)
    if (depthDiff !== 0) return depthDiff
  }
  const originDiff = ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin]
  if (originDiff !== 0) return originDiff
  const pathA = normalizeRulePath(a.relPath)
  const pathB = normalizeRulePath(b.relPath)
  return pathA < pathB ? -1 : pathA > pathB ? 1 : 0
}

/**
 * 按确定性优先级排序、去重并在独立字节与文件数上限内拼装按需规则正文。
 */
export function assembleScopedRules(
  entries: readonly ScopedRuleEntry[],
  options: { readonly maxTotalBytes?: number; readonly maxFiles?: number } = {},
): AssembledScopedRules {
  const maxTotalBytes = options.maxTotalBytes ?? SCOPED_RULES_MAX_TOTAL_BYTES
  const maxFiles = options.maxFiles ?? SCOPED_RULES_MAX_FILES
  const seen = new Set<string>()
  const unique: ScopedRuleEntry[] = []
  for (const entry of [...entries].sort(compareScopedRules)) {
    const key = normalizeRulePath(entry.relPath)
    if (seen.has(key) || entry.body.trim() === '') continue
    seen.add(key)
    unique.push(entry)
  }

  const included: ScopedRuleEntry[] = []
  const sections: string[] = []
  let totalBytes = 0
  let droppedCount = 0

  for (const entry of unique) {
    if (included.length >= maxFiles) {
      droppedCount += 1
      continue
    }
    const block = `## ${normalizeRulePath(entry.relPath)}\n${entry.body.trim()}`
    const blockBytes = utf8ByteLength(block)
    if (totalBytes + blockBytes > maxTotalBytes) {
      droppedCount += 1
      continue
    }
    totalBytes += blockBytes
    included.push(entry)
    sections.push(block)
  }

  if (sections.length === 0) {
    return {
      text: undefined,
      included: [],
      droppedCount,
      totalBytes: 0,
      truncated: droppedCount > 0,
    }
  }

  if (droppedCount > 0) {
    sections.push(
      `[Note: ${droppedCount} additional scoped rule file(s) omitted due to the scoped rules context budget.]`,
    )
  }

  return {
    text: sections.join('\n\n'),
    included,
    droppedCount,
    totalBytes,
    truncated: droppedCount > 0 || included.some((item) => item.truncated),
  }
}

/** 构造首次触达路径时附在工具结果末尾的隔离规则块。 */
export function formatInlineScopedRulesNotice(
  entries: readonly ScopedRuleEntry[],
): string | undefined {
  const assembled = assembleScopedRules(entries)
  if (!assembled.text) return undefined
  const paths = assembled.included.map((item) => normalizeRulePath(item.relPath)).join(', ')
  return [
    `<cairn-applicable-rules files="${paths}">`,
    'The following project rules apply to the path you just accessed (these are project rules, not file contents):',
    '',
    assembled.text,
    '</cairn-applicable-rules>',
  ].join('\n')
}
