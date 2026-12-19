/**
 * 大文件结构概览（M12-07.3）：当未显式指定 `offset`/`limit` 且文件超过阈值（> 2000 行或 > 200 KB）时，
 * 提取顶层声明、导出、类与函数位置；若文件无明显结构（如纯日志或数据文件），返回空列表以退回常规分段读取。
 */
export const READ_FILE_OVERVIEW_LINES = 2000
export const READ_FILE_OVERVIEW_BYTES = 200 * 1024
const MAX_OUTLINE_ITEMS = 120
const MAX_OUTLINE_LINE_CHARS = 120

export interface OutlineEntry {
  readonly line: number
  readonly text: string
}

const TOP_LEVEL_PATTERNS: readonly RegExp[] = [
  // JS / TS / ESM / CJS
  /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|declare|abstract\s+class)\b/,
  /^(?:async\s+)?function\*?\s+[A-Za-z_$][\w$]*/,
  /^(?:abstract\s+)?class\s+[A-Za-z_$][\w$]*/,
  /^(?:interface|type|enum)\s+[A-Za-z_$][\w$]*/,
  /^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s+)?function\b/,
  // Python
  /^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/,
  /^class\s+[A-Za-z_]\w*\b/,
  // Go / Rust / Java
  /^func\s+(?:\([^)]+\)\s*)?[A-Za-z_]\w*/,
  /^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\s+[A-Za-z_]\w*/,
  /^(?:(?:public|protected|private|abstract|final|sealed|static)\s+)*(?:class|interface|enum|record)\s+[A-Za-z_]\w*/,
  // Markdown headings (level 1-3)
  /^#{1,3}\s+\S/,
]

export function extractFileOutline(lines: readonly string[]): OutlineEntry[] {
  const entries: OutlineEntry[] = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!
    if (raw.length === 0 || raw[0] === ' ' || raw[0] === '\t') continue
    if (!TOP_LEVEL_PATTERNS.some((pattern) => pattern.test(raw))) continue
    const trimmed = raw.trimEnd()
    const text =
      trimmed.length > MAX_OUTLINE_LINE_CHARS
        ? `${trimmed.slice(0, MAX_OUTLINE_LINE_CHARS)}…`
        : trimmed
    entries.push({ line: i + 1, text })
    if (entries.length >= MAX_OUTLINE_ITEMS) break
  }
  return entries
}

export function formatFileOutline(
  relativePath: string,
  totalLines: number,
  totalBytes: number,
  format: string,
  entries: readonly OutlineEntry[],
  lossy: boolean,
): string {
  const width = String(totalLines).length
  const body = entries.map((entry) => `L${String(entry.line).padStart(width)}: ${entry.text}`)
  const notes: string[] = []
  if (lossy) notes.push('[The file is not valid UTF-8. Invalid bytes are shown as U+FFFD.]')
  const truncatedNote =
    entries.length >= MAX_OUTLINE_ITEMS ? ` (first ${MAX_OUTLINE_ITEMS} declarations)` : ''
  notes.push(
    `[Large file (${totalLines} lines, ${totalBytes} bytes). Showing structural outline${truncatedNote}. Call read_file with offset and limit to read specific line ranges.]`,
  )
  const header = `File: ${relativePath} | outline (${entries.length} declarations, ${totalLines} lines) | ${format}`
  return [header, ...body, ...notes].join('\n')
}
