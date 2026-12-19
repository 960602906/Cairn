import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectRecord } from '@cairn/storage'
import {
  createWorkspaceTrustService,
  effectiveProjectTrust,
  untrustedWorkspaceTrust,
} from './workspace-trust-service.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-trust-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function project(path: string, trustState: ProjectRecord['trustState']): ProjectRecord {
  return {
    projectId: 'p1',
    name: 'Demo',
    path,
    createdAt: 1,
    readAgentsMd: true,
    enableProjectSkills: true,
    trustState,
  }
}

function serviceWith(
  record: ProjectRecord,
  options: {
    safeMode?: boolean
    sessions?: ReadonlyMap<string, { sessionId: string; projectId: string; workspacePath: string }>
  } = {},
) {
  return createWorkspaceTrustService({
    storage: {
      projects: { get: (id: string) => (id === record.projectId ? record : undefined) },
      sessions: { get: (id: string) => options.sessions?.get(id) },
    } as never,
    safeMode: () => options.safeMode === true,
  })
}

describe('workspace trust service（M13-03）', () => {
  it('reports hooks and agents with blockedByTrust based on effective trust', () => {
    const dir = tempDir()
    mkdirSync(path.join(dir, '.cairn', 'agents', 'nested'), { recursive: true })
    writeFileSync(path.join(dir, '.cairn', 'hooks.json'), '{}')
    writeFileSync(path.join(dir, '.cairn', 'hooks.sh'), 'echo hi')
    writeFileSync(path.join(dir, '.cairn', 'other.json'), '{}')
    writeFileSync(path.join(dir, '.cairn', 'agents', 'reviewer.md'), 'Review')
    writeFileSync(path.join(dir, '.cairn', 'agents', 'notes.txt'), 'ignore')
    writeFileSync(path.join(dir, '.cairn', 'agents', 'nested', 'deep.md'), 'ignore')

    const trusted = serviceWith(project(dir, 'trusted')).configStatus({ projectId: 'p1' })
    expect(trusted).toEqual({
      projectId: 'p1',
      trustState: 'trusted',
      effectiveTrusted: true,
      safeMode: false,
      blockedByTrust: false,
      hooks: [
        { path: '.cairn/hooks.json', blockedByTrust: false },
        { path: '.cairn/hooks.sh', blockedByTrust: false },
      ],
      agents: [{ path: '.cairn/agents/reviewer.md', blockedByTrust: false }],
    })

    const unknown = serviceWith(project(dir, 'unknown')).configStatus({ projectId: 'p1' })
    expect(unknown).toMatchObject({
      trustState: 'unknown',
      effectiveTrusted: false,
      blockedByTrust: true,
      hooks: [
        { path: '.cairn/hooks.json', blockedByTrust: true },
        { path: '.cairn/hooks.sh', blockedByTrust: true },
      ],
      agents: [{ path: '.cairn/agents/reviewer.md', blockedByTrust: true }],
    })

    const revoked = serviceWith(project(dir, 'untrusted')).configStatus({ projectId: 'p1' })
    expect(revoked).toMatchObject({ effectiveTrusted: false, blockedByTrust: true })

    const safe = serviceWith(project(dir, 'trusted'), { safeMode: true }).configStatus({
      projectId: 'p1',
    })
    expect(safe).toMatchObject({
      trustState: 'trusted',
      effectiveTrusted: false,
      safeMode: true,
      blockedByTrust: true,
      hooks: [
        { path: '.cairn/hooks.json', blockedByTrust: true },
        { path: '.cairn/hooks.sh', blockedByTrust: true },
      ],
    })
  })

  it('inherits main-project trust for worktree sessions but scans the worktree workspace', () => {
    const main = tempDir()
    const worktree = tempDir()
    mkdirSync(path.join(main, '.cairn', 'agents'), { recursive: true })
    mkdirSync(path.join(worktree, '.cairn', 'agents'), { recursive: true })
    writeFileSync(path.join(main, '.cairn', 'hooks.json'), '{}')
    writeFileSync(path.join(main, '.cairn', 'agents', 'main.md'), 'main')
    writeFileSync(path.join(worktree, '.cairn', 'agents', 'worktree.md'), 'worktree')
    const sessions = new Map([
      ['s1', { sessionId: 's1', projectId: 'p1', workspacePath: worktree }],
      ['s2', { sessionId: 's2', projectId: 'p2', workspacePath: worktree }],
    ])
    const service = serviceWith(project(main, 'trusted'), { sessions })

    expect(service.configStatus({ projectId: 'p1', sessionId: 's1' })).toMatchObject({
      effectiveTrusted: true,
      blockedByTrust: false,
      hooks: [],
      agents: [{ path: '.cairn/agents/worktree.md', blockedByTrust: false }],
    })
    expect(service.configStatus({ projectId: 'p1' })).toMatchObject({
      hooks: [{ path: '.cairn/hooks.json', blockedByTrust: false }],
      agents: [{ path: '.cairn/agents/main.md', blockedByTrust: false }],
    })
    // 会话属于其他项目时不采用它的工作区路径。
    expect(service.configStatus({ projectId: 'p1', sessionId: 's2' })).toMatchObject({
      hooks: [{ path: '.cairn/hooks.json', blockedByTrust: false }],
      agents: [{ path: '.cairn/agents/main.md', blockedByTrust: false }],
    })
  })

  it('returns empty lists without .cairn, rejects missing projects and gates isTrusted', () => {
    const dir = tempDir()
    const service = serviceWith(project(dir, 'trusted'))
    expect(service.configStatus({ projectId: 'p1' })).toMatchObject({ hooks: [], agents: [] })
    expect(service.isTrusted({ projectId: 'p1' })).toBe(true)
    expect(() => service.configStatus({ projectId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'project.not_found' }),
    )
    expect(service.isTrusted({ projectId: 'missing' })).toBe(false)

    expect(serviceWith(project(dir, 'unknown')).isTrusted({ projectId: 'p1' })).toBe(false)
    expect(
      serviceWith(project(dir, 'trusted'), { safeMode: true }).isTrusted({ projectId: 'p1' }),
    ).toBe(false)
    expect(effectiveProjectTrust('trusted', false)).toBe(true)
    expect(effectiveProjectTrust('trusted', true)).toBe(false)
    expect(effectiveProjectTrust('untrusted', false)).toBe(false)
  })

  it('provides an untrusted fallback when no service is injected', () => {
    expect(untrustedWorkspaceTrust.isTrusted({ projectId: 'p1' })).toBe(false)
    expect(untrustedWorkspaceTrust.configStatus({ projectId: 'p1' })).toEqual({
      projectId: 'p1',
      trustState: 'unknown',
      effectiveTrusted: false,
      safeMode: true,
      blockedByTrust: true,
      hooks: [],
      agents: [],
    })
  })
})
