/**
 * 会话工作区的自动回收、快照与恢复（真实 Git 集成测试）。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { RpcError } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSessionWorktreeWiring, workspaceErrorToRpcError } from './session-worktree.js'
import { WorkspaceError, WorkspaceErrorCode } from './workspace-errors.js'

const testSlow = (name: string, fn: () => void | Promise<void>) => it(name, fn, 20_000)

let tmp: string
let project: string
let checkpointsRoot: string
let worktreesRoot: string
let clock: number
let storage: ReturnType<typeof createMemoryStorage>

const workspacePath = (sessionId: string) => path.join(worktreesRoot, sessionId, sessionId)
const projectGitDir = () => path.join(checkpointsRoot, 'p1.git')
const snapshotRef = (sessionId: string) => `refs/cairn/worktree-snapshots/${sessionId}`

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-sw-lifecycle-'))
  project = path.join(tmp, 'project')
  checkpointsRoot = path.join(tmp, 'checkpoints')
  worktreesRoot = path.join(tmp, 'worktrees')
  fs.mkdirSync(path.join(project, 'src'), { recursive: true })
  fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 1\n')
  clock = 1_000
  storage = createMemoryStorage({ now: () => clock })
  storage.projects.create({ projectId: 'p1', name: 'project', path: project })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
})

function addSession(
  sessionId: string,
  options: { archived?: boolean; pinned?: boolean; title?: string } = {},
) {
  clock += 10
  storage.sessions.create({
    sessionId,
    projectId: 'p1',
    workspacePath: workspacePath(sessionId),
    title: options.title ?? sessionId,
  })
  if (options.archived) storage.sessions.archive(sessionId)
  if (options.pinned) storage.sessions.setPinned(sessionId, true)
}

function wiring(
  options: {
    maxConcurrent?: number
    maxDiskBytes?: number
    now?: () => number
    isBusy?: (sessionId: string) => boolean
    isLocked?: (sessionId: string) => boolean
  } = {},
) {
  return createSessionWorktreeWiring({
    worktreesRoot,
    checkpointsRoot,
    storage,
    checkpoints: { create: async () => ({ checkpointId: 'c1' }) },
    gitOptions: { gitBinary: 'git', gitEnv: { GIT_AUTHOR_NAME: 'test' } },
    maxConcurrent: options.maxConcurrent ?? 15,
    ...(options.maxDiskBytes === undefined ? {} : { maxDiskBytes: options.maxDiskBytes }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.isBusy === undefined ? {} : { isBusy: options.isBusy }),
    ...(options.isLocked === undefined ? {} : { isLocked: options.isLocked }),
    onError: () => undefined,
  })
}

const createWorkspace = (w: ReturnType<typeof wiring>, sessionId: string) =>
  w.createIsolatedWorkspace({
    sessionId,
    projectId: 'p1',
    projectPath: project,
  })

describe('session worktree lifecycle', () => {
  testSlow('maps workspace errors to clear RpcError codes', () => {
    const raw = new Error('raw')
    expect(workspaceErrorToRpcError(raw)).toBe(raw)
    expect(
      workspaceErrorToRpcError(
        new WorkspaceError(WorkspaceErrorCode.Limit, 'full', {
          maxConcurrent: 15,
          reason: 'limit',
        }),
      ),
    ).toMatchObject({ code: 'workspace.limit' })
    expect(
      workspaceErrorToRpcError(
        new WorkspaceError(WorkspaceErrorCode.Limit, 'disk', { reason: 'disk_quota' }),
      ),
    ).toMatchObject({ code: 'workspace.disk_quota' })
    expect(
      workspaceErrorToRpcError(
        new WorkspaceError(WorkspaceErrorCode.SnapshotMissing, 'missing', { sessionId: 's1' }),
      ),
    ).toMatchObject({ code: 'workspace.snapshot_missing' })
    expect(
      workspaceErrorToRpcError(
        new WorkspaceError(WorkspaceErrorCode.RestoreFailed, 'restore', { sessionId: 's1' }),
      ),
    ).toMatchObject({ code: 'workspace.restore_failed' })
    expect(
      workspaceErrorToRpcError(
        new WorkspaceError(WorkspaceErrorCode.Failed, 'failed', { field: 'x' }),
      ),
    ).toMatchObject({ code: 'workspace.failed' })
    expect(
      workspaceErrorToRpcError(
        new WorkspaceError(WorkspaceErrorCode.Invalid, 'invalid', { field: 'x' }),
      ),
    ).toMatchObject({ code: 'rpc.invalid_params' })
  })

  testSlow('leaves missing, normal and foreign workspace paths untouched', async () => {
    const w = wiring({ maxConcurrent: 1, now: () => 7 })
    clock += 10
    storage.sessions.create({
      sessionId: 'normal',
      projectId: 'p1',
      workspacePath: project,
      title: 'normal',
    })
    clock += 10
    storage.sessions.create({
      sessionId: 'foreign',
      projectId: 'p1',
      workspacePath: path.join(tmp, 'elsewhere'),
      title: 'foreign',
    })
    expect(w.ensureSessionWorkspace('normal')).toBeUndefined()
    expect(w.ensureSessionWorkspace('foreign')).toBeUndefined()
    expect(w.ensureSessionWorkspace('missing')).toBeUndefined()
  })

  testSlow(
    'maps unexpected restore errors and skips a session whose snapshot was reclaimed',
    async () => {
      const w = wiring({ maxConcurrent: 1 })
      addSession('s1')
      await createWorkspace(w, 's1')
      addSession('s2')
      await createWorkspace(w, 's2')
      vi.spyOn(fsp, 'readFile').mockRejectedValueOnce(
        Object.assign(new Error('EACCES'), { code: 'EACCES' }),
      )
      await expect(w.ensureSessionWorkspace('s1')).rejects.toMatchObject({
        code: 'workspace.restore_failed',
      })
    },
  )

  testSlow(
    'reclaims an idle session worktree with a snapshot and restores it on open',
    async () => {
      const w = wiring({ maxConcurrent: 1 })
      addSession('s1', { title: '保留标题' })
      const first = await createWorkspace(w, 's1')
      const extra = path.join(first.workspacePath, 'src', 'new.ts')
      fs.writeFileSync(extra, 'changed\n')

      addSession('s2')
      const second = await createWorkspace(w, 's2')

      expect(fs.existsSync(first.workspacePath)).toBe(false)
      expect(fs.existsSync(second.workspacePath)).toBe(true)
      const record = storage.sessions.get('s1')!
      expect(record.title).toBe('保留标题')
      expect(record.archived).toBe(false)
      expect(record.pinned).toBe(false)
      expect(record.workspaceReclaimed).toBe(true)
      expect(record.workspacePath).toBe(workspacePath('s1'))
      const commit = execFileSync(
        'git',
        ['--git-dir', projectGitDir(), 'rev-parse', '--verify', snapshotRef('s1')],
        { stdio: 'pipe' },
      )
        .toString()
        .trim()
      expect(commit).toMatch(/^[0-9a-f]{40}$/)

      await Promise.all([w.ensureSessionWorkspace('s1'), w.ensureSessionWorkspace('s1')])
      expect(fs.existsSync(workspacePath('s1'))).toBe(true)
      expect(fs.readFileSync(extra, 'utf8')).toBe('changed\n')
      expect(fs.readFileSync(path.join(workspacePath('s1'), 'src', 'a.ts'), 'utf8')).toBe(
        'export const a = 1\n',
      )
      expect(storage.sessions.get('s1')?.workspaceReclaimed).toBeUndefined()
      expect((await w.workspaces.list()).map((workspace) => workspace.runId).sort()).toEqual([
        's1',
        's2',
      ])
    },
  )

  testSlow('reclaims archived idle worktrees but never pinned, busy or locked ones', async () => {
    const busy = new Set(['busy'])
    const locked = new Set(['locked'])
    const w = wiring({
      maxConcurrent: 4,
      isBusy: (id) => busy.has(id),
      isLocked: (id) => locked.has(id),
    })
    addSession('pinned', { pinned: true })
    addSession('busy')
    addSession('locked')
    addSession('archived', { archived: true })
    for (const id of ['pinned', 'busy', 'locked', 'archived']) await createWorkspace(w, id)

    await createWorkspace(w, 'fresh')

    expect(fs.existsSync(workspacePath('archived'))).toBe(false)
    expect(fs.existsSync(workspacePath('pinned'))).toBe(true)
    expect(fs.existsSync(workspacePath('busy'))).toBe(true)
    expect(fs.existsSync(workspacePath('locked'))).toBe(true)
    expect(fs.existsSync(workspacePath('fresh'))).toBe(true)
    const archived = storage.sessions.get('archived')!
    expect(archived.archived).toBe(true)
    expect(archived.workspaceReclaimed).toBe(true)

    await expect(createWorkspace(w, 'extra')).rejects.toMatchObject({ code: 'workspace.limit' })
    await expect(createWorkspace(w, 'extra')).rejects.toBeInstanceOf(RpcError)
  })

  testSlow('rejects opening a reclaimed session when its snapshot is missing', async () => {
    const w = wiring({ maxConcurrent: 1 })
    addSession('s1')
    const first = await createWorkspace(w, 's1')
    addSession('s2')
    await createWorkspace(w, 's2')
    expect(fs.existsSync(first.workspacePath)).toBe(false)

    execFileSync('git', ['--git-dir', projectGitDir(), 'update-ref', '-d', snapshotRef('s1')], {
      stdio: 'pipe',
    })
    await expect(w.ensureSessionWorkspace('s1')).rejects.toMatchObject({
      code: 'workspace.snapshot_missing',
    })
    expect(storage.sessions.get('s1')?.workspacePath).toBe(workspacePath('s1'))
    expect(fs.existsSync(first.workspacePath)).toBe(false)
  })

  testSlow(
    'clears the snapshot ref and metadata when the session is permanently deleted',
    async () => {
      const w = wiring({ maxConcurrent: 1 })
      addSession('s1')
      await createWorkspace(w, 's1')
      addSession('s2')
      await createWorkspace(w, 's2')
      expect(fs.existsSync(workspacePath('s1'))).toBe(false)
      const metaFile = path.join(projectGitDir(), 'cairn-worktree-snapshots', 's1.json')
      expect(fs.existsSync(metaFile)).toBe(true)

      await w.deleteSessionWorkspace('s1')
      expect(() =>
        execFileSync(
          'git',
          ['--git-dir', projectGitDir(), 'rev-parse', '--verify', snapshotRef('s1')],
          {
            stdio: 'pipe',
          },
        ),
      ).toThrow()
      expect(fs.existsSync(metaFile)).toBe(false)

      await w.deleteSessionWorkspace('s2')
      expect(fs.existsSync(workspacePath('s2'))).toBe(false)
    },
  )

  testSlow('maps limit and disk quota failures to clear RpcError codes', async () => {
    const first = wiring({
      maxConcurrent: 1,
      isBusy: (id) => id === 'busy',
    })
    addSession('busy')
    await createWorkspace(first, 'busy')
    addSession('another')
    await expect(createWorkspace(first, 'another')).rejects.toMatchObject({
      code: 'workspace.limit',
    })

    const disk = wiring({ maxConcurrent: 5, maxDiskBytes: 1 })
    addSession('disk')
    await expect(createWorkspace(disk, 'disk')).rejects.toMatchObject({
      code: 'workspace.disk_quota',
    })
  })
})
