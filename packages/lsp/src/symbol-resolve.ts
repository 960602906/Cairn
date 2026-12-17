/**
 * Resolve a symbol name to a 1-based line/column using document or workspace symbols.
 */
import path from 'node:path'
import type { LspClient } from './client.js'
import type { LspSymbol } from './client.js'
import { looksLikeImportOrReexportLine } from './import-lines.js'
import {
  resolveLocalDefinitionPosition,
  resolvePositionFromImportLine,
  resolvePositionFromSourceText,
} from './source-symbol-scan.js'
import { retryUntilNonEmpty } from './readiness.js'
import { readFileLine } from './snippets.js'
import { symbolKindBonus } from './symbol-kinds.js'

function normalizeName(name: string): string {
  return name.trim()
}

function isNodeModulesPath(filePath: string): boolean {
  return filePath.split(path.sep).includes('node_modules')
}

function isStdlibPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/')
  return (
    norm.includes('/go/src/') ||
    norm.includes('/lib/rustlib/') ||
    norm.endsWith('/builtin/builtin.go')
  )
}

async function lineContextBonus(
  symbol: LspSymbol,
  wanted: string,
  contextFile: string,
): Promise<number> {
  const symFile = symbol.filePath ? path.resolve(symbol.filePath) : path.resolve(contextFile)
  const lineText = (await readFileLine(symFile, symbol.line)) ?? ''
  if (!lineText) return 0
  if (looksLikeImportOrReexportLine(lineText)) return -90
  const name = normalizeName(wanted)
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let bonus = 0
  if (new RegExp(`\\bdef\\s+${escaped}\\b`).test(lineText)) bonus += 55
  else if (new RegExp(`\\bfunc\\s+${escaped}\\b`).test(lineText)) bonus += 55
  else if (new RegExp(`\\bfn\\s+${escaped}\\b`).test(lineText)) bonus += 55
  else if (new RegExp(`\\bexport\\s+(?:async\\s+)?function\\s+${escaped}\\b`).test(lineText))
    bonus += 50
  else if (new RegExp(`\\bexport\\s+const\\s+${escaped}\\b`).test(lineText)) bonus += 45
  else if (new RegExp(`\\b(struct|enum|type)\\s+${escaped}\\b`).test(lineText)) bonus += 35
  else if (new RegExp(`\\bclass\\s+${escaped}\\b`).test(lineText)) bonus += 10
  if (lineText.includes('alias') || lineText.includes('Protocol')) bonus -= 15
  return bonus
}

async function rankSymbol(
  symbol: LspSymbol,
  wanted: string,
  contextFile: string,
  hasForeignDefinition: boolean,
): Promise<number> {
  const name = normalizeName(wanted)
  if (symbol.name !== name && symbol.name.toLowerCase() !== name.toLowerCase()) return -1
  if (symbol.filePath && isNodeModulesPath(symbol.filePath)) return -1

  let score = symbol.name === name ? 40 : 20
  if (symbol.filePath && isStdlibPath(symbol.filePath)) score -= 80

  const resolvedFile = path.resolve(contextFile)
  const symFile = symbol.filePath ? path.resolve(symbol.filePath) : resolvedFile
  if (symFile === resolvedFile) {
    score += hasForeignDefinition ? -25 : 8
  } else {
    score += hasForeignDefinition ? 35 : 18
  }

  score += symbolKindBonus(symbol.kind)
  if (symbol.containerName) {
    if (symbol.containerName.includes('private')) score -= 35
    const depth = symbol.containerName.split('::').length
    if (depth >= 3) score -= 25
    else if (depth === 2) score -= 8
  }
  score += await lineContextBonus(symbol, wanted, contextFile)
  return score
}

function hasForeignDefinitionSymbol(
  symbols: readonly LspSymbol[],
  wanted: string,
  contextFile: string,
): boolean {
  const name = normalizeName(wanted)
  const resolvedFile = path.resolve(contextFile)
  return symbols.some((symbol) => {
    if (symbol.name !== name && symbol.name.toLowerCase() !== name.toLowerCase()) return false
    const symFile = symbol.filePath ? path.resolve(symbol.filePath) : resolvedFile
    return symFile !== resolvedFile
  })
}

async function pickBestSymbol(
  symbols: readonly LspSymbol[],
  wanted: string,
  filePath: string,
): Promise<LspSymbol | undefined> {
  const foreign = hasForeignDefinitionSymbol(symbols, wanted, filePath)
  const ranked: { symbol: LspSymbol; score: number }[] = []
  for (const symbol of symbols) {
    const score = await rankSymbol(symbol, wanted, filePath, foreign)
    if (score >= 0) ranked.push({ symbol, score })
  }
  ranked.sort((left, right) => right.score - left.score || right.symbol.line - left.symbol.line)
  return ranked[0]?.symbol
}

export type ResolvedSymbolPosition = {
  readonly filePath: string
  readonly line: number
  readonly character: number
}

export async function resolvePositionBySymbolName(
  client: LspClient,
  filePath: string,
  symbolName: string,
  timeoutMs: number,
  options?: { readonly indexWaitMs?: number },
): Promise<ResolvedSymbolPosition | undefined> {
  const wanted = normalizeName(symbolName)
  if (!wanted) return undefined

  const indexWaitMs = options?.indexWaitMs ?? Math.min(4_000, timeoutMs)

  const localDef = await resolveLocalDefinitionPosition(filePath, wanted)
  if (localDef) {
    return { filePath: path.resolve(filePath), ...localDef }
  }

  const docSymbols = await client.documentSymbols(filePath, timeoutMs)
  const workspacePool: LspSymbol[] = [...docSymbols]

  const { values: workspaceSymbols } = await retryUntilNonEmpty(
    async () => {
      const syms = await client.workspaceSymbols(wanted, timeoutMs)
      return syms.filter((s) => s.name === wanted || s.name.toLowerCase() === wanted.toLowerCase())
    },
    { timeoutMs: indexWaitMs, intervalMs: 200 },
  )
  workspacePool.push(...workspaceSymbols)

  const followImportAt = async (
    importerPath: string,
    line: number,
  ): Promise<
    { readonly filePath: string; readonly line: number; readonly character: number } | undefined
  > => {
    const importer = path.resolve(importerPath)
    const lineText = (await readFileLine(importer, line)) ?? ''
    if (!lineText || !looksLikeImportOrReexportLine(lineText)) return undefined
    return resolvePositionFromImportLine(importer, lineText, wanted)
  }

  const best = await pickBestSymbol(workspacePool, wanted, filePath)
  if (best) {
    const symFile = best.filePath ? path.resolve(best.filePath) : path.resolve(filePath)
    const fromImport = await followImportAt(symFile, best.line)
    if (fromImport) return fromImport
    return { filePath: symFile, line: best.line, character: best.character }
  }

  const stub = await resolvePositionFromSourceText(filePath, wanted)
  if (stub) {
    const fromImport = await followImportAt(filePath, stub.line)
    if (fromImport) return fromImport
    return { filePath: path.resolve(filePath), ...stub }
  }

  return undefined
}
