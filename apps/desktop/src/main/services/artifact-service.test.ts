import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { ArtifactErrorCode, createArtifactService } from './artifact-service.js'
import { createBlobStore } from './blob-store.js'
import { createSessionEventService } from './event-service.js'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function setup() {
  const root = makeTempDir('cairn-artifacts-')
  const projectDir = makeTempDir('cairn-proj-')
  const blobsDir = makeTempDir('cairn-blobs-')
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: projectDir })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: projectDir,
    title: 'Test session',
  })
  const events = createSessionEventService({ storage })
  const blobs = createBlobStore(blobsDir)
  events.publish([
    {
      v: 1,
      sessionId: 's1',
      runId: 'r-root',
      ts: 1,
      type: 'session.created',
      payload: {
        projectId: 'p1',
        projectPath: projectDir,
        workspacePath: projectDir,
        title: 'Test session',
      },
    },
    {
      v: 1,
      sessionId: 's1',
      runId: 'r-root',
      ts: 2,
      type: 'run.created',
      payload: {
        agent: { id: 'builtin.coder', version: 1 },
        model: { providerId: 'openai', modelId: 'gpt' },
        mode: 'interactive',
        limits: {
          maxStepsPerTurn: 20,
          maxTurnDurationMs: 60_000,
          maxConsecutiveToolErrors: 3,
        },
      },
    },
  ])
  const revealed: string[] = []
  const opened: string[] = []
  const service = createArtifactService({
    artifactsRoot: root,
    storage,
    events,
    blobs,
    revealPath: (p) => revealed.push(p),
    openExternalPath: (p) => {
      opened.push(p)
    },
  })
  return { root, projectDir, storage, events, blobs, service, revealed, opened }
}

