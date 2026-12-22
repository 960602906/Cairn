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

      // Non-executable sh script -> /bin/sh
      const shCli = path.join(dir, 'run.sh')
      writeFileSync(shCli, '#!/bin/sh\necho hi\n')
      chmodSync(shCli, 0o644)
      expect(resolveLanguageServerSpawn(shCli, ['--a'])).toEqual({
        command: '/bin/sh',
        args: [shCli, '--a'],
        shell: false,
      })

      // Executable file -> direct spawn
      const binCli = path.join(dir, 'bin-lsp')
      writeFileSync(binCli, '#!/usr/bin/env python3\n')
      chmodSync(binCli, 0o755)
      expect(resolveLanguageServerSpawn(binCli, [])).toEqual({
        command: binCli,
        args: [],
        shell: false,
      })

      // Non-executable file without recognized shebang & missing file -> direct fallback
      const pyCli = path.join(dir, 'no-exec.py')
      writeFileSync(pyCli, '#!/usr/bin/env python3\n')
      chmodSync(pyCli, 0o644)
      expect(resolveLanguageServerSpawn(pyCli, [])).toEqual({
        command: pyCli,
        args: [],
        shell: false,
      })

      const plainCli = path.join(dir, 'plain.txt')
      writeFileSync(plainCli, 'no shebang here\n')
      chmodSync(plainCli, 0o644)
      expect(resolveLanguageServerSpawn(plainCli, [])).toEqual({
        command: plainCli,
        args: [],
        shell: false,
      })

      expect(resolveLanguageServerSpawn(path.join(dir, 'missing-bin'), ['--x'])).toEqual({
        command: path.join(dir, 'missing-bin'),
        args: ['--x'],
        shell: false,
      })
    },
  )

  it('returns base env unchanged when not spawning execPath under Electron', () => {
    const base = { FOO: '1' }
    expect(languageServerProcessEnv('/usr/bin/lsp', base)).toBe(base)
  })
})
