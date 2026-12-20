import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentDraftFields, AgentDraftInput } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { formatAgentMarkdown } from './agent-markdown.js'
import { createAgentService } from './agent-service.js'
import { createSessionEventService } from './event-service.js'
import { createWorkspaceTrustService } from './workspace-trust-service.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-agent-project-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const projectFields = (over: Partial<AgentDraftFields> = {}): AgentDraftFields => ({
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

function writeAgent(
  workspace: string,
  name = 'Reviewer.md',
  over: Partial<AgentDraftFields> = {},
): string {
  mkdirSync(path.join(workspace, '.cairn', 'agents'), { recursive: true })
  const file = path.join(workspace, '.cairn', 'agents', name)
  writeFileSync(file, formatAgentMarkdown(projectFields(over)))
  return file
}

function setup(options: { trusted?: boolean; safeMode?: boolean } = {}) {
  let clock = 1_000
  let safeMode = options.safeMode === true
  const workspace = tempDir()
  const other = tempDir()
  const storage = createMemoryStorage({ now: () => clock })
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: workspace })
  storage.projects.update('p1', {
    trustState: options.trusted === false ? 'unknown' : 'trusted',
  })
  storage.projects.create({ projectId: 'p2', name: 'Other', path: other })
  storage.projects.update('p2', { trustState: 'trusted' })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: workspace,
    title: 'S',
  })
  storage.sessions.create({
    sessionId: 's2',
    projectId: 'p2',
    workspacePath: other,
    title: 'S2',
  })
  const events = createSessionEventService({ storage })
  const workspaceTrust = createWorkspaceTrustService({
    storage,
    safeMode: () => safeMode,
  })
  const service = createAgentService({
    storage,
    events,
    skills: { list: () => ({ skills: [] }), catalog: () => [] },
    mcp: { exposures: () => [] },
    models: { has: () => true },
    workspaceTrust,
    now: () => clock,
  })
  return {
    workspace,
    other,
    storage,
    service,
    setClock: (value: number) => (clock = value),
    setSafeMode: (value: boolean) => (safeMode = value),
  }
}

const id = 'project:p1:reviewer'

