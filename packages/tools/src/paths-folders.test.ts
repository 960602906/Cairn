import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFolderVirtualPath } from '@cairn/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { createPathResolver } from './paths.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'cairn-folder-paths-'))
  dirs.push(base)
  mkdirSync(join(base, 'main'))
  mkdirSync(join(base, 'extra'))
  const main = realpathSync(join(base, 'main'))
  const folder = realpathSync(join(base, 'extra'))
  writeFileSync(join(main, 'main.txt'), 'main')
  writeFileSync(join(folder, 'folder.txt'), 'folder')
  return { base, main, folder }
}

describe('createPathResolver with secondary folders', () => {
  it('resolves absolute folder paths, keeps relative paths in the workspace, and supports virtual paths', async () => {
    const { main, folder } = fixture()
    const folders = [folder]
    const resolve = createPathResolver(main, { extraRoots: () => folders })
    const inFolder = await resolve(join(folder, 'folder.txt'))
    expect(inFolder.ok).toBe(true)
    if (!inFolder.ok) return
    expect(inFolder.path.absolute).toBe(join(folder, 'folder.txt'))
    expect(inFolder.path.root).toBe(folder)
    expect(parseFolderVirtualPath(inFolder.path.relative)).toEqual({
      root: folder,
      relative: 'folder.txt',
    })
    const roundTrip = await resolve(inFolder.path.relative)
    expect(roundTrip.ok && roundTrip.path.absolute).toBe(join(folder, 'folder.txt'))
    const relative = await resolve('main.txt')
    expect(relative.ok && relative.path.absolute).toBe(join(main, 'main.txt'))
    expect(relative.ok && relative.path.root).toBe(main)
    // 挂载关系变化后无需重建 resolver。
    folders.length = 0
    expect((await resolve(join(folder, 'folder.txt'))).ok).toBe(false)
  })

  it('rejects paths that escape every root through a symlink', async () => {
    const { base, main, folder } = fixture()
    const outside = join(base, 'outside.txt')
    writeFileSync(outside, 'secret')
    symlinkSync(outside, join(folder, 'link.txt'))
    const resolve = createPathResolver(main, { extraRoots: () => [folder] })
    const result = await resolve(join(folder, 'link.txt'))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('path.outside_workspace')
  })
})
