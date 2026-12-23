import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  managedPluginCacheEntryDir,
  migratePluginCacheDir,
  parsePluginGitSourceRef,
  pluginCacheDirName,
  pluginGitSourceRefOf,
  removePluginCacheDir,
} from './plugin-git-install.js'

describe('plugin-git-install cache cleanup', () => {
  const dirs: string[] = []
  const root = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-plugin-cache-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('finds managed cache entry for nested install paths', () => {
    const cacheRoot = root()
    const hashId = 'a1b2c3d4e5f6g7h8'
    const installPath = join(cacheRoot, pluginCacheDirName(hashId), 'repo', 'plugins', 'kit')
    mkdirSync(installPath, { recursive: true })
    writeFileSync(join(installPath, 'cairn-plugin.json'), '{}')
    expect(managedPluginCacheEntryDir(cacheRoot, installPath)).toBe(
      join(cacheRoot, pluginCacheDirName(hashId)),
    )
  })

  it('removes hash-keyed cache when plugin id differs from manifest id', () => {
    const cacheRoot = root()
    const hashId = 'deadbeef01234567'
    const hashDir = join(cacheRoot, pluginCacheDirName(hashId), 'repo')
    mkdirSync(hashDir, { recursive: true })
    const installPath = join(hashDir, 'plugin')
    mkdirSync(installPath)
    const entry = managedPluginCacheEntryDir(cacheRoot, installPath)
    expect(entry).toBe(join(cacheRoot, pluginCacheDirName(hashId)))
    removePluginCacheDir(cacheRoot, installPath)
    expect(existsSync(entry!)).toBe(false)
  })

  it('returns undefined for paths outside the cache root', () => {
    const cacheRoot = root()
    expect(managedPluginCacheEntryDir(cacheRoot, '/tmp/outside')).toBeUndefined()
    expect(managedPluginCacheEntryDir(cacheRoot, cacheRoot)).toBeUndefined()
  })

  it('no-ops migrate and remove when paths are missing', () => {
    const cacheRoot = root()
    migratePluginCacheDir(cacheRoot, 'same', 'same')
    migratePluginCacheDir(cacheRoot, 'missing', 'other')
    removePluginCacheDir(cacheRoot, '/outside')
    expect(parsePluginGitSourceRef('https://x.git#ref').ref).toBe('ref')
    expect(pluginGitSourceRefOf({ repoUrl: 'https://x.git', ref: 'main' })).toContain('main')
  })

  it('replaces an existing destination and ignores missing cache entries', () => {
    const cacheRoot = root()
    const fromDir = join(cacheRoot, pluginCacheDirName('old.id'))
    const toDir = join(cacheRoot, pluginCacheDirName('new.id'))
    mkdirSync(join(fromDir, 'repo'), { recursive: true })
    writeFileSync(join(fromDir, 'repo', 'marker.txt'), 'fresh')
    mkdirSync(toDir, { recursive: true })
    writeFileSync(join(toDir, 'stale.txt'), 'stale')
    migratePluginCacheDir(cacheRoot, 'old.id', 'new.id')
    expect(existsSync(join(toDir, 'repo', 'marker.txt'))).toBe(true)
    expect(existsSync(join(toDir, 'stale.txt'))).toBe(false)
    expect(existsSync(fromDir)).toBe(false)
    const missing = join(cacheRoot, 'ghost', 'repo')
    expect(managedPluginCacheEntryDir(cacheRoot, missing)).toBe(join(cacheRoot, 'ghost'))
    removePluginCacheDir(cacheRoot, missing)
    expect(existsSync(join(cacheRoot, 'ghost'))).toBe(false)
  })

  it('migrates cache directory from checkout id to manifest id', () => {
    const cacheRoot = root()
    const from = 'deadbeef01234567'
    const to = 'cairn.starter'
    mkdirSync(join(cacheRoot, pluginCacheDirName(from), 'repo'), { recursive: true })
    migratePluginCacheDir(cacheRoot, from, to)
    expect(
      managedPluginCacheEntryDir(cacheRoot, join(cacheRoot, pluginCacheDirName(to), 'repo')),
    ).toBe(join(cacheRoot, pluginCacheDirName(to)))
  })
})
