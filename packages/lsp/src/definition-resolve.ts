/**
 * Follow import/re-export stubs to the real definition when the language server allows it.
 */
import path from 'node:path'
import type { LspClient, LspLocation } from './client.js'

function isImportOrReexportLine(lineText: string): boolean {
  const trimmed = lineText.trimStart()
  if (/^import\b/.test(trimmed)) return true
  if (/^export\s+type\s+\{/.test(trimmed) && /\bfrom\b/.test(trimmed)) return true
  if (/^export\s+\*/.test(trimmed) && /\bfrom\b/.test(trimmed)) return true
  if (/^export\s+\{/.test(trimmed) && /\bfrom\b/.test(trimmed)) return true
  if (/^export\s+\{[^}]+\}\s*;?\s*$/.test(trimmed)) return true
  return false
}

function dedupeLocations(locations: readonly LspLocation[]): LspLocation[] {
  const seen = new Set<string>()
  const out: LspLocation[] = []
  for (const loc of locations) {
    const key = `${loc.filePath}:${loc.line}:${loc.character}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(loc)
  }
  return out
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

async function filterNonImportLocations(
  locations: readonly LspLocation[],
  readLineText: (filePath: string, line: number) => Promise<string | undefined>,
): Promise<LspLocation[]> {
  const out: LspLocation[] = []
  for (const loc of locations) {
    const lineText = await readLineText(loc.filePath, loc.line)
    if (lineText && looksLikeImportOrReexportLine(lineText)) continue
    out.push(loc)
  }
  return out
}

export async function resolveDefinitionLocations(
  client: LspClient,
  filePath: string,
  line: number,
  character: number,
  symbolName: string | undefined,
  readLineText: (filePath: string, line: number) => Promise<string | undefined>,
  timeoutMs: number,
): Promise<readonly LspLocation[]> {
  const workspaceFiltered = (locations: readonly LspLocation[]): LspLocation[] =>
    locations.filter((loc) => !loc.filePath.split(path.sep).includes('node_modules'))

  let typeDefs: LspLocation[] = []
  try {
    typeDefs = workspaceFiltered(
      await client.typeDefinition(filePath, line, character, timeoutMs),
    )
  } catch {
    // Some language servers do not implement typeDefinition.
  }
  if (typeDefs.length > 0) {
    return dedupeLocations(typeDefs)
  }

  const direct = workspaceFiltered(
    await client.definition(filePath, line, character, timeoutMs),
  )
  let declarations: LspLocation[] = []
  try {
    declarations = workspaceFiltered(
      await client.declaration(filePath, line, character, timeoutMs),
    )
  } catch {
    // Optional capability.
  }
  const combined = dedupeLocations([...direct, ...declarations])
  if (combined.length === 0) return combined

  const advanced: LspLocation[] = []
  for (const loc of combined) {
    const lineText = await readLineText(loc.filePath, loc.line)
    if (!lineText || !looksLikeImportOrReexportLine(lineText)) {
      advanced.push(loc)
      continue
    }
    const originLine = await readLineText(filePath, line)
    const wordAtCursor =
      originLine && character >= 1
        ? (() => {
            const col = character - 1
            const before = originLine.slice(0, col)
            const after = originLine.slice(col)
            const left = before.match(/[\w$]+$/)?.[0] ?? ''
            const right = after.match(/^[\w$]+/)?.[0] ?? ''
            return left + right ? left + right : undefined
          })()
        : undefined
    const name = symbolName?.trim() || wordAtCursor
    if (!name) {
      advanced.push(loc)
      continue
    }
    const col = columnOfIdentifier(lineText, name) ?? loc.character
    let innerType: readonly LspLocation[] = []
    try {
      innerType = await client.typeDefinition(loc.filePath, loc.line, col, timeoutMs)
    } catch {
      innerType = []
    }
    if (innerType.length > 0) {
      advanced.push(...workspaceFiltered(innerType))
      continue
    }
    const inner = await client.definition(loc.filePath, loc.line, col, timeoutMs)
    const filtered = await filterNonImportLocations(inner, readLineText)
    if (filtered.length > 0) {
      advanced.push(...filtered)
    } else {
      advanced.push(loc)
    }
  }
  return workspaceFiltered(dedupeLocations(advanced))
}
