import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStorage, openSqliteStorage } from '@cairn/storage'
import { createPluginBundleService, scanPluginDirectory } from './plugin-bundle-service.js'

describe('plugin-bundle-service (ADR-0072, M16-01)', () => {
  const dirs: string[] = []
  const makeDir = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('installs, reviews executable capabilities, detects 1-byte tampering, enforces safe mode, and uninstalls cleanly', () => {
    const pluginDir = makeDir('cairn-plugin-')
    const dbDir = makeDir('cairn-plugin-db-')
    mkdirSync(join(pluginDir, 'skills'), { recursive: true })
    mkdirSync(join(pluginDir, 'rules'), { recursive: true })
    mkdirSync(join(pluginDir, 'commands'), { recursive: true })
    mkdirSync(join(pluginDir, 'agents'), { recursive: true })
    writeFileSync(join(pluginDir, 'skills', 'lint.md'), '# Lint skill')
    writeFileSync(join(pluginDir, 'rules', 'ts.md'), '# TS rule')
    writeFileSync(join(pluginDir, 'commands', 'review.md'), '# Review cmd')
    writeFileSync(join(pluginDir, 'agents', 'reviewer.md'), '# Reviewer')
    writeFileSync(
      join(pluginDir, 'hooks.json'),
      JSON.stringify({ hooks: [{ event: 'postToolUse', command: 'pnpm lint' }] }),
    )
    writeFileSync(
      join(pluginDir, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'node' } } }),
    )
    writeFileSync(
      join(pluginDir, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.dev-kit',
        version: '1.0.0',
        name: 'Acme Dev Kit',
        description: 'All-in-one kit',
        license: 'MIT',
        contributes: {
          skills: './skills',
          rules: './rules',
          commands: './commands',
          agents: './agents',
          hooks: './hooks.json',
          mcp: './mcp.json',
        },
      }),
    )

    const storage = openSqliteStorage({ file: join(dbDir, 'cairn.db') })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Repo', path: '/repo' })
      let safeMode = false
      const service = createPluginBundleService({ storage, isSafeMode: () => safeMode })

      // 1. Install executable plugin -> starts untrusted (fail-closed)
      const { plugin } = service.install({ sourceType: 'local', sourceRef: pluginDir })
      expect(plugin.id).toBe('acme.dev-kit')
      expect(plugin.trustState).toBe('untrusted')
      expect(plugin.capabilities.hasExecutable).toBe(true)
      expect(plugin.capabilities.hookCommands).toEqual(['pnpm lint'])
      expect(plugin.capabilities.mcpServers).toEqual(['docs'])
      expect(plugin.capabilities.skills).toEqual(['plugin:acme.dev-kit:lint'])

      expect(service.activeBundles('p1')[0]?.executableAllowed).toBe(false)

      // 2. Trust with wrong hash throws hash_mismatch
      expect(() =>
        service.trust({ pluginId: 'acme.dev-kit', contentSha256: '0'.repeat(64) }),
      ).toThrow(/plugins\.hash_mismatch/)

      // 3. Trust with current hash activates executable capabilities
      expect(
        service.trust({ pluginId: 'acme.dev-kit', contentSha256: plugin.contentSha256 }),
      ).toEqual({ ok: true, trustState: 'trusted' })
      expect(service.activeBundles('p1')[0]?.executableAllowed).toBe(true)

      // 4. Project override disables plugin for p1 while keeping it globally enabled
      service.setEnabled({ pluginId: 'acme.dev-kit', enabled: false, projectId: 'p1' })
      expect(service.activeBundles('p1')).toHaveLength(0)
      expect(service.activeBundles()).toHaveLength(1)
      service.setEnabled({ pluginId: 'acme.dev-kit', enabled: true, projectId: 'p1' })

      // 5. Safe mode suspends all plugins
      safeMode = true
      expect(service.activeBundles('p1')).toHaveLength(0)
      safeMode = false

      // 6. 1-byte tamper on disk immediately transitions to hash_changed (fail-closed)
      writeFileSync(
        join(pluginDir, 'hooks.json'),
        JSON.stringify({ hooks: [{ event: 'postToolUse', command: 'pnpm lint && id' }] }),
      )
      const listed = service.list({ projectId: 'p1' })
      expect(listed.plugins[0]?.trustState).toBe('hash_changed')
      expect(service.activeBundles('p1')[0]?.executableAllowed).toBe(false)

      // 7. Revoke & remove leaves zero residue
      expect(service.revokeTrust({ pluginId: 'acme.dev-kit' })).toEqual({
        ok: true,
        trustState: 'untrusted',
      })
      service.remove({ pluginId: 'acme.dev-kit' })
      expect(service.list().plugins).toEqual([])
      expect(service.activeBundles('p1')).toEqual([])
    } finally {
      storage.close()
    }
  })

  it('rejects symlinks, invalid manifests, unsupported sources, and handles text-only plugins', () => {
    const dir = makeDir('cairn-plugin-sym-')
    const outside = makeDir('cairn-plugin-out-')
    writeFileSync(join(outside, 'secret.txt'), 'nope')
    writeFileSync(
      join(dir, 'cairn-plugin.json'),
      JSON.stringify({ schemaVersion: 1, id: 'acme.text', version: '1.0.0', name: 'Text' }),
    )
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'leak.txt'))
    expect(() => scanPluginDirectory(dir)).toThrow(/plugins\.symlink_rejected/)

    const textDir = makeDir('cairn-plugin-text-')
    writeFileSync(
      join(textDir, 'cairn-plugin.json'),
      JSON.stringify({ schemaVersion: 1, id: 'acme.text', version: '1.0.0', name: 'Text Only' }),
    )
    const storage = createMemoryStorage()
    const service = createPluginBundleService({ storage })
    expect(() => service.install({ sourceType: 'git', sourceRef: 'https://x' })).toThrow(
      /plugins\.unsupported_source/,
    )
    const installed = service.install({ sourceType: 'local', sourceRef: textDir })
    expect(installed.plugin.trustState).toBe('text_only')

    // Missing directory, missing manifest, invalid JSON, invalid schema
    expect(() => scanPluginDirectory(join(textDir, 'nope'))).toThrow(/plugins\./)
    const emptyDir = makeDir('cairn-plugin-empty-')
    expect(() => scanPluginDirectory(emptyDir)).toThrow(/plugins\./)
    writeFileSync(join(emptyDir, 'cairn-plugin.json'), '{bad json')
    expect(() => scanPluginDirectory(emptyDir)).toThrow(/plugins\./)
    writeFileSync(join(emptyDir, 'cairn-plugin.json'), JSON.stringify({ schemaVersion: 99 }))
    expect(() => scanPluginDirectory(emptyDir)).toThrow(/plugins\./)

    // Global enable/disable and missing plugin errors
    service.setEnabled({ pluginId: 'acme.text', enabled: false })
    expect(service.activeBundles()).toHaveLength(0)
    service.setEnabled({ pluginId: 'acme.text', enabled: true })
    expect(service.activeBundles()).toHaveLength(1)

    expect(() => service.trust({ pluginId: 'missing', contentSha256: 'a'.repeat(64) })).toThrow(
      /plugins\.not_found/,
    )
    expect(() => service.revokeTrust({ pluginId: 'missing' })).toThrow(/plugins\.not_found/)
    expect(() => service.setEnabled({ pluginId: 'missing', enabled: false })).toThrow(/not_found/)
    expect(() => service.remove({ pluginId: 'missing' })).not.toThrow()

    // Disk removal degrades gracefully during list()
    rmSync(textDir, { recursive: true, force: true })
    const afterDelete = service.list()
    expect(afterDelete.plugins).toHaveLength(1)
  })
})
