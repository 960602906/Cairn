import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openShadowRepo } from '@cairn/checkpoint'
import {
  createSessionIsolatedWorkspace,
  createSessionWorktreeWiring,
  keepSessionWorktree,
} from './session-worktree.js'

describe('session-worktree', () => {
  it('keepSessionWorktree keeps only session-owned worktrees for live sessions', () => {
    const keep = keepSessionWorktree({
      sessions: {
        get: (id: string) => (id === 's1' ? ({ sessionId: 's1' } as never) : undefined),
      } as never,
    })
    expect(keep({ sessionId: 's1', runId: 's1' } as never)).toBe(true)
    expect(keep({ sessionId: 's1', runId: 'r-child' } as never)).toBe(false)
    expect(keep({ sessionId: 's2', runId: 's2' } as never)).toBe(false)
  })

  it('creates an isolated worktree via shadow repo and wires checkpoint helpers', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-sw-'))
    try {
      const project = path.join(tmp, 'proj')
      const checkpointsRoot = path.join(tmp, 'checkpoints')
      const worktreesRoot = path.join(tmp, 'worktrees')
      fs.mkdirSync(project, { recursive: true })
      fs.writeFileSync(path.join(project, 'a.txt'), 'hello\n')

      const createCheckpoint = vi.fn(async () => ({ checkpointId: 'c1' }))
      const onError = vi.fn()
      const wiring = createSessionWorktreeWiring({
        worktreesRoot,
        checkpointsRoot,
        storage: { sessions: { get: () => ({ sessionId: 's1' }) } as never },
        checkpoints: { create: createCheckpoint },
        gitOptions: { gitBinary: 'git', gitEnv: { GIT_AUTHOR_NAME: 'test' } },
        onError,
      })

      await wiring.createCheckpoint('s1')
      await wiring.createCheckpoint('s1', '/custom')
      expect(createCheckpoint).toHaveBeenNthCalledWith(1, { sessionId: 's1' })
      expect(createCheckpoint).toHaveBeenNthCalledWith(2, { sessionId: 's1', workTree: '/custom' })

      const created = await wiring.createIsolatedWorkspace({
        sessionId: 's1',
        projectId: 'p1',
        projectPath: project,
      })
      expect(fs.existsSync(path.join(created.workspacePath, 'a.txt'))).toBe(true)

      const minimal = createSessionWorktreeWiring({
        worktreesRoot,
        checkpointsRoot,
        storage: { sessions: { get: () => undefined } as never },
        checkpoints: { create: createCheckpoint },
      })
      expect(minimal.workspaces).toBeDefined()

      const direct = await createSessionIsolatedWorkspace({
        checkpointsRoot,
        workspaces: wiring.workspaces,
        sessionId: 's2',
        projectId: 'p1',
        projectPath: project,
      })
      expect(fs.existsSync(path.join(direct.workspacePath, 'a.txt'))).toBe(true)
      expect(openShadowRepo).toBeDefined()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 20_000)
})
