import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentDraftFields } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { formatAgentMarkdown } from './agent-markdown.js'
import {
  createProjectAgentLoader,
  isProjectAgentId,
  parseProjectAgentId,
  PROJECT_AGENT_MAX_BYTES,
  projectAgentId,
  projectAgentSummary,
  syncProjectAgentSnapshot,
} from './agent-project-loader.js'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-project-agents-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const fields = (over: Partial<AgentDraftFields> = {}): AgentDraftFields => ({
  name: { 'zh-CN': '评审员', 'en-US': 'Reviewer' },
  description: { 'zh-CN': '审查代码', 'en-US': 'Reviews code' },
  instructions: 'Review the diff.',
  model: { mode: 'inherit' },
  tools: { allow: ['read'] },
  skills: { allow: ['*'] },
  permissions: 'read-only',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session'], write: 'never' },
  ...over,
})

function writeAgent(dir: string, name: string, over: Partial<AgentDraftFields> = {}): string {
  const agents = path.join(dir, '.cairn', 'agents')
  mkdirSync(agents, { recursive: true })
  const file = path.join(agents, name)
  writeFileSync(file, formatAgentMarkdown(fields(over)))
  return file
}

function trust(value: boolean): WorkspaceTrustCommands & { isTrusted: ReturnType<typeof vi.fn> } {
  return {
    isTrusted: vi.fn(() => value),
    configStatus: vi.fn() as never,
  }
}

function setup(
  options: { trusted?: boolean; workspacePath?: string; createSession?: boolean } = {},
) {
  const dir = options.workspacePath ?? tempDir()
  const storage = createMemoryStorage({ now: () => 1_000 })
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: dir })
  if (options.createSession !== false) {
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: dir,
      title: 'S',
    })
  }
  const workspaceTrust = trust(options.trusted ?? true)
  const loader = createProjectAgentLoader({ storage, workspaceTrust })
  return { dir, storage, workspaceTrust, loader }
}

