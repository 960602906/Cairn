import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveLanguageServerSpawn } from './spawn-command.js'

describe('resolveLanguageServerSpawn', () => {
  it('runs non-executable node entrypoints via process.execPath', () => {
    const dir = path.join(tmpdir(), `lsp-spawn-${Date.now()}`)
    const cli = path.join(dir, 'node_modules', '.bin', 'typescript-language-server')
    mkdirSync(path.dirname(cli), { recursive: true })
    writeFileSync(cli, '#!/usr/bin/env node\n')
    chmodSync(cli, 0o644)

    const resolved = resolveLanguageServerSpawn(cli, ['--stdio'])
    expect(resolved.shell).toBe(false)
    expect(resolved.command).toBe(process.execPath)
    expect(resolved.args).toEqual([cli, '--stdio'])
  })
})
