/**
 * Compact source snippets around LSP locations.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { LspLocation } from './client.js'

const DEFAULT_CONTEXT_LINES = 1
const DEFAULT_MAX_LINE_CHARS = 160

export function clipLine(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars - 1)}…`
}

export async function readFileLine(filePath: string, line: number): Promise<string | undefined> {
  try {
    const content = await readFile(filePath, 'utf8')
    const lines = content.split(/\r?\n/)
    return lines[line - 1]
  } catch {
    return undefined
  }
}

export function formatLocationSnippet(
  loc: LspLocation,
  lines: readonly string[],
  options?: { readonly contextLines?: number; readonly maxLineChars?: number },
): string {
  const context = options?.contextLines ?? DEFAULT_CONTEXT_LINES
  const maxLineChars = options?.maxLineChars ?? DEFAULT_MAX_LINE_CHARS
  const start = Math.max(1, loc.line - context)
  const end = Math.min(lines.length, loc.line + context)
  const parts: string[] = []
  for (let ln = start; ln <= end; ln += 1) {
    const text = clipLine(lines[ln - 1] ?? '', maxLineChars)
    const marker = ln === loc.line ? '>' : ' '
    parts.push(`${marker} ${String(ln).padStart(4, ' ')} | ${text}`)
  }
  return parts.join('\n')
}

export async function formatLocationBlock(
  workspacePath: string,
  loc: LspLocation,
  formatRelative: (workspacePath: string, filePath: string) => string,
  options?: { readonly contextLines?: number; readonly maxLineChars?: number },
): Promise<string> {
  try {
    const content = await readFile(loc.filePath, 'utf8')
    const lines = content.split(/\r?\n/)
    const rel = formatRelative(workspacePath, loc.filePath)
    const header = `${rel}:${loc.line}:${loc.character}`
    const snippet = formatLocationSnippet(loc, lines, options)
    return `${header}\n${snippet}`
  } catch {
    const rel = formatRelative(workspacePath, loc.filePath)
    return `${rel}:${loc.line}:${loc.character}`
  }
}

export async function formatLocationsWithSnippets(
  workspacePath: string,
  locations: readonly LspLocation[],
  formatRelative: (workspacePath: string, filePath: string) => string,
  limit: number,
  options?: { readonly contextLines?: number; readonly maxLineChars?: number },
): Promise<string> {
  if (locations.length === 0) return ''
  const slice = locations.slice(0, limit)
  const blocks: string[] = []
  const fileCache = new Map<string, string[]>()
  for (const loc of slice) {
    const resolved = path.resolve(loc.filePath)
    let lines = fileCache.get(resolved)
    if (!lines) {
      try {
        const content = await readFile(resolved, 'utf8')
        lines = content.split(/\r?\n/)
        fileCache.set(resolved, lines)
      } catch {
        lines = []
        fileCache.set(resolved, lines)
      }
    }
    const rel = formatRelative(workspacePath, loc.filePath)
    const header = `${rel}:${loc.line}:${loc.character}`
    if (lines.length === 0) {
      blocks.push(header)
    } else {
      blocks.push(`${header}\n${formatLocationSnippet(loc, lines, options)}`)
    }
  }
  if (locations.length > limit) {
    blocks.push(`... (${locations.length - limit} more omitted)`)
  }
  return blocks.join('\n\n')
}