describe('agent-project-loader：ID 与扫描（M13-05）', () => {
  it('builds and parses project-scoped agent ids', () => {
    expect(projectAgentId('p1', 'reviewer')).toBe('project:p1:reviewer')
    expect(isProjectAgentId('project:p1:reviewer')).toBe(true)
    expect(isProjectAgentId('user.reviewer')).toBe(false)
    expect(parseProjectAgentId('project:p1:reviewer')).toEqual({
      projectId: 'p1',
      slug: 'reviewer',
    })
    for (const invalid of [
      'user.x',
      'project:',
      'project:p1',
      'project::reviewer',
      'project:p1:',
    ]) {
      expect(parseProjectAgentId(invalid)).toBeUndefined()
      expect(isProjectAgentId(invalid)).toBe(invalid.startsWith('project:'))
    }
  })

  it('loads trusted project agents and reports source metadata', () => {
    const { dir, storage, loader } = setup()
    const file = writeAgent(dir, 'Reviewer.md')
    const entries = loader.listForSession('s1')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      agentId: 'project:p1:reviewer',
      projectId: 'p1',
      slug: 'reviewer',
      filePath: '.cairn/agents/Reviewer.md',
      shadowed: false,
      updatedAt: expect.any(Number),
    })
    expect(entries[0]!.hash).toHaveLength(64)
    expect(loader.findForSession('s1', 'project:p1:reviewer')?.filePath).toBe(
      '.cairn/agents/Reviewer.md',
    )
    expect(loader.findForSession('s1', 'project:p1:missing')).toBeUndefined()
    expect(loader.listForProject('p1')).toHaveLength(1)
    expect(loader.findForProject('p1', 'project:p1:reviewer')?.slug).toBe('reviewer')

    const definition = syncProjectAgentSnapshot(storage, entries[0]!, 2_000)
    expect(definition).toMatchObject({
      id: 'project:p1:reviewer',
      version: 1,
      source: 'project',
      status: 'published',
      createdAt: 2_000,
      updatedAt: 2_000,
    })
    const summary = projectAgentSummary(entries[0]!, definition)
    expect(summary).toMatchObject({
      agentId: 'project:p1:reviewer',
      source: 'project',
      projectId: 'p1',
      filePath: '.cairn/agents/Reviewer.md',
      version: 1,
      status: 'published',
      shadowed: false,
    })
    expect(file.startsWith(dir)).toBe(true)

    const styledFile = writeAgent(dir, 'styled.md', {
      icon: 'bot',
      color: 'agent-blue',
      model: { mode: 'fixed', primary: { providerId: 'openai', modelId: 'gpt' } },
    })
    const styledEntry = loader.listForSession('s1').find((entry) => entry.slug === 'styled')!
    const styledDefinition = syncProjectAgentSnapshot(storage, styledEntry, 2_000)
    expect(projectAgentSummary(styledEntry, styledDefinition)).toMatchObject({
      icon: 'bot',
      color: 'agent-blue',
      modelMode: 'fixed',
      model: { providerId: 'openai', modelId: 'gpt' },
    })
    expect(styledFile.endsWith('styled.md')).toBe(true)
  })

  it('requires effective trust, an existing session/project and an agents directory', () => {
    const { dir, loader, workspaceTrust } = setup({ trusted: false })
    writeAgent(dir, 'reviewer.md')
    expect(loader.listForSession('s1')).toEqual([])
    expect(loader.listForProject('p1')).toEqual([])
    expect(workspaceTrust.isTrusted).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 's1' })

    const noSession = setup({ createSession: false })
    writeAgent(noSession.dir, 'reviewer.md')
    expect(noSession.loader.listForSession('missing')).toEqual([])
    expect(noSession.loader.findForSession('missing', 'project:p1:reviewer')).toBeUndefined()

    const missingProject = createProjectAgentLoader({
      storage: { sessions: { get: () => undefined } } as never,
      workspaceTrust: trust(true),
    })
    expect(missingProject.listForProject('missing')).toEqual([])
    expect(missingProject.listForProject('p1')).toEqual([])

    const empty = setup()
    expect(empty.loader.listForSession('s1')).toEqual([])
    writeFileSync(path.join(empty.dir, '.cairn'), 'not a directory')
    expect(empty.loader.listForSession('s1')).toEqual([])

    const agentsIsFile = setup()
    mkdirSync(path.join(agentsIsFile.dir, '.cairn'), { recursive: true })
    writeFileSync(path.join(agentsIsFile.dir, '.cairn', 'agents'), 'not a directory')
    expect(agentsIsFile.loader.listForSession('s1')).toEqual([])
  })

  it('skips invalid, oversized, non-md and escaping or symlinked entries', () => {
    const { dir, loader } = setup()
    const agents = path.join(dir, '.cairn', 'agents')
    mkdirSync(agents, { recursive: true })
    writeFileSync(path.join(agents, 'notes.txt'), 'ignore')
    writeFileSync(path.join(agents, 'Bad Name.md'), formatAgentMarkdown(fields()))
    writeFileSync(path.join(agents, 'malformed.md'), 'no front matter')
    writeFileSync(path.join(agents, 'oversized.md'), 'x'.repeat(PROJECT_AGENT_MAX_BYTES + 1))
    const valid = writeAgent(dir, 'reviewer.md')
    expect(loader.listForSession('s1').map((entry) => entry.slug)).toEqual(['reviewer'])

    if (process.platform !== 'win32') {
      const outside = tempDir()
      const outsideFile = path.join(outside, 'secret.md')
      writeFileSync(outsideFile, formatAgentMarkdown(fields({ instructions: 'outside' })))
      symlinkSync(outsideFile, path.join(agents, 'escape.md'))
      symlinkSync(outside, path.join(agents, 'escape-dir'))
      expect(loader.listForSession('s1').map((entry) => entry.slug)).toEqual(['reviewer'])

      const linkedRoot = setup()
      const workspace = tempDir()
      const realCairn = path.join(tempDir(), 'cairn')
      mkdirSync(path.join(realCairn, 'agents'), { recursive: true })
      writeFileSync(path.join(realCairn, 'agents', 'reviewer.md'), formatAgentMarkdown(fields()))
      symlinkSync(realCairn, path.join(workspace, '.cairn'))
      linkedRoot.storage.sessions.create({
        sessionId: 's2',
        projectId: 'p1',
        workspacePath: workspace,
        title: 'S2',
      })
      expect(linkedRoot.loader.listForSession('s2')).toEqual([])

      const broken = path.join(agents, 'broken.md')
      symlinkSync(path.join(outside, 'missing.md'), broken)
      expect(loader.listForSession('s1').map((entry) => entry.slug)).toEqual(['reviewer'])

      const unreadable = writeAgent(dir, 'secret.md')
      chmodSync(unreadable, 0o000)
      try {
        if (process.getuid?.() !== 0) {
          expect(loader.listForSession('s1').map((entry) => entry.slug)).toEqual(['reviewer'])
        }
      } finally {
        chmodSync(unreadable, 0o600)
      }
    }
    expect(valid.endsWith('reviewer.md')).toBe(true)
  })

  it('caches scans by directory and file signatures and refreshes after edits', () => {
    const { dir, loader } = setup()
    const file = writeAgent(dir, 'reviewer.md')
    const first = loader.listForSession('s1')
    expect(loader.listForSession('s1')).toEqual(first)

    writeFileSync(file, formatAgentMarkdown(fields({ instructions: 'Changed.' })))
    const future = new Date(Date.now() + 5_000)
    utimesSync(file, future, future)
    const second = loader.listForSession('s1')
    expect(second[0]!.hash).not.toBe(first[0]!.hash)
    expect(second[0]!.fields.instructions).toBe('Changed.')

    const noDir = setup()
    expect(noDir.loader.listForSession('s1')).toEqual([])
  })

  it('creates a new immutable version only when content changes', () => {
    const { dir, storage, loader } = setup()
    writeAgent(dir, 'reviewer.md')
    const v1 = syncProjectAgentSnapshot(storage, loader.listForSession('s1')[0]!, 2_000)
    expect(v1.version).toBe(1)
    const same = syncProjectAgentSnapshot(storage, loader.listForSession('s1')[0]!, 3_000)
    expect(same.version).toBe(1)
    expect(storage.agents.versions('project:p1:reviewer')).toHaveLength(1)

    const file = writeAgent(dir, 'reviewer.md', { instructions: 'Second version.' })
    const future = new Date(Date.now() + 5_000)
    utimesSync(file, future, future)
    const v2 = syncProjectAgentSnapshot(storage, loader.listForSession('s1')[0]!, 4_000)
    expect(v2.version).toBe(2)
    expect(v2.createdAt).toBe(2_000)
    expect(v2.updatedAt).toBe(4_000)
    const versions = storage.agents.versions('project:p1:reviewer')
    expect(versions.map((item) => item.version)).toEqual([1, 2])
    expect(storage.agents.get('project:p1:reviewer')?.source).toBe('project')
  })
})
