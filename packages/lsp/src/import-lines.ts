/**
 * Lightweight import/re-export line detection (shared by definition and symbol resolution).
 */

function isImportOrReexportLine(lineText: string): boolean {
  const trimmed = lineText.trimStart()
  if (/^import\b/.test(trimmed)) return true
  if (/^export\s+type\s+\{/.test(trimmed) && /\bfrom\b/.test(trimmed)) return true
  if (/^export\s+\*/.test(trimmed) && /\bfrom\b/.test(trimmed)) return true
  if (/^export\s+\{/.test(trimmed) && /\bfrom\b/.test(trimmed)) return true
  if (/^export\s+\{[^}]+\}\s*;?\s*$/.test(trimmed)) return true
  return false
}

export function looksLikeImportOrReexportLine(lineText: string): boolean {
  return isImportOrReexportLine(lineText)
}

export function columnOfIdentifier(lineText: string, identifier: string): number | undefined {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`\\b${escaped}\\b`)
  const match = re.exec(lineText)
  if (!match || match.index === undefined) return undefined
  return match.index + 1
}