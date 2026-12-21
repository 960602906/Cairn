import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStorage } from '@cairn/storage'
import { parseFolderVirtualPath } from '@cairn/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { createMentionService } from './mention-service.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('mention search with secondary folders', () => {
  it('includes files from mounted folders with virtual paths', async () => {
    const base = mkdtempSync(join(tmpdir(), 'cairn-mention-folders-'))
    dirs.push(base)
    const main = join(base, 'main')
    mkdirSync(main)
    mkdirSync(join(base, 'extra'))
    const folder = realpathSync(join(base, 'extra'))
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P1', path: main })
    storage.projectFolders.add('p1', folder)
    const service = createMentionService({
      storage,
      listFiles: async (root) => (root === folder ? ['folder.txt'] : ['main.txt']),
    })
    const result = await service.search({ projectId: 'p1', query: 'folder' })
    const folderEntries = result.entries
      .map((entry) => ({ entry, parsed: parseFolderVirtualPath(entry.path) }))
      .filter(({ parsed }) => parsed?.root === folder)
    expect(folderEntries.map(({ parsed }) => parsed?.relative)).toContain('folder.txt')
  })
})
