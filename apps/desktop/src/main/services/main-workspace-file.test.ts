import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { MainFileErrorCode, createMainWorkspaceFileReader } from './main-workspace-file.js'

describe('createMainWorkspaceFileReader (ADR-0067 §6)', () => {
  let tmp: string
  let project: string
  let storage: ReturnType<typeof createMemoryStorage>

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-main-file-'))
    project = path.join(tmp, 'project')
    fs.mkdirSync(path.join(project, 'src'), { recursive: true })
    fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 1\n')
    fs.writeFileSync(path.join(project, 'src', 'big.ts'), 'abcdefghij')
    fs.writeFileSync(path.join(project, 'src', 'bin.dat'), Buffer.from([0x61, 0x00, 0x62]))
    fs.writeFileSync(path.join(tmp, 'outside.txt'), 'secret')
    storage = createMemoryStorage({ now: () => 1 })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: project })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: project,
      title: 'Demo',
    })
  })

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('reads a text file from the project root', async () => {
    const read = createMainWorkspaceFileReader({ storage })
    await expect(read('s1', 'src/a.ts')).resolves.toEqual({
      content: 'export const a = 1\n',
      size: 19,
      truncated: false,
    })
  })

  it('truncates files above the byte limit and keeps the original size', async () => {
    const read = createMainWorkspaceFileReader({ storage, maxBytes: 4 })
    await expect(read('s1', 'src/big.ts')).resolves.toEqual({
      content: 'abcd',
      size: 10,
      truncated: true,
    })
  })

  it('rejects paths outside the project workspace', async () => {
    const read = createMainWorkspaceFileReader({ storage })
    await expect(read('s1', '../outside.txt')).rejects.toMatchObject({
      code: MainFileErrorCode.OutsideWorkspace,
    })
    await expect(read('s1', path.join(tmp, 'outside.txt'))).rejects.toMatchObject({
      code: MainFileErrorCode.OutsideWorkspace,
    })
  })

  it('reports missing files, directories, binary files and unknown sessions', async () => {
    const read = createMainWorkspaceFileReader({ storage })
    await expect(read('s1', 'src/missing.ts')).rejects.toMatchObject({
      code: MainFileErrorCode.NotFound,
    })
    await expect(read('s1', 'src')).rejects.toMatchObject({
      code: MainFileErrorCode.IsDirectory,
    })
    await expect(read('s1', 'src/bin.dat')).rejects.toMatchObject({
      code: MainFileErrorCode.Binary,
    })
    await expect(read('ghost', 'src/a.ts')).rejects.toMatchObject({
      code: 'storage.not_found',
    })
  })

  it('reports unreadable paths when stat or read fails', async () => {
    const read = createMainWorkspaceFileReader({ storage })
    const statSpy = vi
      .spyOn(fsp, 'stat')
      .mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    await expect(read('s1', 'src/a.ts')).rejects.toMatchObject({
      code: MainFileErrorCode.Unreadable,
    })
    statSpy.mockRestore()

    const specialSpy = vi.spyOn(fsp, 'stat').mockResolvedValueOnce({
      isDirectory: () => false,
      isFile: () => false,
      size: 1,
    } as never)
    await expect(read('s1', 'src/a.ts')).rejects.toMatchObject({
      code: MainFileErrorCode.Unreadable,
    })
    specialSpy.mockRestore()

    const readSpy = vi
      .spyOn(fsp, 'readFile')
      .mockRejectedValueOnce(Object.assign(new Error('io error'), { code: 'EIO' }))
    await expect(read('s1', 'src/a.ts')).rejects.toMatchObject({
      code: MainFileErrorCode.Unreadable,
    })
    readSpy.mockRestore()
  })
})
