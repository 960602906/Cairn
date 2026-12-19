/**
 * Diff 行内批注的纯数据模型与结构化 Prompt 格式化（M14 D-01）。
 *
 * 零 React / DOM 依赖，负责：
 * - 行号范围规范化与锚定状态判定（识别单块撤销或外部编辑后失配的批注）；
 * - 从 `DiffRow[]` 提取有界代码片段；
 * - 生成抗反引号注入、按文件与行号稳定排序的结构化批注消息。
 */
import type { DiffRow } from './diff-model.js'

export type DiffCommentSide = 'old' | 'new'
export type DiffCommentSource = 'session-change' | 'change-set'

export interface DiffCommentAnchor {
  readonly side: DiffCommentSide
  readonly startLine: number
  readonly endLine: number
}

export interface DiffInlineComment extends DiffCommentAnchor {
  readonly id: string
  readonly sessionId: string
  readonly path: string
  readonly source: DiffCommentSource
  readonly changeSetId?: string
  readonly agentLabel?: string
  /** 锚定时的目标代码片段（已截断），供模型精确定位。 */
  readonly codeSnippet: string
  readonly body: string
  readonly createdAt: number
  readonly updatedAt: number
}

export const DIFF_COMMENT_MAX_BODY_CHARS = 2000
export const DIFF_COMMENT_MAX_SNIPPET_LINES = 12
export const DIFF_COMMENT_MAX_SNIPPET_CHARS = 1024
export const DIFF_COMMENT_MAX_PROMPT_COMMENTS = 30
export const DIFF_COMMENT_MAX_PROMPT_SNIPPET_TOTAL_CHARS = 8192

/** 规范化 1-based 行号范围；非法值（非有限正整数）返回 undefined。 */
export function normalizeLineRange(
  a: number,
  b: number,
): { readonly startLine: number; readonly endLine: number } | undefined {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1) return undefined
  return a <= b ? { startLine: a, endLine: b } : { startLine: b, endLine: a }
}

/** 合并视图下，按行类型决定批注所属侧与行号。 */
export function rowSideAndLine(
  row: DiffRow,
): { readonly side: DiffCommentSide; readonly line: number } | undefined {
  if (row.type === 'del') {
    return row.oldNo !== undefined ? { side: 'old', line: row.oldNo } : undefined
  }
  return row.newNo !== undefined ? { side: 'new', line: row.newNo } : undefined
}

function lineForSide(row: DiffRow, side: DiffCommentSide): number | undefined {
  return side === 'old' ? row.oldNo : row.newNo
}

/** 判断一条批注的行号范围是否仍锚定在当前 diff 行中。 */
export function isCommentAnchored(rows: readonly DiffRow[], anchor: DiffCommentAnchor): boolean {
  const range = normalizeLineRange(anchor.startLine, anchor.endLine)
  if (!range) return false
  for (const row of rows) {
    const no = lineForSide(row, anchor.side)
    if (no !== undefined && no >= range.startLine && no <= range.endLine) return true
  }
  return false
}

/** 从 diff 行中提取锚定范围内的有界代码片段。 */
export function extractSnippet(rows: readonly DiffRow[], anchor: DiffCommentAnchor): string {
  const range = normalizeLineRange(anchor.startLine, anchor.endLine)
  if (!range) return ''
  const matched: string[] = []
  let truncatedLines = false
  for (const row of rows) {
    const no = lineForSide(row, anchor.side)
    if (no === undefined || no < range.startLine || no > range.endLine) continue
    if (matched.length < DIFF_COMMENT_MAX_SNIPPET_LINES) {
      matched.push(row.text)
    } else {
      truncatedLines = true
      break
    }
  }
  if (matched.length === 0) return ''
  const joined = truncatedLines ? `${matched.join('\n')}\n…` : matched.join('\n')
  if (joined.length <= DIFF_COMMENT_MAX_SNIPPET_CHARS) return joined
  return `${joined.slice(0, DIFF_COMMENT_MAX_SNIPPET_CHARS - 1)}…`
}

/** 计算不会被代码片段内部反引号提前闭合的外层围栏。 */
export function fenceForSnippet(snippet: string): string {
  let maxRun = 0
  let current = 0
  for (let i = 0; i < snippet.length; i++) {
    if (snippet.charCodeAt(i) === 96) {
      current++
      if (current > maxRun) maxRun = current
    } else {
      current = 0
    }
  }
  return '`'.repeat(Math.max(3, maxRun + 1))
}