describe('agent-service：项目级 Agent（M13-05）', () => {
  it('lists trusted project agents by session and project, and hides them when untrusted', () => {
    const { workspace, service, storage, setSafeMode } = setup()
    writeAgent(workspace)

    const listed = service.list({ sessionId: 's1' }).agents
    expect(listed.find((agent) => agent.agentId === id)).toMatchObject({
      source: 'project',
      status: 'published',
      version: 1,
      projectId: 'p1',
      filePath: '.cairn/agents/Reviewer.md',
      shadowed: false,
    })
    expect(
      service.list({ sessionId: 's1', source: 'project' }).agents.map((a) => a.agentId),
    ).toEqual([id])
    expect(service.list({}).agents.some((agent) => agent.agentId === id)).toBe(false)
    expect(
      service.list({ projectId: 'p1', source: 'project' }).agents.map((agent) => agent.agentId),
    ).toEqual([id])
    expect(service.list({ projectId: 'missing' }).agents.some((a) => a.agentId === id)).toBe(false)
    expect(service.list({ sessionId: 's2' }).agents.some((agent) => agent.agentId === id)).toBe(
      false,
    )

    setSafeMode(true)
    expect(service.list({ sessionId: 's1', source: 'project' }).agents).toEqual([])
    expect(service.projectAgentIdsForSession('s1')).toEqual([])
    setSafeMode(false)

    storage.projects.update('p1', { trustState: 'untrusted' })
    expect(service.list({ sessionId: 's1', source: 'project' }).agents).toEqual([])
    expect(service.projectAgentIdsForSession('s1')).toEqual([])
  })

  it('reports detail metadata and protects project agents from mutation', () => {
    const { workspace, service } = setup()
    writeAgent(workspace)
    const detail = service.get({ agentId: id })
    expect(detail).toMatchObject({
      agentId: id,
      source: 'project',
      archived: false,
      projectId: 'p1',
      filePath: '.cairn/agents/Reviewer.md',
      shadowed: false,
    })
    expect(detail.published).toMatchObject({ id, version: 1, source: 'project' })
    expect(detail.validation.ok).toBe(true)

    const draftInput: AgentDraftInput = {
      ...projectFields(),
      id,
      instructions: 'Try to edit.',
    }
    expect(() => service.saveDraft({ definition: draftInput })).toThrow(
      expect.objectContaining({ code: 'agent.readonly' }),
    )
    expect(() => service.updateFromInput({ agentId: id, instructions: 'Try to edit.' })).toThrow(
      expect.objectContaining({ code: 'agent.readonly' }),
    )
    expect(() => service.publish({ agentId: id })).toThrow(
      expect.objectContaining({ code: 'agent.readonly' }),
    )
    expect(() => service.archive({ agentId: id })).toThrow(
      expect.objectContaining({ code: 'agent.readonly' }),
    )
    expect(() => service.unarchive({ agentId: id })).toThrow(
      expect.objectContaining({ code: 'agent.readonly' }),
    )
    expect(() => service.delete({ agentId: id })).toThrow(
      expect.objectContaining({ code: 'agent.readonly' }),
    )

    const duplicate = service.duplicate({ agentId: id })
    expect(duplicate.agentId).not.toBe(id)
    expect(duplicate.source).toBe('user')
    expect(service.export({ agentId: id }).markdown).toContain('Review the diff.')
    expect(service.versions({ agentId: id }).versions.map((item) => item.version)).toEqual([1])
  })

  it('resolves definitions per session and keeps history after the source file is deleted', () => {
    const { workspace, service, setClock } = setup()
    const file = writeAgent(workspace)
    const first = service.definitionForSession(id, 's1')
    expect(first).toMatchObject({ id, version: 1, instructions: 'Review the diff.' })
    expect(service.definitionForSession(id, 's2')).toBeUndefined()
    expect(service.definitionForSession('project:p1', 's1')).toBeUndefined()
    expect(service.definitionForSession('project:missing:x', 's1')).toBeUndefined()
    expect(service.projectAgentIdsForSession('s1')).toEqual([id])

    setClock(2_000)
    writeAgent(workspace, 'Reviewer.md', { instructions: 'Second version.' })
    const future = new Date(Date.now() + 5_000)
    utimesSync(file, future, future)
    const second = service.definitionForSession(id, 's1')
    expect(second).toMatchObject({ id, version: 2, instructions: 'Second version.' })

    rmSync(file)
    expect(service.definitionForSession(id, 's1')).toBeUndefined()
    expect(service.definition({ id, version: 1 })).toMatchObject({
      id,
      version: 1,
      instructions: 'Review the diff.',
    })
    expect(service.definition({ id, version: 2 })).toMatchObject({
      id,
      version: 2,
      instructions: 'Second version.',
    })
    expect(service.get({ agentId: id, version: 1 }).published?.instructions).toBe(
      'Review the diff.',
    )
  })

  it('tightens permissions instead of widening global rules', () => {
    const { workspace, service } = setup()
    writeAgent(workspace, 'Auto.md', { permissions: 'auto' })
    const autoId = 'project:p1:auto'
    service.definitionForSession(autoId, 's1')
    const autoRules = service.permissionRulesFor({ id: autoId, version: 1 }, [])
    expect(autoRules.every((rule) => rule.effect !== 'allow')).toBe(true)

    writeAgent(workspace, 'Readonly.md', { permissions: 'read-only' })
    const readId = 'project:p1:readonly'
    const def = service.definitionForSession(readId, 's1')
    const readRules = service.permissionRulesFor({ id: readId, version: def!.version }, [])
    expect(readRules.length).toBeGreaterThan(0)
    expect(readRules.every((rule) => rule.effect !== 'allow')).toBe(true)
  })

  it('reports agent existence only for loadable or already snapshotted project agents', () => {
    const { workspace, service } = setup({ trusted: false })
    writeAgent(workspace, 'Hidden.md')
    const hiddenId = 'project:p1:hidden'
    expect(service.agentExists(hiddenId)).toBe(false)
    expect(service.definitionForSession(hiddenId, 's1')).toBeUndefined()
    expect(service.definition({ id: hiddenId, version: 1 })).toBeUndefined()
    expect(() => service.get({ agentId: 'project:p1' })).toThrow(
      expect.objectContaining({ code: 'agent.not_found' }),
    )
  })
})
