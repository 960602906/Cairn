import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PLUGIN_CATALOG_URL } from '@cairn/protocol'
import { createMemoryStorage, openSqliteStorage } from '@cairn/storage'
import { pluginCacheDirName } from './plugin-git-install.js'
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

  it('installs, reviews executable capabilities, detects 1-byte tampering, enforces safe mode, and uninstalls cleanly', async () => {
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
      const { plugin } = await service.install({ sourceType: 'local', sourceRef: pluginDir })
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

  it('supports object-form hooks, servers fallback manifests, and trust edge cases', async () => {
    const pluginDir = makeDir('cairn-plugin-alt-')
    mkdirSync(join(pluginDir, 'nested'), { recursive: true })
    writeFileSync(
      join(pluginDir, 'hooks.json'),
      JSON.stringify({
        hooks: {
          postToolUse: [{ command: 'pnpm test' }, { command: 123 }, { command: 'echo ok' }],
          ignored: 'not-an-array',
        },
      }),
    )
    writeFileSync(
      join(pluginDir, 'mcp.json'),
      JSON.stringify({
        servers: { zeta: {}, alpha: {} },
        broken: true,
      }),
    )
    writeFileSync(
      join(pluginDir, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.alt',
        version: '1.0.0',
        name: 'Alt',
        contributes: {
          hooks: './hooks.json',
          mcp: './mcp.json',
        },
      }),
    )
    const scanned = scanPluginDirectory(pluginDir)
    expect(scanned.capabilities.hookCommands).toEqual(['pnpm test', 'echo ok'])
    expect(scanned.capabilities.mcpServers).toEqual(['alpha', 'zeta'])
    expect(scanned.capabilities.hasExecutable).toBe(true)

    const storage = createMemoryStorage()
    const service = createPluginBundleService({ storage })
    const { plugin } = await service.install({ sourceType: 'local', sourceRef: pluginDir })
    expect(plugin.trustState).toBe('untrusted')
    service.trust({ pluginId: plugin.id, contentSha256: plugin.contentSha256 })
    service.trust({ pluginId: plugin.id, contentSha256: plugin.contentSha256 })
    expect(service.list().plugins[0]?.trustState).toBe('trusted')
    expect(service.activeBundles()[0]?.executableAllowed).toBe(true)
    expect(service.revokeTrust({ pluginId: plugin.id })).toEqual({
      ok: true,
      trustState: 'untrusted',
    })

    const textDir = makeDir('cairn-plugin-text-alt-')
    writeFileSync(
      join(textDir, 'cairn-plugin.json'),
      JSON.stringify({ schemaVersion: 1, id: 'acme.text-alt', version: '1.0.0', name: 'Text' }),
    )
    const textService = createPluginBundleService({ storage })
    const { plugin: text } = await textService.install({ sourceType: 'local', sourceRef: textDir })
    expect(textService.trust({ pluginId: text.id, contentSha256: text.contentSha256 })).toEqual({
      ok: true,
      trustState: 'text_only',
    })
    expect(textService.revokeTrust({ pluginId: text.id })).toEqual({
      ok: true,
      trustState: 'text_only',
    })
  })

  it('rejects symlinks, invalid manifests, unsupported sources, and handles text-only plugins', async () => {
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
    await expect(service.install({ sourceType: 'git', sourceRef: 'https://x' })).rejects.toThrow(
      /plugins\.unsupported_source/,
    )
    const installed = await service.install({ sourceType: 'local', sourceRef: textDir })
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

    // Disk removal degrades gracefully during list() & activeBundles()
    rmSync(textDir, { recursive: true, force: true })
    const afterDelete = service.list()
    expect(afterDelete.plugins).toHaveLength(1)
    expect(service.activeBundles()).toEqual([])
  })

  it('covers object-map hooks, servers mcp, unparseable json, .git/node_modules skip, limits, and sqlite repo errors', async () => {
    const dir = makeDir('cairn-plugin-map-')
    mkdirSync(join(dir, '.git'), { recursive: true })
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main')
    writeFileSync(join(dir, 'node_modules', 'a.js'), 'export {}')
    writeFileSync(
      join(dir, 'hooks.json'),
      JSON.stringify({
        hooks: { postToolUse: [{ command: 'echo hi' }], ignored: 'not-array' },
      }),
    )
    writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ servers: { s1: { command: 'node' } } }))
    writeFileSync(
      join(dir, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.map',
        version: '1.0.0',
        name: 'Map Kit',
        contributes: {
          skills: './missing-dir',
          hooks: './hooks.json',
          mcp: './mcp.json',
        },
      }),
    )
    const scanned = scanPluginDirectory(dir)
    expect(scanned.capabilities.hookCommands).toEqual(['echo hi'])
    expect(scanned.capabilities.mcpServers).toEqual(['s1'])
    expect(scanned.capabilities.skills).toEqual([])

    // Unparseable hooks.json & mcp.json fall back to sentinel strings
    writeFileSync(join(dir, 'hooks.json'), '{bad')
    writeFileSync(join(dir, 'mcp.json'), '{bad')
    const broken = scanPluginDirectory(dir)
    expect(broken.capabilities.hookCommands).toEqual(['(unparseable hooks.json)'])
    expect(broken.capabilities.mcpServers).toEqual(['(unparseable mcp.json)'])

    // File count limit (> 200 files)
    const manyDir = makeDir('cairn-plugin-many-')
    writeFileSync(
      join(manyDir, 'cairn-plugin.json'),
      JSON.stringify({ schemaVersion: 1, id: 'acme.many', version: '1.0.0', name: 'Many' }),
    )
    for (let i = 0; i < 201; i += 1) writeFileSync(join(manyDir, `f${i}.txt`), 'x')
    expect(() => scanPluginDirectory(manyDir)).toThrow(/plugins\.limit_exceeded/)

    // SQLite repository error & update branches
    const dbDir = makeDir('cairn-plugin-repo-err-')
    const storage = openSqliteStorage({ file: join(dbDir, 'cairn.db') })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Repo', path: '/repo' })
      const svc = createPluginBundleService({ storage })
      // Re-install same plugin updates existing row
      await svc.install({ sourceType: 'local', sourceRef: dir })
      await svc.install({ sourceType: 'local', sourceRef: dir })
      // setEnabledGlobal on existing & missing
      storage.pluginBundles.setEnabledGlobal('acme.map', false)
      storage.pluginBundles.setEnabledGlobal('acme.map', true)
      expect(() => storage.pluginBundles.setEnabledGlobal('missing', false)).toThrow(/not_found/)
      // setProjectOverride missing project / missing plugin
      expect(() => storage.pluginBundles.setProjectOverride('no-proj', 'acme.map', false)).toThrow(
        /not_found/,
      )
      expect(() => storage.pluginBundles.setProjectOverride('p1', 'no-plugin', false)).toThrow(
        /not_found/,
      )
      // setTrust missing plugin
      expect(() => storage.pluginBundles.setTrust('no-plugin', 'trusted', 'a'.repeat(64))).toThrow(
        /not_found/,
      )
    } finally {
      storage.close()
    }

    // Memory storage pluginBundles error & override branches
    const mem = createMemoryStorage()
    mem.projects.create({ projectId: 'p1', name: 'Repo', path: '/repo' })
    const memSvc = createPluginBundleService({ storage: mem })
    await memSvc.install({ sourceType: 'local', sourceRef: dir })
    await memSvc.install({ sourceType: 'local', sourceRef: dir })
    mem.pluginBundles.setProjectOverride('p1', 'acme.map', false)
    expect(mem.pluginBundles.getProjectOverrides('p1').get('acme.map')).toBe(false)
    expect(() => mem.pluginBundles.setEnabledGlobal('missing', false)).toThrow(/not_found/)
    expect(() => mem.pluginBundles.setProjectOverride('no-proj', 'acme.map', false)).toThrow(
      /not_found/,
    )
    expect(() => mem.pluginBundles.setProjectOverride('p1', 'no-plugin', false)).toThrow(
      /not_found/,
    )
    expect(() => mem.pluginBundles.setTrust('no-plugin', 'trusted', 'a'.repeat(64))).toThrow(
      /not_found/,
    )
  })

  it('resolves the official default catalog URL and can fetch catalog JSON', async () => {
    let configured: string | undefined
    const service = createPluginBundleService({
      storage: createMemoryStorage(),
      getCatalogUrl: () => configured,
      setCatalogUrl: (url) => {
        configured = url
      },
      fetchImpl: vi.fn(async () => ({
        ok: true,
        json: async () => ({
          schemaVersion: 1,
          updatedAt: '2026-12-22T13:27:31Z',
          plugins: [],
        }),
      })) as unknown as typeof fetch,
    })
    expect(service.getCatalogUrl().catalogUrl).toBe(DEFAULT_PLUGIN_CATALOG_URL)
    expect(service.getCatalogUrl().catalogSourceUrls).toEqual([DEFAULT_PLUGIN_CATALOG_URL])
    expect(service.getCatalogUrl().configuredCatalogUrl).toBeUndefined()
    configured = 'https://example.com/custom.json'
    expect(service.getCatalogUrl().catalogUrl).toBe('https://example.com/custom.json')
    const { catalog } = await service.fetchCatalog({})
    expect(catalog.schemaVersion).toBe(1)
    service.setCatalogUrl({ catalogUrl: null })
    expect(service.getCatalogUrl().catalogUrl).toBe(DEFAULT_PLUGIN_CATALOG_URL)
    service.setCatalogUrl({ catalogUrl: '   ' })
    expect(service.getCatalogUrl().configuredCatalogUrl).toBeUndefined()
    const merged = await service.fetchCatalog({
      catalogUrl: 'https://example.com/only.json',
    })
    expect(merged.catalog.plugins).toEqual([])
    configured = 'https://example.com/extra.json'
    const fetchImpl = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({
        schemaVersion: 1,
        plugins: [
          {
            id: url.includes('extra') ? 'custom.extra' : 'cairn-starter',
            name: url.includes('extra') ? 'Extra' : 'Starter',
            description: '',
            version: '1.0.0',
            repoUrl: 'https://github.com/x/r.git',
            ref: 'main',
          },
        ],
      }),
    })) as unknown as typeof fetch
    const merging = createPluginBundleService({
      storage: createMemoryStorage(),
      getCatalogUrl: () => configured,
      fetchImpl,
    })
    const { catalog: mergedCatalog } = await merging.fetchCatalog({})
    expect(mergedCatalog.plugins).toHaveLength(2)
    expect(mergedCatalog.plugins.map((p) => p.id).sort()).toEqual(['cairn-starter', 'custom.extra'])
  })

  it('handles missing hooks/mcp contributions, non-array hooks, and preserves trustedSha256 on reinstall', async () => {
    const dir = makeDir('cairn-plugin-hooks-edge-')
    writeFileSync(
      join(dir, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.edge',
        version: '1.0.0',
        name: 'Edge',
        contributes: {
          hooks: './missing-hooks.json',
          mcp: './missing-mcp.json',
        },
      }),
    )
    const storage = createMemoryStorage()
    const service = createPluginBundleService({ storage })
    const { plugin } = await service.install({ sourceType: 'local', sourceRef: dir })
    expect(plugin.capabilities.hookCommands).toEqual([])
    expect(plugin.capabilities.mcpServers).toEqual([])
    expect(plugin.trustState).toBe('text_only')

    writeFileSync(join(dir, 'hooks.json'), JSON.stringify({ hooks: 'not-a-list' }))
    writeFileSync(
      join(dir, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'node' } } }),
    )
    writeFileSync(
      join(dir, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.edge',
        version: '1.0.0',
        name: 'Edge',
        contributes: { hooks: './hooks.json', mcp: './mcp.json' },
      }),
    )
    const executable = await service.install({ sourceType: 'local', sourceRef: dir })
    expect(executable.plugin.capabilities.hookCommands).toEqual([])
    expect(executable.plugin.capabilities.mcpServers).toEqual(['docs'])
    expect(executable.plugin.trustState).toBe('untrusted')
    service.trust({ pluginId: 'acme.edge', contentSha256: executable.plugin.contentSha256 })
    const reinstalled = await service.install({ sourceType: 'local', sourceRef: dir })
    expect(reinstalled.plugin.trustState).toBe('trusted')
    expect(reinstalled.plugin.trustedSha256).toBe(executable.plugin.contentSha256)
  })

  it('persists a configured catalog URL and installs catalog entries with a subpath', async () => {
    let configured: string | undefined
    const cacheRoot = makeDir('cairn-plugin-cache-')
    const template = makeDir('cairn-plugin-template-')
    mkdirSync(join(template, 'plugins', 'kit'), { recursive: true })
    writeFileSync(
      join(template, 'plugins', 'kit', 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.subpath',
        version: '1.0.0',
        name: 'Subpath Kit',
      }),
    )
    const git = {
      binary: 'git',
      run: vi.fn(async (args: readonly string[], opts?: { cwd?: string }) => {
        if (args[0] === 'clone' && opts?.cwd) cpSync(template, opts.cwd, { recursive: true })
        return { code: 0, stderr: '', stdout: Buffer.from('') }
      }),
    }
    const service = createPluginBundleService({
      storage: createMemoryStorage(),
      cacheRoot,
      git,
      getCatalogUrl: () => configured,
      setCatalogUrl: (url) => {
        configured = url
      },
    })
    expect(
      service.setCatalogUrl({ catalogUrl: ' https://example.com/catalog.json ' }),
    ).toMatchObject({
      ok: true,
      catalogUrl: 'https://example.com/catalog.json',
      configuredCatalogUrl: 'https://example.com/catalog.json',
    })
    expect(configured).toBe('https://example.com/catalog.json')

    const { plugin } = await service.installCatalogEntry({
      entry: {
        id: 'acme.subpath',
        name: 'Subpath Kit',
        description: '',
        version: '1.0.0',
        repoUrl: 'https://github.com/acme/subpath.git',
        ref: 'main',
        subpath: 'plugins/kit',
      },
    })
    expect(plugin.id).toBe('acme.subpath')
  })

  it('installs catalog entries via git cache and removes cache dir on uninstall', async () => {
    const cacheRoot = makeDir('cairn-plugin-cache-')
    const template = makeDir('cairn-plugin-template-')
    writeFileSync(
      join(template, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.catalog',
        version: '1.0.0',
        name: 'Catalog Kit',
        description: 'From catalog',
      }),
    )
    const git = {
      binary: 'git',
      run: vi.fn(async (args: readonly string[], opts?: { cwd?: string }) => {
        const cwd = opts?.cwd
        if (args[0] === 'clone' && cwd) {
          cpSync(template, cwd, { recursive: true })
        }
        return { code: 0, stderr: '', stdout: Buffer.from('') }
      }),
    }
    const storage = createMemoryStorage()
    const service = createPluginBundleService({ storage, cacheRoot, git })
    const entry = {
      id: 'acme.catalog',
      name: 'Catalog Kit',
      description: 'From catalog',
      version: '1.0.0',
      repoUrl: 'https://github.com/acme/catalog.git',
      ref: 'main',
    }
    const { plugin } = await service.installCatalogEntry({ entry })
    expect(plugin.id).toBe('acme.catalog')
    const again = await service.installCatalogEntry({ entry })
    expect(again.plugin.id).toBe('acme.catalog')
    const installPath = storage.pluginBundles.get('acme.catalog')?.installPath
    expect(installPath).toBeTruthy()
    service.remove({ pluginId: 'acme.catalog' })
    expect(storage.pluginBundles.get('acme.catalog')).toBeUndefined()
    if (installPath) {
      expect(() => scanPluginDirectory(installPath)).toThrow()
    }
  })

  it('migrates git cache dirs from checkout hash to manifest id after install', async () => {
    const cacheRoot = makeDir('cairn-plugin-cache-')
    const template = makeDir('cairn-plugin-template-')
    writeFileSync(
      join(template, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.migrated',
        version: '1.0.0',
        name: 'Migrated Kit',
      }),
    )
    const sourceRef = JSON.stringify({
      repoUrl: 'https://github.com/acme/migrate.git',
      ref: 'main',
    })
    const git = {
      binary: 'git',
      run: vi.fn(async (args: readonly string[], opts?: { cwd?: string }) => {
        if (args[0] === 'clone' && opts?.cwd) {
          cpSync(template, opts.cwd, { recursive: true })
        }
        return { code: 0, stderr: '', stdout: Buffer.from('') }
      }),
    }
    const service = createPluginBundleService({
      storage: createMemoryStorage(),
      cacheRoot,
      git,
    })
    const { plugin } = await service.install({ sourceType: 'git', sourceRef })
    expect(plugin.id).toBe('acme.migrated')
    const checkoutId = createHash('sha256').update(sourceRef).digest('hex').slice(0, 16)
    const migratedDir = join(cacheRoot, pluginCacheDirName('acme.migrated'))
    const hashDir = join(cacheRoot, pluginCacheDirName(checkoutId))
    expect(existsSync(migratedDir)).toBe(true)
    expect(existsSync(hashDir)).toBe(false)
    expect(() => scanPluginDirectory(join(migratedDir, 'repo'))).not.toThrow()
  })

  it('rejects catalog entries whose id does not match the manifest', async () => {
    const cacheRoot = makeDir('cairn-plugin-cache-')
    const template = makeDir('cairn-plugin-template-')
    writeFileSync(
      join(template, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.manifest',
        version: '1.0.0',
        name: 'Manifest Kit',
      }),
    )
    const git = {
      binary: 'git',
      run: vi.fn(async (args: readonly string[], opts?: { cwd?: string }) => {
        if (args[0] === 'clone' && opts?.cwd) {
          cpSync(template, opts.cwd, { recursive: true })
        }
        return { code: 0, stderr: '', stdout: Buffer.from('') }
      }),
    }
    const service = createPluginBundleService({
      storage: createMemoryStorage(),
      cacheRoot,
      git,
    })
    await expect(
      service.installCatalogEntry({
        entry: {
          id: 'acme.catalog',
          name: 'Catalog Kit',
          description: '',
          version: '1.0.0',
          repoUrl: 'https://github.com/acme/catalog.git',
          ref: 'main',
        },
      }),
    ).rejects.toThrow(/plugins\.invalid_manifest/)
  })

  it('rejects scan failures for missing manifest, bad json, and symlinks', () => {
    expect(() => scanPluginDirectory(join(tmpdir(), 'missing-plugin-dir'))).toThrow(
      /plugins\.invalid_source/,
    )
    const root = makeDir('cairn-plugin-scan-')
    expect(() => scanPluginDirectory(root)).toThrow(/plugins\.invalid_manifest/)
    writeFileSync(join(root, 'cairn-plugin.json'), '{not-json')
    expect(() => scanPluginDirectory(root)).toThrow(/plugins\.invalid_manifest/)
    writeFileSync(
      join(root, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.symlink',
        version: '1.0.0',
        name: 'Symlink',
      }),
    )
    writeFileSync(join(root, 'payload.txt'), 'data')
    symlinkSync('payload.txt', join(root, 'link-out'))
    expect(() => scanPluginDirectory(root)).toThrow(/plugins\.symlink_rejected/)
  })

  it('summarizes hook and mcp manifests in both array and map layouts', () => {
    const root = makeDir('cairn-plugin-cap-')
    writeFileSync(
      join(root, 'cairn-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acme.caps',
        version: '1.0.0',
        name: 'Caps',
        contributes: {
          hooks: './hooks.json',
          mcp: './mcp.json',
        },
      }),
    )
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({
        hooks: { PreToolUse: [{ command: 'pnpm lint' }] },
      }),
    )
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({ servers: { docs: { command: 'node' } } }),
    )
    const scanned = scanPluginDirectory(root)
    expect(scanned.capabilities.hookCommands).toEqual(['pnpm lint'])
    expect(scanned.capabilities.mcpServers).toEqual(['docs'])
    writeFileSync(join(root, 'hooks.json'), 'not-json')
    writeFileSync(join(root, 'mcp.json'), '{bad')
    const broken = scanPluginDirectory(root)
    expect(broken.capabilities.hookCommands[0]).toContain('unparseable')
    expect(broken.capabilities.mcpServers[0]).toContain('unparseable')
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({ hooks: [{ command: 'arr-hook' }, { command: 1 }] }),
    )
    const arrayHooks = scanPluginDirectory(root)
    expect(arrayHooks.capabilities.hookCommands).toEqual(['arr-hook'])
  })

  it('enforces file count limits while scanning plugin directories', () => {
    const root = makeDir('cairn-plugin-limit-')
    writeFileSync(
      join(root, 'cairn-plugin.json'),
      JSON.stringify({ schemaVersion: 1, id: 'acme.limit', version: '1', name: 'Limit' }),
    )
    for (let i = 0; i < 201; i += 1) {
      writeFileSync(join(root, `payload-${i}.txt`), 'x')
    }
    expect(() => scanPluginDirectory(root)).toThrow(/plugins\.limit_exceeded/)
    writeFileSync(
      join(root, 'cairn-plugin.json'),
      JSON.stringify({ schemaVersion: 1, id: '', version: '1', name: 'Bad' }),
    )
    rmSync(join(root, 'payload-0.txt'))
    expect(() => scanPluginDirectory(root)).toThrow(/plugins\.invalid_manifest/)
  })
})
