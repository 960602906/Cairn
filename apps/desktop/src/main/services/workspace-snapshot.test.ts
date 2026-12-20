/**
 * 会话工作区快照的保存、读取、删除与项目影子仓库查找（真实 Git 集成测试）。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openShadowRepo } from '@cairn/checkpoint'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceErrorCode } from './workspace-errors.js'
import {
  deleteWorktreeSnapshot,
  findSnapshotRepos,
  loadWorktreeSnapshot,
  saveWorktreeSnapshot,
  worktreeSnapshotRef,
} from './workspace-snapshot.js'

const testSlow = (name: string, fn: () => void | Promise<void>) => it(name, fn, 20_000)

let tmp: string
let workspace: string
let gitDir: string
let checkpointsRoot: string
let baseCommit: string

const errorWithCode = (code: string) => Object.assign(new Error(code), { code })
const metaFile = (sessionId: string) =>
  path.join(gitDir, 'cairn-worktree-snapshots', `${sessionId}.json`)

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-snapshots-'))
  workspace = path.join(tmp, 'workspace')
  checkpointsRoot = path.join(tmp, 'checkpoints')
  gitDir = path.join(checkpointsRoot, 'p1.git')
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'base\n')
  const repo = await openShadowRepo({ gitDir, workTree: workspace })
  baseCommit = (await repo.checkpoint('baseline')).commit
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('worktree snapshots', () => {
  testSlow('saves, loads, finds and deletes a snapshot with default git options', async () => {
    fs.writeFileSync(path.join(workspace, 'a.txt'), 'changed\n')
    const saved = await saveWorktreeSnapshot({
      gitDir,
      workspacePath: workspace,
      sessionId: 's1',
      baseCommit,
      mode: 'worktree',
      createdAt: 5,
    })
    expect(saved.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(await loadWorktreeSnapshot({ gitDir, sessionId: 's1' })).toEqual(saved)
    expect(await findSnapshotRepos(checkpointsRoot, 's1')).toEqual([gitDir])

    await deleteWorktreeSnapshot({ gitDir, sessionId: 's1' })
    expect(await loadWorktreeSnapshot({ gitDir, sessionId: 's1' })).toBeUndefined()
    expect(await findSnapshotRepos(checkpointsRoot, 's1')).toEqual([])
  })

  testSlow('supports explicit git options', async () => {
    const gitOptions = {
      gitBinary: 'git',
      gitEnv: { GIT_AUTHOR_NAME: 'test' },
      env: { ...process.env },
    }
    const saved = await saveWorktreeSnapshot({
      gitDir,
      workspacePath: workspace,
      sessionId: 's1',
      baseCommit,
      mode: 'export',
      createdAt: 6,
      gitOptions,
    })
    expect(await loadWorktreeSnapshot({ gitDir, sessionId: 's1', gitOptions })).toEqual(saved)
    await deleteWorktreeSnapshot({ gitDir, sessionId: 's1', gitOptions })
    expect(fs.existsSync(metaFile('s1'))).toBe(false)
  })

  testSlow('rejects invalid snapshot inputs and ignores missing or malformed records', async () => {
    await expect(
      saveWorktreeSnapshot({
        gitDir,
        workspacePath: workspace,
        sessionId: '../bad',
        baseCommit,
        mode: 'worktree',
        createdAt: 1,
      }),
    ).rejects.toMatchObject({ code: WorkspaceErrorCode.Failed })
    await expect(
      saveWorktreeSnapshot({
        gitDir,
        workspacePath: workspace,
        sessionId: 's1',
        baseCommit: 'nope',
        mode: 'worktree',
        createdAt: 1,
      }),
    ).rejects.toMatchObject({ code: WorkspaceErrorCode.Failed })

    expect(await loadWorktreeSnapshot({ gitDir, sessionId: '../bad' })).toBeUndefined()
    expect(await loadWorktreeSnapshot({ gitDir, sessionId: 'missing' })).toBeUndefined()

    fs.mkdirSync(path.dirname(metaFile('bad-json')), { recursive: true })
    fs.writeFileSync(metaFile('bad-json'), 'not json')
    expect(await loadWorktreeSnapshot({ gitDir, sessionId: 'bad-json' })).toBeUndefined()

    fs.writeFileSync(
      metaFile('bad-fields'),
      JSON.stringify({
        sessionId: 'bad-fields',
        workspacePath: 'relative',
        baseCommit,
        mode: 'worktree',
        createdAt: 1,
        commit: baseCommit,
      }),
    )
    expect(await loadWorktreeSnapshot({ gitDir, sessionId: 'bad-fields' })).toBeUndefined()

    fs.writeFileSync(
      metaFile('no-ref'),
      JSON.stringify({
        sessionId: 'no-ref',
        workspacePath: workspace,
        baseCommit,
        mode: 'worktree',
        createdAt: 1,
        commit: baseCommit,
      }),
    )
    expect(await loadWorktreeSnapshot({ gitDir, sessionId: 'no-ref' })).toBeUndefined()
    expect(worktreeSnapshotRef('s1')).toBe('refs/cairn/worktree-snapshots/s1')
  })

  testSlow('reports delete failures but still removes metadata', async () => {
    await saveWorktreeSnapshot({
      gitDir,
      workspacePath: workspace,
      sessionId: 's1',
      baseCommit,
      mode: 'worktree',
      createdAt: 1,
    })
    const onError = vi.fn()
    await deleteWorktreeSnapshot({ gitDir, sessionId: '../bad', onError })
    expect(onError).not.toHaveBeenCalled()

    await deleteWorktreeSnapshot({
      gitDir,
      sessionId: 's1',
      gitOptions: { gitBinary: path.join(tmp, 'missing-git') },
      onError,
    })
    expect(onError).toHaveBeenCalled()
    expect(fs.existsSync(metaFile('s1'))).toBe(false)

    fs.writeFileSync(metaFile('s1'), '{}')
    vi.spyOn(fsp, 'rm').mockRejectedValueOnce(errorWithCode('EACCES'))
    const rmError = vi.fn()
    await deleteWorktreeSnapshot({ gitDir, sessionId: 's1', onError: rmError })
    expect(rmError).toHaveBeenCalled()
  })

  testSlow(
    'handles missing roots, unsafe ids and unexpected fs failures when finding repos',
    async () => {
      expect(await findSnapshotRepos(checkpointsRoot, '../bad')).toEqual([])
      expect(await findSnapshotRepos(path.join(tmp, 'missing'), 's1')).toEqual([])

      fs.mkdirSync(checkpointsRoot, { recursive: true })
      fs.writeFileSync(path.join(checkpointsRoot, 'plain.txt'), 'x')
      fs.mkdirSync(path.join(checkpointsRoot, 'empty.git'))
      fs.mkdirSync(path.dirname(metaFile('s4')), { recursive: true })
      fs.writeFileSync(metaFile('s4'), '{}')
      expect(await findSnapshotRepos(checkpointsRoot, 's4')).toEqual([gitDir])

      vi.spyOn(fsp, 'readdir').mockRejectedValueOnce(errorWithCode('EACCES'))
      await expect(findSnapshotRepos(checkpointsRoot, 's4')).rejects.toMatchObject({
        code: 'EACCES',
      })

      const realLstat = fsp.lstat.bind(fsp)
      vi.spyOn(fsp, 'lstat').mockImplementation(((target: string | Buffer | URL) =>
        path.resolve(String(target)) === path.join(checkpointsRoot, 'empty.git') ||
        path.resolve(String(target)).startsWith(path.join(checkpointsRoot, 'empty.git'))
          ? Promise.reject(errorWithCode('EACCES'))
          : realLstat(target as never)) as never)
      await expect(findSnapshotRepos(checkpointsRoot, 's4')).rejects.toMatchObject({
        code: 'EACCES',
      })
    },
  )

  testSlow('propagates unexpected metadata read errors', async () => {
    fs.mkdirSync(path.dirname(metaFile('s1')), { recursive: true })
    fs.writeFileSync(metaFile('s1'), '{}')
    vi.spyOn(fsp, 'readFile').mockRejectedValueOnce(errorWithCode('EACCES'))
    await expect(loadWorktreeSnapshot({ gitDir, sessionId: 's1' })).rejects.toMatchObject({
      code: 'EACCES',
    })
  })
})