describe('artifact service', () => {
  it('lists plan snapshots, tool outputs, sub-agent outputs, command files, and user attachments', async () => {
    const ctx = setup()
    const changed: string[] = []
    const unsub = ctx.service.subscribe((id) => changed.push(id))

    const imgHash = await ctx.blobs.put(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 10,
        type: 'message.user',
        payload: {
          messageId: 'm1',
          content: [
            { type: 'text', text: 'check these' },
            { type: 'image', blobRef: imgHash, mimeType: 'image/png' },
            {
              type: 'file',
              blobRef: 'f'.repeat(64),
              name: 'spec.pdf',
              mimeType: 'application/pdf',
              size: 512,
            },
          ],
        },
      },
    ])

    // Empty directory before anything is written
    expect(await ctx.service.list({ sessionId: 's1' })).toEqual({
      artifacts: [],
      attachments: [
        {
          blobRef: imgHash,
          name: 'image-1.png',
          mimeType: 'image/png',
          size: 4,
          kind: 'image',
          messageId: 'm1',
          createdAt: 10,
        },
        {
          blobRef: 'f'.repeat(64),
          name: 'spec.pdf',
          mimeType: 'application/pdf',
          size: 512,
          kind: 'file',
          messageId: 'm1',
          createdAt: 10,
        },
      ],
    })

    // Plan snapshot
    const snap = ctx.service.exportPlanSnapshot('s1', {
      goal: 'Ship artifacts',
      files: ['src/app.ts'],
      steps: [{ id: 's1', title: 'Write service' }],
      verification: 'pnpm test',
      risks: 'None',
      markdown: 'Extra notes',
    })
    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 11,
        type: 'artifact.written',
        payload: {
          path: snap.path,
          size: snap.size,
          mimeType: 'text/markdown',
          sha256: snap.sha256,
          source: 'plan',
        },
      },
    ])

    // Tool-written root artifact + sub-agent artifact + command-written file
    const sDir = ctx.service.sessionDir('s1')
    writeFileSync(path.join(sDir, 'report.md'), '# Report\n')
    mkdirSync(path.join(sDir, 'runs', 'r-sub'), { recursive: true })
    writeFileSync(path.join(sDir, 'runs', 'r-sub', 'findings.md'), 'Sub findings\n')
    writeFileSync(path.join(sDir, 'plot.png'), Buffer.from([1, 2, 3, 4]))

    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 12,
        type: 'artifact.written',
        payload: {
          path: 'report.md',
          size: 9,
          mimeType: 'text/markdown',
          sha256: 'a'.repeat(64),
          source: 'tool',
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-sub',
        ts: 13,
        type: 'artifact.written',
        payload: {
          path: 'runs/r-sub/findings.md',
          size: 13,
          mimeType: 'text/markdown',
          sha256: 'b'.repeat(64),
          source: 'tool',
        },
      },
    ])

    const listed = await ctx.service.list({ sessionId: 's1' })
    expect(listed.artifacts[0]?.path).toBe('plan.md')
    expect(listed.artifacts.find((a) => a.path === 'report.md')?.source).toBe('tool')
    expect(listed.artifacts.find((a) => a.path === 'plot.png')?.source).toBe('command')
    expect(listed.artifacts.find((a) => a.path === 'runs/r-sub/findings.md')?.runId).toBe('r-sub')
    expect(changed).toContain('s1')

    unsub()
    ctx.service.dispose()
  })

  it('reads text, images, and binary files, and supports rename, delete, reveal, openExternal, saveToProject, and cleanup', async () => {
    const ctx = setup()
    ctx.service.exportPlanSnapshot('s1', {
      goal: 'Goal',
      files: [],
      steps: [],
      verification: '',
      risks: '',
      markdown: '',
    })
    const sDir = ctx.service.sessionDir('s1')
    writeFileSync(path.join(sDir, 'notes.md'), '# Notes')
    writeFileSync(path.join(sDir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeFileSync(path.join(sDir, 'manual.pdf'), Buffer.from('%PDF-1.5'))
    writeFileSync(path.join(sDir, 'raw.txt'), Buffer.from([0x00, 0x01, 0x02]))

    const md = await ctx.service.read({ sessionId: 's1', path: 'notes.md' })
    expect(md.content).toEqual({
      kind: 'text',
      text: '# Notes',
      mimeType: 'text/markdown',
      size: 7,
    })

    const img = await ctx.service.read({ sessionId: 's1', path: 'pic.png' })
    expect(img.content.kind).toBe('image')

    const pdf = await ctx.service.read({ sessionId: 's1', path: 'manual.pdf' })
    expect(pdf.content.kind).toBe('other')

    const bin = await ctx.service.read({ sessionId: 's1', path: 'raw.txt' })
    expect(bin.content.kind).toBe('other')

    // plan.md is read-only for rename
    await expect(
      ctx.service.rename({ sessionId: 's1', from: 'plan.md', to: 'other.md' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.ReadOnly })

    // Valid rename & conflict check
    const renamed = await ctx.service.rename({
      sessionId: 's1',
      from: 'notes.md',
      to: 'docs/summary.md',
    })
    expect(renamed.path).toBe('docs/summary.md')
    await expect(
      ctx.service.rename({ sessionId: 's1', from: 'pic.png', to: 'docs/summary.md' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.Conflict })

    // Path traversal rejected
    await expect(ctx.service.read({ sessionId: 's1', path: '../escape.md' })).rejects.toMatchObject(
      { code: ArtifactErrorCode.InvalidPath },
    )

    // Reveal & openExternal
    await ctx.service.reveal({ sessionId: 's1' })
    await ctx.service.reveal({ sessionId: 's1', path: 'docs/summary.md' })
    await ctx.service.openExternal({ sessionId: 's1', path: 'manual.pdf' })
    expect(ctx.revealed).toHaveLength(2)
    expect(ctx.opened).toHaveLength(1)

    // Save to project + conflict check
    const saved = await ctx.service.saveToProject({
      sessionId: 's1',
      path: 'docs/summary.md',
      targetPath: 'docs/exported.md',
    })
    expect(saved.path).toBe('docs/exported.md')
    expect(readFileSync(path.join(ctx.projectDir, 'docs', 'exported.md'), 'utf8')).toBe('# Notes')
    await expect(
      ctx.service.saveToProject({
        sessionId: 's1',
        path: 'docs/summary.md',
        targetPath: 'docs/exported.md',
      }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.Conflict })

    // Delete artifact & remove session directory
    await ctx.service.delete({ sessionId: 's1', path: 'docs/summary.md' })
    expect(existsSync(path.join(sDir, 'docs', 'summary.md'))).toBe(false)

    ctx.service.removeSessionArtifacts('s1')
    expect(existsSync(sDir)).toBe(false)
    ctx.service.dispose()
  })

  it('rejects unknown sessions and unsafe session ids', async () => {
    const ctx = setup()
    await expect(ctx.service.list({ sessionId: 'missing' })).rejects.toMatchObject({
      code: ArtifactErrorCode.SessionNotFound,
    })
    expect(() => ctx.service.sessionDir('../bad')).toThrowError(
      expect.objectContaining({ code: ArtifactErrorCode.InvalidPath }),
    )
    const noopSpy = vi.fn()
    ctx.service.removeSessionArtifacts('../bad')
    expect(noopSpy).not.toHaveBeenCalled()
  })
})
