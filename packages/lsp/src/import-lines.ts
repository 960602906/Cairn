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

export function wordAtPosition(lineText: string, character: number): string | undefined {
  if (character < 1) return undefined
  const col = character - 1
  const before = lineText.slice(0, col)
  const after = lineText.slice(col)
  const left = before.match(/[\w$]+$/)?.[0] ?? ''
  const right = after.match(/^[\w$]+/)?.[0] ?? ''
  const word = left + right
  return word || undefined
}

/** Named bindings from `import { a, b as c } from '...'` (local names). */
export function importBindingNames(lineText: string): string[] {
  const names: string[] = []
  const braced = lineText.match(/\{([^}]+)\}/)
  if (braced?.[1]) {
    for (const segment of braced[1].split(',')) {
      const trimmed = segment.trim()
      if (!trimmed) continue
      const local = trimmed
        .split(/\s+as\s+/i)
        .pop()
        ?.trim()
      if (local) names.push(local)
    }
  }
  const defaultImport =
    lineText.match(/^\s*import\s+(\w+)\s*,/) ?? lineText.match(/^\s*import\s+(\w+)\s+from/)
  if (defaultImport?.[1]) names.push(defaultImport[1])
  return names
}

export function resolveStubSymbolName(
  symbolName: string | undefined,
  importLineText: string,
  usageWord: string | undefined,
): string | undefined {
  const explicit = symbolName?.trim()
  if (explicit) return explicit
  if (usageWord) return usageWord
  const bindings = importBindingNames(importLineText)
  if (bindings.length === 1) return bindings[0]
  return undefined
}
