import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { languageServerProcessEnv, resolveLanguageServerSpawn } from './spawn-command.js'

describe('languageServerProcessEnv', () => {
  it('sets ELECTRON_RUN_AS_NODE when spawning via execPath under Electron', () => {
    const versions = process.versions as NodeJS.ProcessVersions & { electron?: string }
    const previous = versions.electron
    versions.electron = '34.0.0'
    try {
      expect(languageServerProcessEnv(process.execPath)).toMatchObject({
        ELECTRON_RUN_AS_NODE: '1',
      })
    } finally {
      if (previous === undefined) {
        Reflect.deleteProperty(versions, 'electron')
      } else {
        versions.electron = previous
      }
    }
  })
})

describe('resolveLanguageServerSpawn', () => {
  it.runIf(process.platform !== 'win32')(
    'runs non-executable node entrypoints via process.execPath',
    () => {
      const dir = path.join(tmpdir(), `lsp-spawn-${Date.now()}`)
      const cli = path.join(dir, 'node_modules', '.bin', 'typescript-language-server')
      mkdirSync(path.dirname(cli), { recursive: true })
      writeFileSync(cli, '#!/usr/bin/env node\n')
      chmodSync(cli, 0o644)

      const resolved = resolveLanguageServerSpawn(cli, ['--stdio'])
      expect(resolved.shell).toBe(false)
      expect(resolved.command).toBe(process.execPath)
      expect(resolved.args).toEqual([cli, '--stdio'])
    },
  )
})
