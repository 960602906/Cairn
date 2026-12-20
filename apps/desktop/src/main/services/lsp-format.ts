/**
 * Format LSP query results for agent consumption (diagnostics, symbols).
 */
import type { LspDiagnostic, LspSymbol } from '@cairn/lsp'
import path from 'node:path'

export function formatRelative(workspacePath: string, filePath: string): string {
  const rel = path.relative(path.resolve(workspacePath), path.resolve(filePath))
  return rel && !rel.startsWith('..') ? rel.split(path.sep).join('/') : filePath
}

function formatDiagnosticLines(
  workspacePath: string,
  diagnostics: readonly LspDiagnostic[],
  limit: number,
): string[] {
  const slice = diagnostics.slice(0, limit)
  const lines = slice.map((d) => {
    const src = d.source ? `[${d.source}] ` : ''
    return `${d.severity.toUpperCase()} ${formatRelative(workspacePath, d.filePath)}:${d.line}:${d.character} ${src}${d.message}`
  })
  if (diagnostics.length > limit) {
    lines.push(`... (${diagnostics.length - limit} more omitted)`)
  }
  return lines
}

export interface NotifyDiagnosticsSummary {
  readonly introduced: readonly LspDiagnostic[]
  readonly resolvedCount: number
  readonly preExistingCount: number
  readonly related: readonly LspDiagnostic[]
}

/** 写后增量摘要（M13-06）：优先新引入错误，其次已消除与原有错误汇总，附带关联文件新增错误。 */
export function formatNotifyDiagnostics(
  workspacePath: string,
  filePath: string,
  summary: NotifyDiagnosticsSummary,
): string | undefined {
  const lines: string[] = []
  if (summary.introduced.length > 0) {
    lines.push(
      `[LSP new errors] ${summary.introduced.length} new error(s) after editing ${formatRelative(workspacePath, filePath)}:`,
      ...formatDiagnosticLines(workspacePath, summary.introduced, 10),
    )
  }
  if (summary.resolvedCount > 0) {
    lines.push(
      `[LSP resolved] ${summary.resolvedCount} error(s) from before this edit are no longer reported.`,
    )
  }
  if (summary.preExistingCount > 0) {
    lines.push(
      `[LSP pre-existing] ${summary.preExistingCount} existing error(s) remain unchanged by this edit.`,
    )
  }
  if (summary.related.length > 0) {
    lines.push(
      '[LSP new errors in related files]',
      ...formatDiagnosticLines(workspacePath, summary.related, 5),
    )
  }
  return lines.length === 0 ? undefined : lines.join('\n')
}

export function formatDiagnostics(
  workspacePath: string,
  filePath: string,
  diagnostics: readonly LspDiagnostic[],
  limit: number,
  options?: { readonly pending?: boolean },
): string {
  if (options?.pending) {
    return (
      `Diagnostics not ready yet for ${formatRelative(workspacePath, filePath)}; ` +
      'the language server has not published results. Retry shortly instead of assuming the file is clean.'
    )
  }
  if (diagnostics.length === 0) {
    return `No diagnostics for ${formatRelative(workspacePath, filePath)}.`
  }
  return formatDiagnosticLines(workspacePath, diagnostics, limit).join('\n')
}

export function formatSymbols(
  workspacePath: string,
  symbols: readonly LspSymbol[],
  limit: number,
  options?: { readonly pending?: boolean },
): string {
  if (options?.pending) {
    return 'Symbols not ready yet; the language server may still be indexing. Retry shortly or use search.'
  }
  if (symbols.length === 0) return 'No symbols found.'
  const slice = symbols.slice(0, limit)
  const lines = slice.map((s) => {
    const scope = s.containerName ? ` (${s.containerName})` : ''
    const loc = s.filePath ? `${formatRelative(workspacePath, s.filePath)}:` : ''
    return `${s.name}${scope} — ${loc}${s.line}:${s.character}`
  })
  if (symbols.length > limit) {
    lines.push(`... (${symbols.length - limit} more omitted)`)
  }
  return lines.join('\n')
}

export function formatEmptyLocations(pending: boolean): string {
  if (pending) {
    return (
      'No locations found yet; the language server may still be indexing. ' +
      'Retry shortly, pass symbol by name, or use symbols with a query.'
    )
  }
  return 'No locations found.'
}
