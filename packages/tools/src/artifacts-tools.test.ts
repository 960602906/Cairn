import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createAgentPathGuard,
  createPermissionEngine,
  planModeGuard,
  presetRules,
  type Logger,
  type ToolArtifactWrite,
  type ToolContext,
} from '@cairn/core'
import { listDirTool } from './list-dir.js'
import { createPathResolver } from './paths.js'
import { readFileTool } from './read-file.js'
import { createEditFileTool, createWriteFileTool } from './write-tools.js'

const noopLogger: Logger = {
  level: 'info',
  setLevel: () => undefined,
  isEnabled: () => false,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => noopLogger,
}

const tempDirs: string[] = []
function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('@artifacts virtual root & permission bypass', () => {
  it('writes, edits, reads, and lists @artifacts without touching workspace or recording workspace changes', async () => {
    const workspace = makeDir('cairn-ws-')
    const artifactsDir = path.join(makeDir('cairn-art-'), 's1')
    const recordChange = vi.fn(async () => undefined)
    const recordedArtifacts: ToolArtifactWrite[] = []

    const ctx: ToolContext = {
      workspaceRoot: workspace,
      toolCallId: 'tc1',
      signal: new AbortController().signal,
      resolvePath: createPathResolver(workspace, { artifactsDir }),
      checkpoints: { create: async () => undefined },
      maxOutputTokens: 4000,
      log: noopLogger,
      progress: () => undefined,
      recordChange,
      recordArtifact: async (art) => {
        recordedArtifacts.push(art)
      },
    }

    const writeTool = createWriteFileTool()
    const editTool = createEditFileTool()

    const norm = await writeTool.normalize!(
      { path: '@artifacts/notes.md', content: '# Hi\nLine 2' },
      ctx,
    )
    expect(norm.targets.paths).toEqual(['@artifacts/notes.md'])

    // Allowed without approval in ask, read-only, plan mode, and restricted agent pathPolicy
    for (const mode of ['ask', 'read-only'] as const) {
      const gate = createPermissionEngine({
        rules: () => presetRules(mode),
        guards: [planModeGuard(() => true), createAgentPathGuard({ write: ['**/*.test.ts'] })],
      })
      const decision = await gate.decide({
        toolCallId: 'tc1',
        definition: writeTool,
        input: norm.input,
        targets: norm.targets,
      })
      expect(decision).toEqual({ decision: 'allow' })
    }

    await writeTool.execute(norm.input, ctx)
    expect(existsSync(path.join(workspace, '@artifacts'))).toBe(false)
    expect(readFileSync(path.join(artifactsDir, 'notes.md'), 'utf8')).toBe('# Hi\nLine 2')
    expect(recordChange).not.toHaveBeenCalled()
    expect(recordedArtifacts).toHaveLength(1)
    expect(recordedArtifacts[0]).toMatchObject({
      path: 'notes.md',
      mimeType: 'text/markdown',
    })

    await editTool.execute(
      { path: '@artifacts/notes.md', oldText: 'Line 2', newText: 'Updated line' },
      ctx,
    )
    const readRes = await readFileTool.execute({ path: '@artifacts/notes.md' }, ctx)
    expect(readRes.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Updated line'),
    })

    const listRes = await listDirTool.execute({ path: '@artifacts' }, ctx)
    expect(listRes.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('notes.md'),
    })
  })

  it('scopes delegated sub-agent writes to runs/<runId> while keeping parent artifacts readable', async () => {
    const workspace = makeDir('cairn-ws-')
    const artifactsDir = path.join(makeDir('cairn-art-'), 's1')
    mkdirSync(artifactsDir, { recursive: true })
    writeFileSync(path.join(artifactsDir, 'plan.md'), '# Approved Plan\n')

    const childResolver = createPathResolver(workspace, {
      artifactsDir,
      artifactWriteSubdir: () => 'runs/r-child',
    })

    // Parent artifact is readable as readOnly
    const parentPlan = await childResolver('@artifacts/plan.md')
    expect(parentPlan).toMatchObject({
      ok: true,
      readOnly: true,
      path: { relative: '@artifacts/plan.md' },
    })

    // New child artifact lands under runs/r-child/
    const childNote = await childResolver('@artifacts/findings.md')
    expect(childNote).toMatchObject({
      ok: true,
      path: { relative: '@artifacts/runs/r-child/findings.md' },
    })
    expect((childNote as { readOnly?: boolean }).readOnly).toBeUndefined()

    // Escape attempt rejected
    const escape = await childResolver('@artifacts/../../outside.txt')
    expect(escape.ok).toBe(false)
  })
})
