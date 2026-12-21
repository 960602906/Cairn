import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openShadowRepo } from '@cairn/checkpoint'
import { createMemoryStorage } from '@cairn/storage'
import { afterEach, describe, expect, it } from 'vitest'
import { createHostCheckpoints } from '../../agent-host/checkpoints.js'
import { checkpointLocation } from './checkpoint-location.js'
import { createCheckpointService } from './checkpoint-service.js'
import { createSessionEventService } from './event-service.js'

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('secondary folder undo', () => {
  it('restores a modified file inside a folder without Git', async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-folder-undo-')))
    const main = join(dir, 'main')
    const folder = join(dir, 'folder')
    mkdirSync(main)
    mkdirSync(folder)
    writeFileSync(join(folder, 'note.txt'), 'before')
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P', path: main })
    storage.projectFolders.add('p1', folder)
    storage.sessions.create({ sessionId: 's1', projectId: 'p1', workspacePath: main, title: '' })
    const events = createSessionEventService({ storage })
    const root = join(dir, 'checkpoints')
    const location = checkpointLocation(root, storage, 's1')!
    const host = createHostCheckpoints({
      gitDir: location.gitDir,
      ref: location.ref,
      workTree: main,
      open: openShadowRepo,
      secondaryCheckpoints: () => location.secondary ?? [],
    })
    const created = await host.create('turn_start')
    expect(created?.roots?.[folder]).toBeDefined()
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 1,
        type: 'checkpoint.created',
        payload: {
          checkpointId: created!.id,
          reason: 'turn_start',
          ...(created!.roots ? { roots: created!.roots } : {}),
        },
      },
    ])

    writeFileSync(join(folder, 'note.txt'), 'after')
    const service = createCheckpointService({
      storage,
      events,
      location: (sessionId) => checkpointLocation(root, storage, sessionId),
      open: openShadowRepo,
      isBusy: () => false,
    })
    const plan = await service.restore({ sessionId: 's1', checkpointId: created!.id })
    expect(plan.files.map((file) => file.path)).toContain(
      `@folder/${encodeURIComponent(folder)}/note.txt`,
    )
    expect(readFileSync(join(folder, 'note.txt'), 'utf8')).toBe('before')
  })
})
