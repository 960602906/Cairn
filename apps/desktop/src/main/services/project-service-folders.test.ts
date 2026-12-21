import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStorage } from '@cairn/storage'
import { RpcError } from '@cairn/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { createProjectService } from './project-service.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'cairn-project-folders-'))
  dirs.push(base)
  const main = join(base, 'main')
  mkdirSync(main)
  mkdirSync(join(base, 'extra'))
  const folder = realpathSync.native(join(base, 'extra'))
  writeFileSync(join(folder, 'note.txt'), 'hello')
  const storage = createMemoryStorage()
  const service = createProjectService({
    storage,
    pickDirectory: async () => main,
    createId: () => 'p1',
  })
  return { base, main, folder, storage, service }
}

describe('project secondary folders', () => {
  it('mounts a plain directory without Git and exposes it in summaries', async () => {
    const { main, folder, service } = setup()
    const opened = await service.open()
    const project = opened.project!
    const updated = service.addFolder({ projectId: project.projectId, path: folder })
    expect(updated.folders).toEqual([folder])
    expect(service.list().projects[0]?.folders).toEqual([folder])
    expect(service.removeFolder({ projectId: project.projectId, path: folder }).folders).toEqual([])
    expect(
      service.removeFolder({ projectId: project.projectId, path: join(folder, 'already-gone') })
        .folders,
    ).toEqual([])
    expect(existsSync(folder)).toBe(true)
    expect(existsSync(main)).toBe(true)
  })

  it('rejects invalid folders with explicit reasons', async () => {
    const { main, folder, service } = setup()
    const opened = await service.open()
    const projectId = opened.project!.projectId
    const child = join(main, 'child')
    mkdirSync(child)
    const parent = join(main, '..')
    const file = join(folder, 'note.txt')
    const cases: Array<[string, string]> = [
      [main, 'overlaps_main'],
      [child, 'overlaps_main'],
      [parent, 'overlaps_main'],
      [join(folder, 'missing'), 'not_found'],
      [file, 'not_directory'],
      ['relative/path', 'not_absolute'],
    ]
    for (const [path, reason] of cases) {
      try {
        service.addFolder({ projectId, path })
        throw new Error(`expected rejection for ${path}`)
      } catch (error) {
        expect(error).toBeInstanceOf(RpcError)
        expect((error as RpcError).code).toBe('project.invalid_folder')
        expect((error as RpcError).params?.reason).toBe(reason)
      }
    }
    service.addFolder({ projectId, path: folder })
    try {
      service.addFolder({ projectId, path: folder })
      throw new Error('expected duplicate rejection')
    } catch (error) {
      expect((error as RpcError).params?.reason).toBe('duplicate')
    }
  })

  it('clears folder records when the project is removed', async () => {
    const { folder, storage, service } = setup()
    const project = (await service.open()).project!
    service.addFolder({ projectId: project.projectId, path: folder })
    service.remove({ projectId: project.projectId })
    expect(storage.projectFolders.list(project.projectId)).toEqual([])
    expect(existsSync(folder)).toBe(true)
  })
})
