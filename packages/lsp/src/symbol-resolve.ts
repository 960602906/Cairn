/**
 * Resolve a symbol name to a 1-based line/column using document or workspace symbols.
 */
import path from 'node:path'
import type { LspClient } from './client.js'
import type { LspSymbol } from './client.js'
import { looksLikeImportOrReexportLine } from './definition-resolve.js'
import { retryUntilNonEmpty } from './readiness.js'
import { readFileLine } from './snippets.js'

function normalizeName(name: string): string {
  return name.trim()
}

function isNodeModulesPath(filePath: string): boolean {
  return filePath.split(path.sep).includes('node_modules')
}

function scoreSymbol(symbol: LspSymbol, wanted: string, filePath: string): number {
  const name = normalizeName(wanted)
  if (symbol.name !== name) {
    if (symbol.name.toLowerCase() !== name.toLowerCase()) return -1
    return 1
  }
  if (symbol.filePath && isNodeModulesPath(symbol.filePath)) return -1
  const resolvedFile = path.resolve(filePath)
  const symFile = symbol.filePath ? path.resolve(symbol.filePath) : resolvedFile
  let score = 10
  if (symFile === resolvedFile) score += 20
  if (symbol.containerName) score += 2
  return score
}

async function pickUsableSymbol(
  symbols: readonly LspSymbol[],
  wanted: string,
  filePath: string,
): Promise<LspSymbol | undefined> {
  const ranked = symbols
    .map((symbol) => ({ symbol, score: scoreSymbol(symbol, wanted, filePath) }))
    .filter((entry) => entry.score >= 0)
    .sort(
      (left, right) =>
        right.score - left.score || right.symbol.line - left.symbol.line,
    )

  for (const { symbol } of ranked) {
    const symFile = symbol.filePath ? path.resolve(symbol.filePath) : path.resolve(filePath)
    const lineText = await readFileLine(symFile, symbol.line)
    if (lineText && looksLikeImportOrReexportLine(lineText)) continue
    return symbol
  }
  return undefined
}

export async function resolvePositionBySymbolName(
  client: LspClient,
  filePath: string,
  symbolName: string,
  timeoutMs: number,
): Promise<{ readonly line: number; readonly character: number } | undefined> {
  const wanted = normalizeName(symbolName)
  if (!wanted) return undefined

  const docSymbols = await client.documentSymbols(filePath, timeoutMs)
  const inDoc = await pickUsableSymbol(docSymbols, wanted, filePath)
  if (inDoc) {
    return { line: inDoc.line, character: inDoc.character }
  }

  const { values: workspaceSymbols } = await retryUntilNonEmpty(
    async () => {
      const syms = await client.workspaceSymbols(wanted, timeoutMs)
      return syms.filter((s) => scoreSymbol(s, wanted, filePath) >= 0)
    },
    { timeoutMs: Math.min(1_200, timeoutMs), intervalMs: 100 },
  )
  const inWorkspace = await pickUsableSymbol(workspaceSymbols, wanted, filePath)
  if (inWorkspace) {
    return { line: inWorkspace.line, character: inWorkspace.character }
  }

  return undefined
}