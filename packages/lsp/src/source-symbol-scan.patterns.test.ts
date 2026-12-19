import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveLocalDefinitionPosition } from './source-symbol-scan.js'

describe('resolveLocalDefinitionPosition patterns', () => {
  const cases: { readonly line: string; readonly name: string }[] = [
    { line: 'def alpha():\n  pass\n', name: 'alpha' },
    { line: 'async def beta():\n  pass\n', name: 'beta' },
    { line: 'func Gamma() {}\n', name: 'Gamma' },
    { line: 'export async function Delta() {}\n', name: 'Delta' },
    { line: 'export function Epsilon() {}\n', name: 'Epsilon' },
    { line: 'export const Zeta = () => {}\n', name: 'Zeta' },
    { line: 'const ran = Eta()\n', name: 'Eta' },
  ]

  for (const { line, name } of cases) {
    it(`finds ${name}`, async () => {
      const root = mkdtempSync(path.join(tmpdir(), `scan-${name}-`))
      const file = path.join(root, 'f.ts')
      writeFileSync(file, line)
      const pos = await resolveLocalDefinitionPosition(file, name)
      expect(pos?.line).toBe(1)
      expect(pos?.character).toBeGreaterThan(0)
    })
  }
})
