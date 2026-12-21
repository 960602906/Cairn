import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStorage } from './memory.js'
import { openSqliteStorage } from './sqlite/storage.js'
import { afterEach, describe, expect, it } from 'vitest'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('projectFolders', () => {
  const stores = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-folders-'))
    dirs.push(dir)
    const sqlite = openSqliteStorage({ file: join(dir, 'cairn.db'), now: () => 1 })
    return { memory: createMemoryStorage({ now: () => 1 }), sqlite }
  }

  for (const name of ['memory', 'sqlite'] as const) {
    it(`${name}: add/list/remove keeps disk untouched`, () => {
      const storage = stores()[name]
      storage.projects.create({ projectId: 'p1', name: 'P1', path: '/p1' })
      storage.projects.create({ projectId: 'p2', name: 'P2', path: '/p2' })
      storage.projectFolders.add('p1', '/shared')
      // 同一个目录可以挂到不同项目。
      storage.projectFolders.add('p2', '/shared')
      expect(storage.projectFolders.list('p1')).toEqual([
        { projectId: 'p1', path: '/shared', createdAt: 1 },
      ])
      expect(storage.projectFolders.list('p2')).toHaveLength(1)
      expect(() => storage.projectFolders.add('p1', '/shared')).toThrow(/conflict/)
      storage.projectFolders.remove('p1', '/shared')
      expect(storage.projectFolders.list('p1')).toEqual([])
      expect(storage.projectFolders.list('p2')).toHaveLength(1)
      storage.projectFolders.removeForProject('p2')
      expect(storage.projectFolders.list('p2')).toEqual([])
      storage.close?.()
    })
  }

  it('sqlite: migration 46 creates project_folders and persists rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-folders-migrate-'))
    dirs.push(dir)
    const file = join(dir, 'cairn.db')
    const first = openSqliteStorage({ file, now: () => 1 })
    first.projects.create({ projectId: 'p1', name: 'P1', path: '/p1' })
    first.projectFolders.add('p1', '/shared')
    expect(first.migration.to).toBe(46)
    first.close()
    const second = openSqliteStorage({ file, now: () => 2 })
    expect(second.projectFolders.list('p1').map((folder) => folder.path)).toEqual(['/shared'])
    second.close()
  })
})
