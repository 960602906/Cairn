/**
 * Resolve hover text, following import stubs to the implementing symbol when needed.
 */
import type { LspClient } from './client.js'
import { resolveDefinitionLocations } from './definition-resolve.js'
import { wordAtPosition } from './import-lines.js'

const IMPORT_ONLY_HOVER = /^(?:```(?:typescript|ts|javascript|js)?\s*\n)?\s*import\s+[\w$]+/im

export function looksLikeImportOnlyHover(text: string): boolean {
  const body = text
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/\n?```$/i, '')
    .trim()
  if (IMPORT_ONLY_HOVER.test(body)) return true
  if (/^import\s+[\w$]+/i.test(body) && body.length < 80) return true
  return false
}

export async function resolveHoverText(
  client: LspClient,
  filePath: string,
  line: number,
  character: number,
  symbolName: string | undefined,
  readLineText: (filePath: string, line: number) => Promise<string | undefined>,
  timeoutMs: number,
  ensureSynced?: (targetPath: string) => Promise<void>,
): Promise<string | undefined> {
  const text = await client.hover(filePath, line, character, timeoutMs)
  if (!text || !looksLikeImportOnlyHover(text)) return text

  const originLine = await readLineText(filePath, line)
  const usageWord = originLine ? wordAtPosition(originLine, character) : undefined
  const effectiveSymbol = symbolName?.trim() || usageWord

  const defs = await resolveDefinitionLocations(
    client,
    filePath,
    line,
    character,
    effectiveSymbol,
    readLineText,
    timeoutMs,
  )
  const target = defs[0]
  if (!target) return text

  if (target.filePath === filePath && target.line === line && target.character === character) {
    return text
  }

  if (ensureSynced) await ensureSynced(target.filePath)
  const inner = await client.hover(target.filePath, target.line, target.character, timeoutMs)
  return inner && !looksLikeImportOnlyHover(inner) ? inner : (inner ?? text)
}
