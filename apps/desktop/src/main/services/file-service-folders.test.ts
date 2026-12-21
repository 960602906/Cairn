import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStorage } from '@cairn/storage'
import { parseFolderVirtualPath, toFolderVirtualPath } from '@cairn/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFileService } from './file-service.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'cairn-file-folders-'))
  dirs.push(base)
  const main = join(base, 'main')
  mkdirSync(main)
  mkdirSync(join(base, 'extra'))
  const folder = realpathSync.native(join(base, 'extra'))
  writeFileSync(join(main, 'main.txt'), 'main')
  writeFileSync(join(folder, 'folder.txt'), 'folder')
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'P1', path: main })
  storage.projectFolders.add('p1', folder)
  const files = createFileService({ storage, listFiles: async () => ['folder.txt'] })
  return { base, main, folder, storage, files }
}

describe('file service with secondary folders', () => {
  it('lists and reads folder files through virtual paths', async () => {
    const { folder, files } = setup()
    const root = toFolderVirtualPath(folder)
    const listing = await files.list({ projectId: 'p1', path: root })
    expect(listing.entries.map((entry) => entry.path)).toEqual([
      toFolderVirtualPath(folder, 'folder.txt'),
    ])
    const content = await files.read({
      projectId: 'p1',
      path: toFolderVirtualPath(folder, 'folder.txt'),
    })
    expect(content).toEqual({ content: { kind: 'text', text: 'folder' } })
  })

  it('resolves absolute folder paths in body references', async () => {
    const { folder, files } = setup()
    const absolute = join(folder, 'folder.txt')
    const resolved = await files.exists({ projectId: 'p1', paths: [absolute] })
    expect(resolved.resolved[absolute]).toBe(toFolderVirtualPath(folder, 'folder.txt'))
    expect(parseFolderVirtualPath(resolved.resolved[absolute]!)).toEqual({
      root: folder,
      relative: 'folder.txt',
    })
  })

  it('treats a mounted folder removed from disk as unavailable', async () => {
    const { folder, files } = setup()
    rmSync(folder, { recursive: true, force: true })
    const resolved = await files.exists({ projectId: 'p1', paths: [join(folder, 'folder.txt')] })
    expect(resolved.resolved).toEqual({})
  })

  it('stops resolving after the folder is unmounted', async () => {
    const { folder, storage, files } = setup()
    storage.projectFolders.remove('p1', folder)
    const resolved = await files.exists({ projectId: 'p1', paths: [join(folder, 'folder.txt')] })
    expect(resolved.resolved).toEqual({})
  })
  it('rejects virtual paths outside mounted folders and absolute paths outside the project', async () => {
    const { base, folder, files } = setup()
    await expect(
      files.read({ projectId: 'p1', path: toFolderVirtualPath('/outside', 'a.txt') }),
    ).rejects.toMatchObject({ code: 'fs.invalid_path' })
    const outside = join(base, 'outside.txt')
    writeFileSync(outside, 'outside')
    const resolved = await files.exists({ projectId: 'p1', paths: [outside] })
    expect(resolved.resolved).toEqual({})
    expect(parseFolderVirtualPath(toFolderVirtualPath(folder, 'x'))?.root).toBe(folder)
    await expect(
      files.read({ projectId: 'p1', path: toFolderVirtualPath(folder) }),
    ).rejects.toMatchObject({ code: 'fs.invalid_path' })
    await expect(files.read({ projectId: 'p1', path: folder })).rejects.toMatchObject({
      code: 'fs.invalid_path',
    })
  })
  it('caches indexed files and refreshes them after the TTL', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const base = mkdtempSync(join(tmpdir(), 'cairn-file-cache-'))
      dirs.push(base)
      const main = join(base, 'main')
      mkdirSync(main)
      const storage = createMemoryStorage()
      storage.projects.create({ projectId: 'p1', name: 'P1', path: main })
      const listFiles = vi.fn(async () => ['a.txt'])
      const files = createFileService({ storage, listFiles })
      await files.exists({ projectId: 'p1', paths: ['a.txt'] })
      await files.exists({ projectId: 'p1', paths: ['a.txt'] })
      expect(listFiles).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(11_000)
      await files.exists({ projectId: 'p1', paths: ['a.txt'] })
      expect(listFiles).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns no match when the file index cannot be listed', async () => {
    const base = mkdtempSync(join(tmpdir(), 'cairn-file-index-fail-'))
    dirs.push(base)
    const main = join(base, 'main')
    mkdirSync(main)
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P1', path: main })
    const files = createFileService({
      storage,
      listFiles: async () => {
        throw new Error('unreadable')
      },
    })
    const resolved = await files.exists({ projectId: 'p1', paths: ['a.txt'] })
    expect(resolved.resolved).toEqual({})
  })
  it('creates a file in a folder through an absolute path', async () => {
    const { folder, files } = setup()
    const target = join(folder, 'new.txt')
    expect(await files.create({ projectId: 'p1', path: target, kind: 'file' })).toEqual({
      path: toFolderVirtualPath(folder, 'new.txt'),
    })
    expect(readFileSync(target, 'utf8')).toBe('')
  })

  it('resolves repo-local worktree files in mounted folders', async () => {
    const { folder, files } = setup()
    const worktree = join(folder, '.worktrees', 'wt')
    mkdirSync(join(worktree, '.cache'), { recursive: true })
    writeFileSync(join(worktree, '.git'), 'gitdir: /tmp/wt')
    writeFileSync(join(worktree, '.cache', 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const relative = '.cache/shot.png'
    const virtual = toFolderVirtualPath(folder, `.worktrees/wt/${relative}`)
    const resolved = await files.exists({ projectId: 'p1', paths: [relative] })
    expect(resolved.resolved[relative]).toBe(virtual)
    expect(await files.read({ projectId: 'p1', path: virtual })).toMatchObject({
      content: { kind: 'binary', size: 4 },
    })

    rmSync(folder, { recursive: true, force: true })
    expect(await files.exists({ projectId: 'p1', paths: [relative] })).toEqual({ resolved: {} })
  })
})
