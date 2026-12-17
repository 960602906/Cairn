/**
 * Follow import/re-export stubs to the real definition when the language server allows it.
 */
import path from 'node:path'
import type { LspClient, LspLocation } from './client.js'
import { columnOfIdentifier, looksLikeImportOrReexportLine } from './import-lines.js'
import { resolvePositionFromImportLine } from './source-symbol-scan.js'

export { columnOfIdentifier, looksLikeImportOrReexportLine } from './import-lines.js'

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

function workspaceFiltered(locations: readonly LspLocation[]): LspLocation[] {
  return locations.filter((loc) => {
    const parts = loc.filePath.split(path.sep)
    if (parts.includes('node_modules')) return false
    const norm = loc.filePath.replace(/\\/g, '/')
    if (norm.includes('/go/src/') && norm.includes('/builtin/')) return false
    return true
  })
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

async function followImportStub(
  client: LspClient,
  loc: LspLocation,
  symbolName: string | undefined,
  readLineText: (filePath: string, line: number) => Promise<string | undefined>,
  timeoutMs: number,
): Promise<readonly LspLocation[]> {
  const lineText = await readLineText(loc.filePath, loc.line)
  if (!lineText || !looksLikeImportOrReexportLine(lineText)) return [loc]

  const name = symbolName?.trim()
  if (!name) return [loc]
  const col = columnOfIdentifier(lineText, name) ?? loc.character

  const inner = workspaceFiltered(await client.definition(loc.filePath, loc.line, col, timeoutMs))
  const filtered = await filterNonImportLocations(inner, readLineText)
  if (filtered.length > 0) return filtered

  const fromModule = await resolvePositionFromImportLine(loc.filePath, lineText, name)
  if (fromModule) {
    const targetDefs = workspaceFiltered(
      await client.definition(
        fromModule.filePath,
        fromModule.line,
        fromModule.character,
        timeoutMs,
      ),
    )
    const cleaned = await filterNonImportLocations(targetDefs, readLineText)
    if (cleaned.length > 0) return cleaned
    if (targetDefs.length > 0) return targetDefs
    return [
      {
        filePath: fromModule.filePath,
        line: fromModule.line,
        character: fromModule.character,
        endLine: fromModule.line,
        endCharacter: fromModule.character,
      },
    ]
  }
  return [loc]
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
  const originLine = await readLineText(filePath, line)
  if (originLine && /^import\b/.test(originLine.trimStart())) {
    const identifier =
      symbolName?.trim() ||
      (() => {
        if (character < 1) return undefined
        const col = character - 1
        const before = originLine.slice(0, col)
        const after = originLine.slice(col)
        const left = before.match(/[\w$]+$/)?.[0] ?? ''
        const right = after.match(/^[\w$]+/)?.[0] ?? ''
        return left + right ? left + right : undefined
      })()
    if (identifier) {
      const col = columnOfIdentifier(originLine, identifier) ?? character
      const fromImport = workspaceFiltered(
        await client.definition(filePath, line, col, timeoutMs),
      )
      let cleaned = await filterNonImportLocations(fromImport, readLineText)
      if (cleaned.length > 0) {
        return dedupeLocations(cleaned)
      }
      const fromModule = await resolvePositionFromImportLine(filePath, originLine, identifier)
      if (fromModule) {
        const targetDefs = workspaceFiltered(
          await client.definition(
            fromModule.filePath,
            fromModule.line,
            fromModule.character,
            timeoutMs,
          ),
        )
        cleaned = await filterNonImportLocations(targetDefs, readLineText)
        if (cleaned.length > 0) return dedupeLocations(cleaned)
        if (targetDefs.length > 0) return dedupeLocations(targetDefs)
        return [
          {
            filePath: fromModule.filePath,
            line: fromModule.line,
            character: fromModule.character,
            endLine: fromModule.line,
            endCharacter: fromModule.character,
          },
        ]
      }
    }
  }

  const direct = workspaceFiltered(await client.definition(filePath, line, character, timeoutMs))
  let declarations: LspLocation[] = []
  try {
    declarations = workspaceFiltered(await client.declaration(filePath, line, character, timeoutMs))
  } catch {
    // optional capability
  }
  let combined = dedupeLocations([...direct, ...declarations])
  if (combined.length === 0) return combined

  const advanced: LspLocation[] = []
  for (const loc of combined) {
    const lineText = await readLineText(loc.filePath, loc.line)
    if (lineText && looksLikeImportOrReexportLine(lineText)) {
      advanced.push(...(await followImportStub(client, loc, symbolName, readLineText, timeoutMs)))
    } else {
      advanced.push(loc)
    }
  }
  return workspaceFiltered(dedupeLocations(advanced))
}
