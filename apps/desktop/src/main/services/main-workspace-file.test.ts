import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MainFileErrorCode } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { sha256 } from './blob-store.js'
import { createChangeSetConflictState } from './change-set-conflict-state.js'
import { createMainWorkspaceFileReader } from './main-workspace-file.js'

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
    storage.changeSets.create({
      changeSetId: 'cs-1',
      sessionId: 's1',
      runId: 'r1',
      baseCommit: 'a'.repeat(40),
      gitDir: path.join(tmp, 'git'),
      workspacePath: path.join(tmp, 'worktree'),
    })
    for (const filePath of [
      'src/a.ts',
      'src/big.ts',
      'src/bin.dat',
      'src',
      'src/missing.ts',
      '../outside.txt',
      path.join(tmp, 'outside.txt'),
    ]) {
      storage.changeSets.addFile({
        changeSetId: 'cs-1',
        path: filePath,
        kind: 'modified',
        added: 1,
        removed: 1,
        binary: false,
        large: false,
      })
      storage.changeSets.setFileStatus('cs-1', filePath, 'conflict')
    }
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

  it('records a read fingerprint for the session and conflict path', async () => {
    const conflicts = createChangeSetConflictState()
    const read = createMainWorkspaceFileReader({ storage, conflicts })
    await expect(read('s1', './src/a.ts')).resolves.toMatchObject({
      content: 'export const a = 1\n',
    })
    expect(conflicts.readHash('s1', 'src/a.ts')).toBe(sha256(Buffer.from('export const a = 1\n')))
  })

  it('does not record fingerprints for truncated reads', async () => {
    const conflicts = createChangeSetConflictState()
    const read = createMainWorkspaceFileReader({ storage, conflicts, maxBytes: 4 })
    await expect(read('s1', 'src/big.ts')).resolves.toMatchObject({ truncated: true })
    expect(conflicts.readHash('s1', 'src/big.ts')).toBeUndefined()
  })

  it('rejects files outside the session conflict list', async () => {
    const read = createMainWorkspaceFileReader({ storage })
    await expect(read('s1', 'src/not-conflicted.ts')).rejects.toMatchObject({
      code: MainFileErrorCode.NotConflict,
    })
    // 冲突解决后（状态不再是 conflict）不再允许读取。
    storage.changeSets.setFileStatus('cs-1', 'src/a.ts', 'rejected')
    await expect(read('s1', 'src/a.ts')).rejects.toMatchObject({
      code: MainFileErrorCode.NotConflict,
    })
  })

  it('allows root worktree conflicts targeting main but rejects worktree-target conflicts', async () => {
    const worktree = path.join(tmp, 'worktree')
    const wtStorage = createMemoryStorage({ now: () => 1 })
    wtStorage.projects.create({ projectId: 'p1', name: 'Demo', path: project })
    wtStorage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: worktree,
      title: 'Worktree',
    })
    const seed = (changeSetId: string, runId: string) => {
      wtStorage.changeSets.create({
        changeSetId,
        sessionId: 's1',
        runId,
        baseCommit: 'a'.repeat(40),
        gitDir: path.join(tmp, 'git'),
        workspacePath: worktree,
      })
      wtStorage.changeSets.addFile({
        changeSetId,
        path: 'src/a.ts',
        kind: 'modified',
        added: 1,
        removed: 1,
        binary: false,
        large: false,
      })
      wtStorage.changeSets.setFileStatus(changeSetId, 'src/a.ts', 'conflict')
    }
    // 根会话改动集（runId = sessionId）合并目标是主工作区，允许读取。
    seed('cs-root', 's1')
    const read = createMainWorkspaceFileReader({ storage: wtStorage })
    await expect(read('s1', 'src/a.ts')).resolves.toMatchObject({ content: 'export const a = 1\n' })

    // 委派子运行（runId != sessionId）合并目标是会话 worktree，不能走 read_main_file。
    seed('cs-child', 'r1')
    wtStorage.changeSets.setFileStatus('cs-root', 'src/a.ts', 'rejected')
    await expect(read('s1', 'src/a.ts')).rejects.toMatchObject({
      code: MainFileErrorCode.NotConflict,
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
