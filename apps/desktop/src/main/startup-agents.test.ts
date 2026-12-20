import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_CODER } from '@cairn/core'
import type { AgentDraftFields, AgentDefinition } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { formatAgentMarkdown } from './services/agent-markdown.js'
import { createSessionEventService } from './services/event-service.js'
import {
  createStartupAgents,
  resolveSessionAgentWithProject,
  withProjectAgents,
} from './startup-agents.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-startup-agents-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const fields: AgentDraftFields = {
  name: { 'zh-CN': '评审员', 'en-US': 'Reviewer' },
  description: { 'zh-CN': '审查代码', 'en-US': 'Reviews code' },
  instructions: 'Review.',
  model: { mode: 'inherit' },
  tools: { allow: ['read'] },
  skills: { allow: ['*'] },
  permissions: 'read-only',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session'], write: 'never' },
}

function projectDefinition(over: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    ...BUILTIN_CODER,
    ...fields,
    ...over,
  }
}

describe('startup-agents（M13-05）', () => {
  it('merges trusted project agents into the delegation allowlist only when delegation is on', () => {
    const projects = { projectAgentIdsForSession: vi.fn(() => ['project:p1:reviewer']) }
    const base = projectDefinition({
      delegation: {
        enabled: true,
        allowedAgents: ['builtin.explorer', 'project:p1:reviewer'],
        maxDepth: 1,
        maxChildrenPerTurn: 2,
        maxParallel: 1,
        defaultWorkspace: 'auto',
        mergeReview: 'user',
      },
    })
    expect(withProjectAgents(base, projects, 's1').delegation?.allowedAgents).toEqual([
      'builtin.explorer',
      'project:p1:reviewer',
    ])

    const off = projectDefinition({
      delegation: {
        enabled: false,
        allowedAgents: [],
        maxDepth: 1,
        maxChildrenPerTurn: 2,
        maxParallel: 1,
        defaultWorkspace: 'auto',
        mergeReview: 'user',
      },
    })
    expect(withProjectAgents(off, projects, 's1')).toBe(off)
    expect(withProjectAgents(base, { projectAgentIdsForSession: () => [] }, 's1')).toBe(base)
  })

  it('resolves session agents with team overlay and project delegation candidates', () => {
    const definition = projectDefinition({
      delegation: {
        enabled: true,
        allowedAgents: ['builtin.explorer'],
        maxDepth: 1,
        maxChildrenPerTurn: 2,
        maxParallel: 1,
        defaultWorkspace: 'auto',
        mergeReview: 'user',
      },
    })
    const agents = {
      definition: vi.fn(() => definition),
      projectAgentIdsForSession: vi.fn(() => ['project:p1:reviewer']),
    }
    const teams = {
      applySessionTeam: vi.fn((_sessionId: string, value: AgentDefinition) => ({
        ...value,
        systemPromptOverlay: 'team',
      })),
    }
    const resolved = resolveSessionAgentWithProject(
      's1',
      { id: definition.id, version: 1 },
      agents,
      teams,
    )
    expect(teams.applySessionTeam).toHaveBeenCalledWith('s1', definition)
    expect(resolved?.delegation?.allowedAgents).toEqual(['builtin.explorer', 'project:p1:reviewer'])
    expect(
      resolveSessionAgentWithProject(
        's1',
        { id: 'missing', version: 1 },
        { ...agents, definition: () => undefined },
        teams,
      ),
    ).toBeUndefined()
  })

  it('wires workspace trust and safe mode into the created AgentService', () => {
    const workspace = tempDir()
    mkdirSync(path.join(workspace, '.cairn', 'agents'), { recursive: true })
    writeFileSync(
      path.join(workspace, '.cairn', 'agents', 'reviewer.md'),
      formatAgentMarkdown(fields),
    )
    const storage = createMemoryStorage({ now: () => 1_000 })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: workspace })
    storage.projects.update('p1', { trustState: 'trusted' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: workspace,
      title: 'S',
    })
    const events = createSessionEventService({ storage })
    const base = {
      storage,
      events,
      skills: { list: () => ({ skills: [] }), catalog: () => [] },
      mcp: { exposures: () => [] },
      models: { has: () => true },
    }
    const normal = createStartupAgents({ ...base, safeMode: false }).agents
    expect(normal.projectAgentIdsForSession('s1')).toEqual(['project:p1:reviewer'])

    const safe = createStartupAgents({ ...base, safeMode: true }).agents
    expect(safe.projectAgentIdsForSession('s1')).toEqual([])
  })
})