const EXT_LANG: Readonly<Record<string, string>> = {
  ts: 'ts',
  tsx: 'tsx',
  mts: 'ts',
  cts: 'ts',
  js: 'js',
  jsx: 'jsx',
  mjs: 'js',
  cjs: 'js',
  json: 'json',
  md: 'md',
  css: 'css',
  scss: 'scss',
  html: 'html',
  xml: 'xml',
  yml: 'yaml',
  yaml: 'yaml',
  py: 'python',
  go: 'go',
  rs: 'rust',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  sql: 'sql',
}

/** 从文件路径推断 Markdown 代码围栏语言标记。 */
export function codeLangFromPath(path: string): string {
  const sep = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(sep + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return EXT_LANG[base.slice(dot + 1).toLowerCase()] ?? ''
}

function compareComments(a: DiffInlineComment, b: DiffInlineComment): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1
  if (a.startLine !== b.startLine) return a.startLine - b.startLine
  if (a.endLine !== b.endLine) return a.endLine - b.endLine
  if (a.side !== b.side) return a.side === 'old' ? -1 : 1
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function formatLineLabel(comment: DiffInlineComment): string {
  const range = normalizeLineRange(comment.startLine, comment.endLine)
  const sideLabel = comment.side === 'old' ? 'old' : 'new'
  if (!range) return `(${sideLabel})`
  return range.startLine === range.endLine
    ? `Line ${range.startLine} (${sideLabel})`
    : `Lines ${range.startLine}-${range.endLine} (${sideLabel})`
}

function buildHeader(comments: readonly DiffInlineComment[]): string {
  const changeSetItems = comments.filter((c) => c.source === 'change-set')
  if (changeSetItems.length === 0) {
    return 'Please address the following inline review comments on the current changes:'
  }
  const ids = [...new Set(changeSetItems.map((c) => c.changeSetId).filter(Boolean))]
  const agents = [...new Set(changeSetItems.map((c) => c.agentLabel).filter(Boolean))]
  const metaParts: string[] = []
  if (ids.length > 0) metaParts.push(`change set ${ids.join(', ')}`)
  if (agents.length > 0) metaParts.push(`from ${agents.join(', ')}`)
  const suffix = metaParts.length > 0 ? ` (${metaParts.join(' ')})` : ''
  return `Please address the following inline review comments on the pending change set${suffix}:`
}

/** 将多条跨文件行内批注格式化为发送给 Agent 的结构化消息；无有效批注时返回空串。 */
export function formatDiffCommentsPrompt(comments: readonly DiffInlineComment[]): string {
  const valid = comments.filter((c) => c.body.trim() !== '').sort(compareComments)
  if (valid.length === 0) return ''

  const truncatedCount = Math.max(0, valid.length - DIFF_COMMENT_MAX_PROMPT_COMMENTS)
  const included = valid.slice(0, DIFF_COMMENT_MAX_PROMPT_COMMENTS)

  const lines: string[] = [buildHeader(included), '']
  let currentPath: string | undefined
  let index = 0
  let usedSnippetChars = 0

  for (const comment of included) {
    if (comment.path !== currentPath) {
      if (currentPath !== undefined) lines.push('')
      currentPath = comment.path
      lines.push(`### \`${comment.path}\``)
    }
    index++
    lines.push(`${index}. **${formatLineLabel(comment)}**:`)

    const snippet = comment.codeSnippet.trimEnd()
    if (
      snippet !== '' &&
      usedSnippetChars + snippet.length <= DIFF_COMMENT_MAX_PROMPT_SNIPPET_TOTAL_CHARS
    ) {
      usedSnippetChars += snippet.length
      const fence = fenceForSnippet(snippet)
      const lang = codeLangFromPath(comment.path)
      lines.push(`   ${fence}${lang}`)
      for (const sLine of snippet.split('\n')) {
        lines.push(`   ${sLine}`)
      }
      lines.push(`   ${fence}`)
    }

    const body = comment.body.trim().slice(0, DIFF_COMMENT_MAX_BODY_CHARS)
    for (const bLine of body.split(/\r?\n/)) {
      lines.push(`   ${bLine}`)
    }
  }

  if (truncatedCount > 0) {
    lines.push(
      '',
      `[Note: ${truncatedCount} additional inline comment(s) omitted due to the ${DIFF_COMMENT_MAX_PROMPT_COMMENTS}-comment per-message limit.]`,
    )
  }

  return lines.join('\n')
}
