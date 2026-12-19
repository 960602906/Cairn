import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ChangeSetFileRecord, ChangeSetRecord } from '@cairn/storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sha256, type BlobStore } from './blob-store.js'
import { createChangeSetConflictState } from './change-set-conflict-state.js'
import { continueConflictMerge } from './change-set-resolve.js'
import { writeContent, writeToWorkspace } from './change-set-write.js'

let tmp: string
let project: string
let workspace: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-resolve-'))
  project = path.join(tmp, 'project')
  workspace = path.join(tmp, 'workspace')
  fs.mkdirSync(project, { recursive: true })
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(project, 'a.txt'), 'main\n')
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'resolved\n')
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('continueConflictMerge', () => {
  it('wraps unexpected write errors in changeset.failed', async () => {
    const conflicts = createChangeSetConflictState()
    conflicts.recordRead('s1', 'a.txt', sha256(Buffer.from('main\n')))
    const record = {
      changeSetId: 'cs1',
      sessionId: 's1',
      runId: 'r1',
      baseCommit: 'a'.repeat(40),
      gitDir: tmp,
      workspacePath: workspace,
      createdAt: 0,
    } as ChangeSetRecord
    const file = {
      changeSetId: 'cs1',
      path: 'a.txt',
      kind: 'modified',
      added: 1,
      removed: 1,
      binary: false,
      large: false,
      baseHash: sha256(Buffer.from('base\n')),
      contentHash: sha256(Buffer.from('child\n')),
      status: 'conflict',
    } as ChangeSetFileRecord

    await expect(
      continueConflictMerge({
        sessionId: 's1',
        record,
        file,
        targetPath: project,
        conflicts,
        checkpoints: { create: async () => ({ checkpointId: 'c1' }) },
        onMainChanged: () => {},
        writeResolved: async () => {
          throw new Error('disk full')
        },
      }),
    ).rejects.toMatchObject({ code: 'changeset.failed' })
    expect(fs.readFileSync(path.join(project, 'a.txt'), 'utf8')).toBe('main\n')
  })

  it('wraps a plain write error with an unknown cause', async () => {
    const spy = vi.spyOn(fsp, 'writeFile').mockRejectedValueOnce(new Error('disk full'))
    try {
      await expect(writeContent(project, 'a.txt', Buffer.from('new\n'))).rejects.toMatchObject({
        code: 'changeset.failed',
        params: { path: 'a.txt', cause: 'unknown' },
      })
    } finally {
      spy.mockRestore()
    }
    expect(fs.readFileSync(path.join(project, 'a.txt'), 'utf8')).toBe('main\n')
  })

  it('wraps a plain blob write error with an unknown cause', async () => {
    const spy = vi.spyOn(fsp, 'writeFile').mockRejectedValueOnce(new Error('disk full'))
    const blobs = { get: async () => Buffer.from('new\n') } as unknown as BlobStore
    const file = {
      changeSetId: 'cs1',
      path: 'a.txt',
      kind: 'added',
      added: 1,
      removed: 0,
      binary: false,
      large: false,
      contentHash: sha256(Buffer.from('new\n')),
      status: 'pending',
    } as ChangeSetFileRecord
    try {
      await expect(writeToWorkspace(project, file, blobs)).rejects.toMatchObject({
        code: 'changeset.failed',
        params: { path: 'a.txt', cause: 'unknown' },
      })
    } finally {
      spy.mockRestore()
    }
    expect(fs.readFileSync(path.join(project, 'a.txt'), 'utf8')).toBe('main\n')
  })
})
