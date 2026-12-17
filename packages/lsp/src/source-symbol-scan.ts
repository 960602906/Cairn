/**
 * Resolve symbol positions by scanning source text (when the index is incomplete).
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { columnOfIdentifier, looksLikeImportOrReexportLine } from './import-lines.js'

function normalizeName(name: string): string {
  return name.trim()
}

export function resolveRelativeModulePath(importerPath: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined
  const withoutQuery = specifier.replace(/[?#].*$/, '')
  const base = path.resolve(path.dirname(importerPath), withoutQuery)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.go`,
    `${base}.rs`,
    `${base}.py`,
    `${base}.h`,
    `${base}.c`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.js'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export async function resolvePositionFromSourceText(
  filePath: string,
  symbolName: string,
): Promise<{ readonly line: number; readonly character: number } | undefined> {
  const wanted = normalizeName(symbolName)
  let content: string
  try {
    content = await readFile(filePath, 'utf8')
  } catch {
    return undefined
  }
  const lines = content.split(/\r?\n/)
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index] ?? ''
    if (new RegExp(`\\bdef\\s+${escaped}\\b`).test(lineText)) {
      const col = columnOfIdentifier(lineText, wanted)
      if (col) return { line: index + 1, character: col }
    }
    if (new RegExp(`\\basync\\s+def\\s+${escaped}\\b`).test(lineText)) {
      const col = columnOfIdentifier(lineText, wanted)
      if (col) return { line: index + 1, character: col }
    }
    if (new RegExp(`\\bfunc\\s+${escaped}\\b`).test(lineText)) {
      const col = columnOfIdentifier(lineText, wanted)
      if (col) return { line: index + 1, character: col }
    }
    if (new RegExp(`\\bexport\\s+async\\s+function\\s+${escaped}\\b`).test(lineText)) {
      const col = columnOfIdentifier(lineText, wanted)
      if (col) return { line: index + 1, character: col }
    }
    if (new RegExp(`\\bexport\\s+function\\s+${escaped}\\b`).test(lineText)) {
      const col = columnOfIdentifier(lineText, wanted)
      if (col) return { line: index + 1, character: col }
    }
    if (new RegExp(`\\bexport\\s+const\\s+${escaped}\\b`).test(lineText)) {
      const col = columnOfIdentifier(lineText, wanted)
      if (col) return { line: index + 1, character: col }
    }
    const callCol = columnOfIdentifier(lineText, wanted)
    if (callCol && new RegExp(`\\b${escaped}\\s*\\(`).test(lineText)) {
      return { line: index + 1, character: callCol }
    }
  }
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index] ?? ''
    if (!lineText.includes(wanted)) continue
    if (/^\s*import\b/.test(lineText) || looksLikeImportOrReexportLine(lineText)) {
      const col = columnOfIdentifier(lineText, wanted)
      if (col) return { line: index + 1, character: col }
    }
  }
  return undefined
}

export async function resolvePositionFromImportLine(
  importerPath: string,
  lineText: string,
  symbolName: string,
): Promise<
  { readonly filePath: string; readonly line: number; readonly character: number } | undefined
> {
  const spec = lineText.match(/\bfrom\s+['"]([^'"]+)['"]/)?.[1]
  if (!spec) return undefined
  const targetPath = resolveRelativeModulePath(importerPath, spec)
  if (!targetPath) return undefined
  const position = await resolvePositionFromSourceText(targetPath, symbolName)
  if (!position) return undefined
  return { filePath: targetPath, ...position }
}