import { createSessionView, encodeSessionView, reduceSessionEvents } from '@cairn/core'
import { describe, expect, it, vi } from 'vitest'
import {
  RpcError,
  type AgentDraftInput,
  type EventEnvelope,
  type SessionSummary,
} from '@cairn/protocol'
import type { MainApi } from './api.js'
import { readComposerDraft, sessionDraftKey, writeComposerDraft } from './composer-drafts.js'
import { ACTIVITY_REFRESH_COALESCE_MS, createSessionStore, inspectionKey } from './session-store.js'

type Handler = (params: never) => unknown

function fakeApi(handlers: Record<string, Handler> = {}) {
  const listeners = new Set<(data: { sessionId: string; events: EventEnvelope[] }) => void>()
  const channels = new Map<string, Set<(data: never) => void>>()
  const calls: [string, unknown][] = []
  const api = {
    ready: () => Promise.resolve(),
    request: vi.fn(async (method: string, params: unknown) => {
      calls.push([method, params])
      const handler = handlers[method]
      if (handler) return handler(params as never)
      if (method === 'session.list') return { sessions: [] }
      return {}
    }),
    on: (
      name: string,
      listener: (data: { sessionId: string; events: EventEnvelope[] }) => void,
    ) => {
      if (name === 'session.events') {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
      const set = channels.get(name) ?? new Set()
      set.add(listener as unknown as (data: never) => void)
      channels.set(name, set)
      return () => {
        set.delete(listener as unknown as (data: never) => void)
      }
    },
  } as unknown as MainApi
  const emit = (sessionId: string, events: EventEnvelope[]) =>
    listeners.forEach((l) => l({ sessionId, events }))
  const emitChannel = (name: string, data: unknown) =>
    channels.get(name)?.forEach((listener) => listener(data as never))
  return { api, calls, emit, emitChannel, listeners, channels }
}

describe('agent actions in session store', () => {
  it('manages agents, drafts, publications, and recent list', async () => {
    const calls: { method: string; params: unknown }[] = []
    const fakeApi = {
      request: async (method: string, params: unknown) => {
        calls.push({ method, params })
        if (method === 'agent.list') {
          return {
            agents: [
              {
                agentId: 'builtin.coder',
                source: 'builtin',
                version: 1,
                status: 'published',
                hasDraft: false,
                archived: false,
                name: { 'zh-CN': '编程助手' },
                description: { 'zh-CN': '写代码' },
                modelMode: 'inherit',
              },
            ],
          }
        }
        if (method === 'agent.get') {
          return { agentId: 'agent.1', source: 'user', archived: false }
        }
        if (method === 'agent.saveDraft') {
          return {
            agentId: 'agent.1',
            source: 'user',
            archived: false,
            draft: { name: { 'zh-CN': '新助手' } },
          }
        }
        if (method === 'agent.publish') {
          return { agentId: 'agent.1', source: 'user', archived: false, published: { version: 1 } }
        }
        if (method === 'agent.duplicate') {
          return { agentId: 'agent.2', source: 'user', archived: false }
        }
        if (method === 'agent.archive') {
          return { agentId: 'agent.1', source: 'user', archived: true }
        }
        if (method === 'agent.unarchive') {
          return { agentId: 'agent.1', source: 'user', archived: false }
        }
        if (method === 'agent.delete') {
          return {}
        }
        if (method === 'agent.versions') {
          return {
            versions: [
              {
                version: 1,
                publishedAt: 1000,
                name: { 'zh-CN': '编程助手' },
                description: {},
                instructionsBytes: 4,
                usedBySessions: 0,
              },
            ],
          }
        }
        if (method === 'agent.diff') {
          return { fields: [], instructions: { from: 'Run', to: 'Run' } }
        }
        if (method === 'agent.export') {
          return { markdown: '# Agent' }
        }
        if (method === 'agent.import') {
          return { agentId: 'agent.3', source: 'imported', archived: false }
        }
        if (method === 'agent.effectiveConfig') {
          return {
            agentId: 'agent.1',
            source: 'published',
            version: 1,
            systemPrompt: 'Run',
            tools: [],
            skills: [],
            permissionRules: [],
            budget: {
              contextWindow: 128000,
              reserveOutputTokens: 1000,
              systemPromptTokens: 10,
              skillsTokens: 0,
              toolsTokens: 0,
              historyTokens: 0,
            },
          }
        }
        if (method === 'session.setAgent') {
          return {}
        }
        return undefined
      },
      on: () => () => {},
    }

    const { createSessionStore, readRecentAgents } = await import('./session-store.js')
    const store = createSessionStore(fakeApi as unknown as MainApi)

    // Refresh agents
    const agents = await store.getState().refreshAgents()
    expect(agents?.length).toBe(1)
    expect(store.getState().agents[0]?.agentId).toBe('builtin.coder')

    // Get agent
    const detail = await store.getState().getAgent('agent.1')
    expect(detail?.agentId).toBe('agent.1')

    // Save draft
    const saved = await store
      .getState()
      .saveAgentDraft({ id: 'agent.1', instructions: 'Hello' } as unknown as AgentDraftInput)
    expect(saved?.draft?.name['zh-CN']).toBe('新助手')

    // Publish
    const pub = await store.getState().publishAgent('agent.1')
    expect(pub?.published?.version).toBe(1)

    // Duplicate
    const dup = await store.getState().duplicateAgent('builtin.coder')
    expect(dup?.agentId).toBe('agent.2')

    // Archive & Unarchive
    const arc = await store.getState().archiveAgent('agent.1')
    expect(arc?.archived).toBe(true)
    const unarc = await store.getState().unarchiveAgent('agent.1')
    expect(unarc?.archived).toBe(false)

    // Delete
    const del = await store.getState().deleteAgent('agent.1')
    expect(del).toBe(true)

    // Versions & Diff
    const vers = await store.getState().agentVersions('agent.1')
    expect(vers?.length).toBe(1)
    const diff = await store.getState().agentDiff('agent.1', 'draft', 1)
    expect(diff?.instructions.from).toBe(diff?.instructions.to)

    // Export & Import
    const exp = await store.getState().exportAgent('agent.1')
    expect(exp).toBe('# Agent')
    const imp = await store.getState().importAgent('# Draft')
    expect(imp?.agentId).toBe('agent.3')

    // Effective config
    const eff = await store.getState().agentEffectiveConfig('agent.1')
    expect(eff?.budget.contextWindow).toBe(128000)

    // Set session agent updates recent list
    const setOk = await store
      .getState()
      .setSessionAgent('session-1', { id: 'agent.custom', version: 1 })
    expect(setOk).toBe(true)
    expect(store.getState().recentAgents).toContain('agent.custom')

    // readRecentAgents fallback
    const mockStorage = {
      getItem: (key: string) =>
        key === 'cairn.recentAgents' ? JSON.stringify(['a1', 'a2']) : null,
    }
    expect(readRecentAgents(mockStorage as Pick<Storage, 'getItem'>)).toEqual(['a1', 'a2'])
    expect(readRecentAgents({ getItem: () => 'invalid-json' } as Pick<Storage, 'getItem'>)).toEqual(
      [],
    )
    expect(readRecentAgents({ getItem: () => null } as Pick<Storage, 'getItem'>)).toEqual([])
    expect(readRecentAgents({ getItem: () => '123' } as Pick<Storage, 'getItem'>)).toEqual([])
  })

  it('merges projects.changed into the project list', async () => {
    const untrusted = {
      projectId: 'p1',
      name: 'demo',
      path: '/demo',
      createdAt: 1,
      trustState: 'unknown' as const,
    }
    const trusted = { ...untrusted, trustState: 'trusted' as const }
    const { api, emitChannel } = fakeApi({})
    const store = createSessionStore(api)
    store.setState({ projects: [untrusted] })
    emitChannel('projects.changed', { project: trusted })
    expect(store.getState().projects[0]?.trustState).toBe('trusted')
  })

  it('refreshes agents when agents.changed arrives', async () => {
    const { api, calls, emitChannel } = fakeApi({
      'agent.list': () => ({ agents: [] }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshAgents({ includeArchived: true })
    const before = calls.filter(([method]) => method === 'agent.list').length
    emitChannel('agents.changed', {})
    await vi.waitFor(() =>
      expect(calls.filter(([method]) => method === 'agent.list')).toHaveLength(before + 1),
    )
  })
})

describe('goal actions in session store', () => {
  it('sets, pauses, resumes and clears goals through IPC', async () => {
    const { api, calls } = fakeApi({
      'goal.set': () => ({ goalId: 'g1', messageId: 'm1' }),
      'goal.pause': () => ({}),
      'goal.resume': () => ({}),
      'goal.clear': () => ({}),
    })
    const store = createSessionStore(api)
    await expect(store.getState().setGoal('s1', '测试全部通过')).resolves.toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(['goal.set', { sessionId: 's1', condition: '测试全部通过' }])
    await expect(store.getState().pauseGoal('s1')).resolves.toEqual({ ok: true })
    await expect(store.getState().resumeGoal('s1')).resolves.toEqual({ ok: true })
    await expect(store.getState().clearGoal('s1')).resolves.toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(['goal.clear', { sessionId: 's1' }])
  })

  it('invokes GitHub PR and Issue IPC methods through catalog slice', async () => {
    const { api, calls } = fakeApi({
      'github.status': () => ({ available: true, authenticated: true }),
      'github.pr.current': () => ({ commitsAhead: 1 }),
      'github.pr.draft': () => ({ title: 'T', body: 'B', baseRef: 'main', generatedBy: 'ai' }),
      'github.pr.create': () => ({ number: 1, url: 'https://github.com/a/b/pull/1' }),
      'github.item.get': () => ({
        kind: 'issue',
        number: 1,
        title: 'I',
        state: 'OPEN',
        author: 'u',
        url: 'https://github.com/a/b/issues/1',
        body: '',
        labels: [],
        comments: [],
      }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().getGithubStatus('s1')).resolves.toEqual({
      available: true,
      authenticated: true,
    })
    await expect(store.getState().getCurrentGithubPr('s1')).resolves.toEqual({ commitsAhead: 1 })
    await expect(store.getState().draftGithubPr('s1')).resolves.toMatchObject({ title: 'T' })
    await expect(store.getState().draftGithubPr('s1', 'develop')).resolves.toMatchObject({
      title: 'T',
    })
    expect(calls.at(-1)).toEqual(['github.pr.draft', { sessionId: 's1', baseRef: 'develop' }])
    await expect(
      store.getState().createGithubPr({ sessionId: 's1', title: 'T', body: 'B', pushBranch: true }),
    ).resolves.toEqual({ number: 1, url: 'https://github.com/a/b/pull/1' })
    await expect(store.getState().fetchGithubItem('s1', '#1')).resolves.toMatchObject({ number: 1 })
  })

  it('returns the error code without writing a global error', async () => {
    const { api } = fakeApi({
      'goal.set': () => {
        throw new RpcError('goal.exists')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().setGoal('s1', 'x')).resolves.toEqual({
      ok: false,
      code: 'goal.exists',
    })
    expect(store.getState().error).toBeUndefined()
    expect(store.getState().awaitingTurn.s1).toBeUndefined()
  })

  it('clears awaiting when resume returns no turn (already active or budget exhausted)', async () => {
    const { api } = fakeApi({
      'goal.resume': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().resumeGoal('s1')
    expect(store.getState().awaitingTurn.s1).toBeUndefined()
  })

  it('keeps awaiting when resume returns a new turn', async () => {
    const { api } = fakeApi({
      'goal.resume': () => ({ messageId: 'm1' }),
    })
    const store = createSessionStore(api)
    await store.getState().resumeGoal('s1')
    expect(store.getState().awaitingTurn.s1).toBe(true)
  })

  it('returns error codes for pause, resume and clear failures', async () => {
    const { api } = fakeApi({
      'goal.pause': () => {
        throw new RpcError('goal.not_found')
      },
      'goal.resume': () => {
        throw new RpcError('goal.not_found')
      },
      'goal.clear': () => {
        throw new RpcError('goal.not_found')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().pauseGoal('s1')).resolves.toEqual({
      ok: false,
      code: 'goal.not_found',
    })
    await expect(store.getState().resumeGoal('s1')).resolves.toEqual({
      ok: false,
      code: 'goal.not_found',
    })
    await expect(store.getState().clearGoal('s1')).resolves.toEqual({
      ok: false,
      code: 'goal.not_found',
    })
  })
})

describe('run inspector in session store', () => {
  it('loads an inspection on demand and caches it by session and run', async () => {
    const result = {
      tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
      snapshots: [],
      settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
    }
    const { api, calls } = fakeApi({ 'run.inspect': () => result })
    const store = createSessionStore(api)
    expect(await store.getState().inspectRun('s1')).toBe(result)
    expect(calls.at(-1)).toEqual(['run.inspect', { sessionId: 's1' }])
    expect(store.getState().inspections[inspectionKey('s1')]).toEqual({
      loading: false,
      result,
      error: undefined,
    })
    await store.getState().inspectRun('s1', 'child')
    expect(calls.at(-1)).toEqual(['run.inspect', { sessionId: 's1', runId: 'child' }])
  })

  it('stores inspector errors without replacing a previous result', async () => {
    let fail = false
    const result = {
      tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
      snapshots: [],
      settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
    }
    const { api } = fakeApi({
      'run.inspect': () => {
        if (fail) throw new RpcError('run.not_found')
        return result
      },
    })
    const store = createSessionStore(api)
    await store.getState().inspectRun('s1')
    fail = true
    expect(await store.getState().inspectRun('s1')).toBeUndefined()
    expect(store.getState().inspections[inspectionKey('s1')]).toMatchObject({
      loading: false,
      result,
      error: { code: 'run.not_found' },
    })
    expect(store.getState().error).toBeUndefined()
  })
})

const summary = (sessionId: string, status: SessionSummary['status'] = 'idle'): SessionSummary => ({
  sessionId,
  title: sessionId,
  projectPath: '/work',
  status,
  createdAt: 1,
  updatedAt: 1,
})

const ev = (
  sessionId: string,
  seq: number,
  type: string,
  payload: object,
  header: object = {},
): EventEnvelope =>
  ({ v: 1, sessionId, runId: 'r1', ts: seq, seq, type, payload, ...header }) as EventEnvelope

const created = (sessionId: string) =>
  ev(sessionId, 1, 'session.created', {
    projectId: 'p1',
    projectPath: '/work',
    workspacePath: '/work',
    title: '',
  })
const user = (sessionId: string, seq: number, text: string) =>
  ev(sessionId, seq, 'message.user', { messageId: `m${seq}`, content: [{ type: 'text', text }] })
const thinking = (sessionId: string, seq: number) => [
  ev(sessionId, seq, 'run.created', {
    agent: { id: 'a', version: 1 },
    model: { providerId: 'p', modelId: 'm' },
    mode: 'interactive',
    limits: { maxStepsPerTurn: 1, maxTurnDurationMs: 1, maxConsecutiveToolErrors: 1 },
  }),
  ev(sessionId, seq + 1, 'run.state.changed', { from: 'idle', to: 'thinking' }),
]

describe('session list', () => {
  it('loads sessions and records failures as error codes', async () => {
    let fail: unknown
    const { api } = fakeApi({
      'session.list': () => {
        if (fail) throw fail
        return { sessions: [summary('s1'), summary('s2')] }
      },
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    expect(store.getState().sessions.map((s) => s.sessionId)).toEqual(['s1', 's2'])

    fail = new RpcError('rpc.timeout', { timeoutMs: 1 })
    await store.getState().refreshSessions()
    expect(store.getState().error).toEqual({ code: 'rpc.timeout', params: { timeoutMs: 1 } })
    expect(store.getState().sessions).toHaveLength(2)
    store.getState().clearError()
    expect(store.getState().error).toBeUndefined()

    fail = new Error('boom')
    await store.getState().refreshSessions()
    expect(store.getState().error).toEqual({ code: 'unknown' })
  })

  it('creates a session, refreshes the list and selects it', async () => {
    const { api, calls } = fakeApi({
      'session.create': () => ({ sessionId: 's1' }),
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().createSession('/work', 'Demo')).resolves.toBe('s1')
    await store.getState().createSession('/work')
    await expect(store.getState().createSession('/work', 'Iso', { worktree: true })).resolves.toBe(
      's1',
    )
    expect(calls.filter(([m]) => m === 'session.create').map(([, p]) => p)).toEqual([
      { projectPath: '/work', title: 'Demo' },
      { projectPath: '/work' },
      { projectPath: '/work', title: 'Iso', worktree: true },
    ])
    expect(store.getState().activeSessionId).toBe('s1')
    expect(store.getState().views['s1']?.info?.projectPath).toBe('/work')
    expect(calls).toContainEqual(['session.subscribe', { sessionId: 's1', afterSeq: 0 }])
  })

  it('renames and archives sessions, deselecting an archived active session (M2-02)', async () => {
    let sessions = [summary('s1'), summary('s2')]
    const { api, calls } = fakeApi({
      'session.list': () => ({ sessions }),
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
      'session.archive': ({ sessionId }: { sessionId: string }) => {
        if (sessionId === 'busy') throw new RpcError('run.busy')
        sessions = sessions.filter((s) => s.sessionId !== sessionId)
        return {}
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await expect(store.getState().renameSession('s1', 'New')).resolves.toBe(true)
    expect(calls).toContainEqual(['session.rename', { sessionId: 's1', title: 'New' }])

    await expect(store.getState().archiveSession('s2')).resolves.toBe(true)
    expect(store.getState().activeSessionId).toBe('s1')
    await expect(store.getState().archiveSession('s1')).resolves.toBe(true)
    expect(store.getState().activeSessionId).toBeUndefined()
    expect(store.getState().sessions).toEqual([])

    await expect(store.getState().archiveSession('busy')).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('run.busy')
  })

  it('lists archived sessions on demand and restores them', async () => {
    let sessions = [summary('s1'), summary('s2', 'archived')]
    const { api, calls } = fakeApi({
      'session.list': ({ includeArchived }: { includeArchived?: boolean }) => ({
        sessions: includeArchived ? sessions : sessions.filter((s) => s.status !== 'archived'),
      }),
      'session.unarchive': () => ({}),
    })
    const store = createSessionStore(api)

    await store.getState().refreshSessions()
    expect(calls).toContainEqual(['session.list', { includeArchived: false }])
    expect(store.getState().sessions.map((s) => s.sessionId)).toEqual(['s1'])

    await store.getState().setShowArchivedSessions(true)
    expect(calls).toContainEqual(['session.list', { includeArchived: true }])
    expect(store.getState().sessions.map((s) => s.sessionId)).toEqual(['s1', 's2'])

    // 重复设置同一个值不再刷新列表。
    const listCalls = calls.filter(([method]) => method === 'session.list').length
    await store.getState().setShowArchivedSessions(true)
    expect(calls.filter(([method]) => method === 'session.list').length).toBe(listCalls)

    sessions = [summary('s1')]
    await expect(store.getState().unarchiveSession('s2')).resolves.toBe(true)
    expect(calls).toContainEqual(['session.unarchive', { sessionId: 's2' }])
    expect(store.getState().sessions.map((s) => s.sessionId)).toEqual(['s1'])
    expect(store.getState().showArchivedSessions).toBe(true)
  })

  it('refreshes unselected statuses on activity.changed without regressing the subscribed session', async () => {
    vi.useFakeTimers()
    try {
      let background: SessionSummary['status'] = 'idle'
      const activity = {
        approvals: [],
        running: [],
        completed: [],
        counts: { approvals: 0, running: 0 },
      }
      const { api, calls, emitChannel } = fakeApi({
        'session.list': () => ({ sessions: [summary('s1'), summary('s2', background)] }),
        'session.subscribe': () => ({
          events: [created('s1'), ...thinking('s1', 2)],
          lastSeq: 3,
        }),
        'activity.list': () => activity,
      })
      const store = createSessionStore(api)
      await store.getState().refreshSessions()
      await store.getState().selectSession('s1')
      const statuses = () => store.getState().sessions.map((s) => s.status)
      expect(statuses()).toEqual(['running', 'idle'])

      const listCalls = () => calls.filter(([method]) => method === 'session.list').length
      const before = listCalls()
      background = 'running'
      for (let i = 0; i < 5; i++) emitChannel('activity.changed', {})
      await vi.advanceTimersByTimeAsync(ACTIVITY_REFRESH_COALESCE_MS)
      expect(listCalls()).toBe(before + 1)
      expect(statuses()).toEqual(['running', 'running'])

      for (const next of ['idle', 'failed', 'interrupted', 'crashed'] as const) {
        background = next
        emitChannel('activity.changed', {})
        await vi.advanceTimersByTimeAsync(ACTIVITY_REFRESH_COALESCE_MS)
        expect(statuses()).toEqual(['running', next])
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears a previously selected session when it finishes in the background', async () => {
    vi.useFakeTimers()
    try {
      let first: SessionSummary['status'] = 'running'
      const activity = {
        approvals: [],
        running: [],
        completed: [],
        counts: { approvals: 0, running: 0 },
      }
      const { api, emitChannel } = fakeApi({
        'session.list': () => ({ sessions: [summary('s1', first), summary('s2')] }),
        'session.subscribe': ({ sessionId }: { sessionId: string }) => ({
          events: [created(sessionId), ...thinking(sessionId, 2)],
          lastSeq: 3,
        }),
        'activity.list': () => activity,
      })
      const store = createSessionStore(api)
      await store.getState().refreshSessions()
      await store.getState().selectSession('s1')
      await store.getState().selectSession('s2')
      const statuses = () => store.getState().sessions.map((s) => s.status)
      expect(statuses()).toEqual(['running', 'running'])

      first = 'idle'
      emitChannel('activity.changed', {})
      await vi.advanceTimersByTimeAsync(ACTIVITY_REFRESH_COALESCE_MS)
      expect(statuses()).toEqual(['idle', 'running'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores an older session.list response that resolves after a newer one', async () => {
    const resolvers: ((value: unknown) => void)[] = []
    const { api } = fakeApi({
      'session.list': () => new Promise((resolve) => resolvers.push(resolve)),
    })
    const store = createSessionStore(api)
    const older = store.getState().refreshSessions()
    const newer = store.getState().refreshSessions()
    resolvers[1]!({ sessions: [summary('s2', 'running')] })
    await newer
    expect(store.getState().sessions.map((s) => s.status)).toEqual(['running'])

    resolvers[0]!({ sessions: [summary('s1', 'idle')] })
    await older
    expect(store.getState().sessions.map((s) => s.sessionId)).toEqual(['s2'])
  })

  it('searches message text through IPC and forwards the archived filter', async () => {
    const { api, calls } = fakeApi({
      'session.searchText': ({ includeArchived }: { includeArchived?: boolean }) => ({
        hits: [
          {
            sessionId: includeArchived ? 's2' : 's1',
            snippet: '…登录…',
          },
        ],
      }),
    })
    const store = createSessionStore(api)

    await expect(store.getState().searchMessages('登录', false)).resolves.toEqual([
      { sessionId: 's1', snippet: '…登录…' },
    ])
    expect(calls).toContainEqual(['session.searchText', { query: '登录' }])

    await expect(store.getState().searchMessages('登录', true)).resolves.toEqual([
      { sessionId: 's2', snippet: '…登录…' },
    ])
    expect(calls).toContainEqual(['session.searchText', { query: '登录', includeArchived: true }])
  })

  it('returns undefined when the message search fails', async () => {
    const { api } = fakeApi({
      'session.searchText': () => {
        throw new RpcError('storage.not_found')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().searchMessages('登录', false)).resolves.toBeUndefined()
    expect(store.getState().error?.code).toBe('storage.not_found')
  })

  it('deletes an archived session and sets the thinking level of a session', async () => {
    let sessions = [summary('s1'), summary('s2', 'archived')]
    const { api, calls } = fakeApi({
      'session.list': ({ includeArchived }: { includeArchived?: boolean }) => ({
        sessions: includeArchived ? sessions : sessions.filter((s) => s.status !== 'archived'),
      }),
      'session.delete': () => ({}),
      'session.setThinkingLevel': () => ({}),
    })
    const store = createSessionStore(api)

    sessions = [summary('s1')]
    await expect(store.getState().deleteSession('s2')).resolves.toBe(true)
    expect(calls).toContainEqual(['session.delete', { sessionId: 's2' }])
    expect(store.getState().sessions.map((s) => s.sessionId)).toEqual(['s1'])

    await expect(store.getState().setSessionThinkingLevel('s1', 'low')).resolves.toBe(true)
    expect(calls).toContainEqual([
      'session.setThinkingLevel',
      { sessionId: 's1', thinkingLevel: 'low' },
    ])
  })

  it('clears per-session state when a session is deleted (P2-2)', async () => {
    const changeSetSummary = (changeSetId: string) => ({
      changeSetId,
      runId: 'child1',
      parentRunId: 'r1',
      status: 'pending_review' as const,
      createdAt: 1,
      files: 0,
      conflicts: 0,
      added: 0,
      removed: 0,
    })
    let sessions = [summary('s1'), summary('s2', 'archived')]
    const { api } = fakeApi({
      'session.list': ({ includeArchived }: { includeArchived?: boolean }) => ({
        sessions: includeArchived ? sessions : sessions.filter((s) => s.status !== 'archived'),
      }),
      'session.subscribe': ({ sessionId }: { sessionId: string }) => ({
        events: [created(sessionId)],
        lastSeq: 1,
      }),
      'session.delete': () => ({}),
      'approval.pending': () => ({ approvals: [] }),
      'question.pending': () => ({ questions: [] }),
      'changes.list': () => ({ changes: [] }),
      'changeset.list': ({ sessionId }: { sessionId: string }) => ({
        changeSets: sessionId === 's2' ? [changeSetSummary('cs2')] : [],
      }),
      'changeset.get': ({ changeSetId }: { changeSetId: string }) => ({
        changeSet: {
          changeSetId,
          files: [],
          merge: 'pending_review' as const,
          workspace: 'isolated' as const,
          createdAt: 1,
        },
      }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().selectSession('s2')
    await store.getState().loadChangeSet('s2', 'cs2')
    expect(store.getState().views['s2']).toBeDefined()
    expect(store.getState().views['s1']).toBeDefined()
    expect(store.getState().changeSetDetails['cs2']).toBeDefined()

    sessions = [summary('s1')]
    await expect(store.getState().deleteSession('s2')).resolves.toBe(true)
    // 按会话键的投影与缓存全部清掉；其他会话与全局数据不受影响
    expect(store.getState().views['s2']).toBeUndefined()
    expect(store.getState().approvals['s2']).toBeUndefined()
    expect(store.getState().questions['s2']).toBeUndefined()
    expect(store.getState().changes['s2']).toBeUndefined()
    expect(store.getState().changeSets['s2']).toBeUndefined()
    expect(store.getState().changeSetDetails['cs2']).toBeUndefined()
    expect(store.getState().views['s1']).toBeDefined()
  })

  it('clears the composer draft when a session is deleted (P2-10)', async () => {
    // node 环境没有 localStorage，给草稿模块一个内存实现（会话列表测试不需要 jsdom）
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    })
    try {
      let sessions = [summary('s1'), summary('s2')]
      const { api } = fakeApi({
        'session.list': () => ({ sessions }),
        'session.subscribe': () => ({ events: [], lastSeq: 0 }),
        'session.delete': () => ({}),
        'approval.pending': () => ({ approvals: [] }),
        'question.pending': () => ({ questions: [] }),
      })
      const store = createSessionStore(api)
      await store.getState().selectSession('s1')
      await store.getState().selectSession('s2')
      // 用户在 s2 的输入框里留过草稿
      writeComposerDraft(sessionDraftKey('s1'), { text: 's1 的草稿', planMode: false })
      writeComposerDraft(sessionDraftKey('s2'), { text: '粘贴过的密钥', planMode: false })

      sessions = [summary('s1')]
      await expect(store.getState().deleteSession('s2')).resolves.toBe(true)
      expect(readComposerDraft(sessionDraftKey('s2'))).toEqual({
        text: '',
        planMode: false,
        goalMode: false,
        attachments: [],
      })
      expect(storage.has('cairn.composerDraft:session:s2')).toBe(false)
      // 其他会话的草稿不受影响
      expect(readComposerDraft(sessionDraftKey('s1'))).toEqual({
        text: 's1 的草稿',
        planMode: false,
        goalMode: false,
        attachments: [],
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports a failed delete', async () => {
    const { api } = fakeApi({
      'session.delete': () => {
        throw new RpcError('storage.not_found')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().deleteSession('s2')).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('storage.not_found')
  })

  it('reports a failed unarchive and a failed thinking-level change', async () => {
    const { api } = fakeApi({
      'session.unarchive': () => {
        throw new RpcError('storage.not_found')
      },
      'session.setThinkingLevel': () => {
        throw new RpcError('run.busy')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().unarchiveSession('s2')).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('storage.not_found')
    await expect(store.getState().setSessionThinkingLevel('s1', 'high')).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('run.busy')
  })

  it('reports a failed rename', async () => {
    const { api } = fakeApi({
      'session.rename': () => {
        throw new RpcError('storage.not_found')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().renameSession('x', 'y')).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('storage.not_found')
  })

  it('reports failed pinning and transcript copies', async () => {
    const { api } = fakeApi({
      'session.setPinned': () => {
        throw new RpcError('storage.not_found')
      },
      'session.transcript': () => {
        throw new RpcError('rpc.internal')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().setSessionPinned('s1', true)).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('storage.not_found')
    await expect(store.getState().copyTranscript('s1')).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('rpc.internal')
  })

  it('returns undefined when creating fails', async () => {
    const { api } = fakeApi({
      'session.create': () => {
        throw new RpcError('rpc.invalid_params')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().createSession('demo')).resolves.toBeUndefined()
    expect(store.getState().error?.code).toBe('rpc.invalid_params')
  })
})

describe('subscription', () => {
  it('replays persisted events, then applies live events without duplicates', async () => {
    const { api, emit } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1'), summary('s2')] }),
      'session.subscribe': () => ({ events: [created('s1'), user('s1', 2, 'hi')], lastSeq: 2 }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await store.getState().selectSession('s1')
    expect(store.getState().views['s1']?.messages).toHaveLength(1)

    // 补发与实时重叠：seq 2 再次到达不重复
    emit('s1', [user('s1', 2, 'hi'), ...thinking('s1', 3)])
    emit('s1', [ev('s1', 5, 'message.assistant.delta', { messageId: 'a1', text: 'he' })])
    emit('s2', [user('s2', 9, 'other')])
    const view = store.getState().views['s1']!
    expect(view.messages).toHaveLength(1)
    expect(Object.values(view.live).map((m) => m.text)).toEqual(['he'])
    expect(store.getState().views['s2']).toBeUndefined()
    expect(store.getState().sessions.map((s) => s.status)).toEqual(['running', 'idle'])

    // 刷新列表时，已订阅会话保留本地状态
    await store.getState().refreshSessions()
    expect(store.getState().sessions.map((s) => s.status)).toEqual(['running', 'idle'])
  })

  it('updates the list title when the session is renamed, including an automatic title', async () => {
    const { api, emit } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await store.getState().selectSession('s1')
    expect(store.getState().sessions[0]?.title).toBe('')
    emit('s1', [ev('s1', 2, 'session.renamed', { title: '整理日志', source: 'auto' })])
    expect(store.getState().views['s1']?.info?.title).toBe('整理日志')
    expect(store.getState().sessions[0]?.title).toBe('整理日志')
  })

  it('applies live events that arrive before the backfill after it', async () => {
    let emitLive = () => {}
    const { api, emit } = fakeApi({
      'session.subscribe': () => {
        emitLive()
        return { events: [created('s1'), user('s1', 2, 'hi')], lastSeq: 2 }
      },
    })
    emitLive = () => emit('s1', [user('s1', 3, 'live')])
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(store.getState().views['s1']?.messages.map((m) => m.seq)).toEqual([2, 3])
  })

  it('uses a subscription snapshot as the base view', async () => {
    const baseEvents = [created('s1'), user('s1', 2, 'hi')]
    const snapshotView = reduceSessionEvents(createSessionView('s1'), baseEvents)
    const { api } = fakeApi({
      'session.subscribe': () => ({
        events: [user('s1', 3, 'next')],
        lastSeq: 3,
        snapshot: { seq: 2, version: 1, view: JSON.parse(encodeSessionView(snapshotView)) },
      }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    const view = store.getState().views['s1']!
    expect(view.messages.map((message) => message.seq)).toEqual([2, 3])
    expect(view.messages[0]?.content).toEqual([{ type: 'text', text: 'hi' }])
  })

  it('reloads approvals for the subscribed session', async () => {
    const { api, calls, emitChannel } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
      'approval.pending': () => ({ approvals: [] }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await store.getState().selectSession('s1')

    const beforeApproval = calls.filter(([m]) => m === 'approval.pending').length
    emitChannel('approval.changed', { sessionId: 's1' })
    await vi.waitFor(() =>
      expect(calls.filter(([m]) => m === 'approval.pending').length).toBe(beforeApproval + 1),
    )

    // 非订阅会话的审批变化不触发重载。
    emitChannel('approval.changed', { sessionId: 'other' })
    await Promise.resolve()
    expect(calls.filter(([m]) => m === 'approval.pending').length).toBe(beforeApproval + 1)
  })

  it('unsubscribes when switching and resumes from lastSeq when switching back', async () => {
    const { api, calls, emit } = fakeApi({
      'session.subscribe': ({ sessionId }: { sessionId: string }) => ({
        events: sessionId === 's1' ? [created('s1')] : [],
        lastSeq: 1,
      }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().selectSession('s1')
    await store.getState().selectSession('s2')
    expect(store.getState().views['s2']?.lastSeq).toBe(0)
    // 已切走的会话不再接收事件
    emit('s1', [user('s1', 2, 'late')])
    expect(store.getState().views['s1']?.messages).toEqual([])

    await store.getState().selectSession('s1')
    await store.getState().selectSession(undefined)
    expect(calls.filter(([m]) => m.endsWith('subscribe'))).toEqual([
      ['session.subscribe', { sessionId: 's1', afterSeq: 0 }],
      ['session.unsubscribe', { sessionId: 's1' }],
      ['session.subscribe', { sessionId: 's2', afterSeq: 0 }],
      ['session.unsubscribe', { sessionId: 's2' }],
      ['session.subscribe', { sessionId: 's1', afterSeq: 1 }],
      ['session.unsubscribe', { sessionId: 's1' }],
    ])
    expect(store.getState().activeSessionId).toBeUndefined()
  })

  it('drops a subscription that finishes after another session was selected', async () => {
    let resolveFirst!: () => void
    const { api, calls } = fakeApi({
      'session.subscribe': ({ sessionId }: { sessionId: string }) =>
        sessionId === 's1'
          ? new Promise((resolve) => (resolveFirst = () => resolve({ events: [], lastSeq: 0 })))
          : { events: [], lastSeq: 0 },
    })
    const store = createSessionStore(api)
    const first = store.getState().selectSession('s1')
    await vi.waitFor(() => expect(resolveFirst).toBeDefined())
    await store.getState().selectSession('s2')
    resolveFirst()
    await first
    expect(store.getState().activeSessionId).toBe('s2')
    // P2-1：迟到的旧订阅响应按代次作废，不再重复退订；主进程侧按 IPC 顺序
    // subscribe s1 → unsubscribe s1 → subscribe s2，不会留下 s1 的悬挂订阅。
    expect(calls.filter(([m]) => m === 'session.subscribe' || m === 'session.unsubscribe')).toEqual(
      [
        ['session.subscribe', { sessionId: 's1', afterSeq: 0 }],
        ['session.unsubscribe', { sessionId: 's1' }],
        ['session.subscribe', { sessionId: 's2', afterSeq: 0 }],
      ],
    )
  })

  it('keeps the selection when subscribing fails', async () => {
    const { api } = fakeApi({
      'session.subscribe': () => {
        throw new RpcError('rpc.closed')
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(store.getState().activeSessionId).toBe('s1')
    expect(store.getState().error?.code).toBe('rpc.closed')
  })

  it('does not unwatch the active session when the panel closes', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s-fix')
    await store.getState().watchSession('s-fix')
    await store.getState().unwatchSession('s-fix')
    expect(calls.filter(([method]) => method === 'session.unsubscribe')).toHaveLength(0)
  })

  it('reuses an existing watch subscription when re-selecting the same session', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': ({ sessionId }: { sessionId: string }) => ({
        events: [created(sessionId)],
        lastSeq: 1,
      }),
    })
    const store = createSessionStore(api)
    await store.getState().watchSession('s-fix')
    await store.getState().selectSession('s-fix')
    const subscribes = calls.filter(([method]) => method === 'session.subscribe')
    expect(subscribes).toHaveLength(1)
    expect(store.getState().activeSessionId).toBe('s-fix')
  })

  it('subscribes to a repair session for inspection without making it active', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': ({ sessionId }: { sessionId: string }) => ({
        events: [created(sessionId)],
        lastSeq: 1,
      }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().watchSession('s-fix')
    expect(store.getState().activeSessionId).toBe('s1')
    expect(store.getState().views['s-fix']?.lastSeq).toBe(1)
    await store.getState().selectSession('s2')
    expect(calls).not.toContainEqual(['session.unsubscribe', { sessionId: 's-fix' }])
    await store.getState().unwatchSession('s-fix')
    expect(calls).toContainEqual(['session.unsubscribe', { sessionId: 's-fix' }])
  })

  it('applies live events to a watched repair session while another chat is active', async () => {
    const { api, emit } = fakeApi({
      'session.subscribe': ({ sessionId }: { sessionId: string }) => ({
        events: [created(sessionId)],
        lastSeq: 1,
      }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().watchSession('s-fix')
    await store.getState().selectSession('s2')
    emit('s-fix', [user('s-fix', 2, 'repair update')])
    await vi.waitFor(() =>
      expect(store.getState().views['s-fix']?.messages.some((m) => m.seq === 2)).toBe(true),
    )
  })

  it('clears watch refs when subscribing to a repair session fails', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': ({ sessionId }: { sessionId: string }) => {
        if (sessionId === 's-fix') throw new RpcError('rpc.closed')
        return { events: [], lastSeq: 0 }
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().watchSession('s-fix')
    await store.getState().watchSession('s-fix')
    expect(calls.filter(([method]) => method === 'session.unsubscribe')).toHaveLength(0)
  })

  it('tracks nested watches and skips redundant unsubscribes', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().watchSession('s-fix')
    await store.getState().watchSession('s-fix')
    await store.getState().unwatchSession('s-fix')
    expect(
      calls.filter(
        ([m, p]) =>
          m === 'session.unsubscribe' &&
          typeof p === 'object' &&
          p !== null &&
          'sessionId' in p &&
          (p as { sessionId: string }).sessionId === 's-fix',
      ),
    ).toHaveLength(0)
    await store.getState().unwatchSession('s-fix')
    expect(calls).toContainEqual(['session.unsubscribe', { sessionId: 's-fix' }])
  })

  it('retries selecting a session after a failed subscribe (P2-1)', async () => {
    let fail = true
    const { api } = fakeApi({
      'session.subscribe': () => {
        if (fail) throw new RpcError('rpc.closed')
        return { events: [created('s1')], lastSeq: 1 }
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(store.getState().views['s1']).toBeUndefined()
    // 订阅失败后再次选择同一会话：不能再被「已选中」早退挡住
    fail = false
    await store.getState().selectSession('s1')
    expect(store.getState().views['s1']).toBeDefined()
  })

  it('reduces events that arrive while unsubscribing the previous session (P2-1)', async () => {
    let releaseUnsubscribe!: () => void
    const { api, emit } = fakeApi({
      'session.subscribe': ({ sessionId }: { sessionId: string }) => ({
        events: [created(sessionId)],
        lastSeq: 1,
      }),
      'session.unsubscribe': ({ sessionId }: { sessionId: string }) => {
        if (sessionId === 's1')
          return new Promise<void>((resolve) => (releaseUnsubscribe = resolve))
        return {}
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    const switching = store.getState().selectSession('s2')
    await vi.waitFor(() => expect(releaseUnsubscribe).toBeDefined())
    // 退订 s1 的窗口里，s1 的事件仍应归约进它的投影，而不是被丢弃
    emit('s1', [user('s1', 2, 'late')])
    releaseUnsubscribe()
    await switching
    expect(store.getState().views['s1']?.messages.map((m) => m.seq)).toEqual([2])
  })
})

describe('commands', () => {
  it('sends trimmed prompts and aborts the active session', async () => {
    let busy = false
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.prompt': () => {
        if (busy) throw new RpcError('run.busy', { sessionId: 's1' })
        return { messageId: 'm1' }
      },
    })
    const store = createSessionStore(api)
    expect(await store.getState().sendPrompt('ignored without a session')).toBe(false)
    await store.getState().abort()
    await store.getState().selectSession('s1')
    expect(await store.getState().sendPrompt('   ')).toBe(false)
    expect(await store.getState().sendPrompt('  hello  ')).toBe(true)
    await store.getState().abort()
    expect(calls.filter(([m]) => m === 'session.prompt' || m === 'session.abort')).toEqual([
      ['session.prompt', { sessionId: 's1', content: [{ type: 'text', text: 'hello' }] }],
      ['session.abort', { sessionId: 's1' }],
    ])

    busy = true
    expect(await store.getState().sendPrompt('again')).toBe(false)
    expect(store.getState().error?.code).toBe('run.busy')
  })

  it('deletes a turn for the active session and reports failures', async () => {
    let fail = false
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.deleteTurn': () => {
        if (fail) throw new RpcError('rpc.internal')
        return {}
      },
    })
    const store = createSessionStore(api)
    expect(await store.getState().deleteTurn('u1')).toBe(false)
    await store.getState().selectSession('s1')
    expect(await store.getState().deleteTurn('u1')).toBe(true)
    expect(calls).toContainEqual(['session.deleteTurn', { sessionId: 's1', messageId: 'u1' }])
    fail = true
    expect(await store.getState().deleteTurn('u1')).toBe(false)
    expect(store.getState().error?.code).toBe('rpc.internal')
  })

  it('附件随输入发送：图片和文件各成内容片段，只有附件也能发（ADR-0052）', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.prompt': () => ({ messageId: 'm1' }),
      'session.editMessage': () => ({ messageId: 'm2' }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    const attachments = [
      { blobRef: 'b1', kind: 'image' as const, name: '截图.png', mimeType: 'image/png', size: 8 },
      { blobRef: 'b2', kind: 'file' as const, name: 'a.pdf', mimeType: 'application/pdf', size: 3 },
    ]
    expect(await store.getState().sendPrompt('', 'normal', { attachments })).toBe(true)
    expect(await store.getState().editMessage('u1', '看这个', { attachments })).toBe(true)
    expect(
      calls.filter(([method]) => method === 'session.prompt' || method === 'session.editMessage'),
    ).toEqual([
      [
        'session.prompt',
        {
          sessionId: 's1',
          content: [
            { type: 'image', blobRef: 'b1', mimeType: 'image/png' },
            { type: 'file', blobRef: 'b2', name: 'a.pdf', mimeType: 'application/pdf', size: 3 },
          ],
        },
      ],
      [
        'session.editMessage',
        {
          sessionId: 's1',
          messageId: 'u1',
          content: [
            { type: 'text', text: '看这个' },
            { type: 'image', blobRef: 'b1', mimeType: 'image/png' },
            { type: 'file', blobRef: 'b2', name: 'a.pdf', mimeType: 'application/pdf', size: 3 },
          ],
        },
      ],
    ])
    expect(await store.getState().sendPrompt('', 'normal', { attachments: [] })).toBe(false)
    void api
  })

  it('edits messages with attachments, mentions, agents and handles failures', async () => {
    let fail = false
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.editMessage': () => {
        if (fail) throw new RpcError('rpc.internal')
        return { messageId: 'm2' }
      },
    })
    const store = createSessionStore(api)
    // 没有选中会话时不能编辑。
    expect(await store.getState().editMessage('u1', '看这个')).toBe(false)
    await store.getState().selectSession('s1')
    // 空白文本且没有附件：没有可发送的内容。
    expect(await store.getState().editMessage('u1', '   ')).toBe(false)
    expect(calls.filter(([method]) => method === 'session.editMessage')).toEqual([])

    const attachments = [
      { blobRef: 'b1', kind: 'image' as const, name: '截图.png', mimeType: 'image/png', size: 8 },
    ]
    expect(await store.getState().editMessage('u1', '', { attachments })).toBe(true)
    expect(
      await store.getState().editMessage('u1', '看 @a.ts', {
        agents: [{ agentId: 'user.review', name: '审查员' }],
        agentNames: ['审查员'],
      }),
    ).toBe(true)
    expect(calls.filter(([method]) => method === 'session.editMessage')).toEqual([
      [
        'session.editMessage',
        {
          sessionId: 's1',
          messageId: 'u1',
          content: [{ type: 'image', blobRef: 'b1', mimeType: 'image/png' }],
        },
      ],
      [
        'session.editMessage',
        {
          sessionId: 's1',
          messageId: 'u1',
          content: [{ type: 'text', text: '看 @a.ts' }],
          mentions: [{ path: 'a.ts' }],
          agents: [{ agentId: 'user.review', name: '审查员' }],
        },
      ],
    ])

    fail = true
    expect(await store.getState().editMessage('u1', '再试一次')).toBe(false)
    expect(store.getState().error?.code).toBe('rpc.internal')
  })

  it('sends / skills and @ agents with the prompt', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.prompt': () => ({ messageId: 'm1' }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(
      await store.getState().sendPrompt('/review @审查员 看 @a.ts', 'normal', {
        skills: ['review'],
        agents: [{ agentId: 'user.review', name: '审查员' }],
        agentNames: ['审查员'],
      }),
    ).toBe(true)
    expect(calls.filter(([method]) => method === 'session.prompt')).toEqual([
      [
        'session.prompt',
        {
          sessionId: 's1',
          content: [{ type: 'text', text: '/review @审查员 看 @a.ts' }],
          mentions: [{ path: 'a.ts' }],
          skills: [{ name: 'review' }],
          agents: [{ agentId: 'user.review', name: '审查员' }],
        },
      ],
    ])

    // 不点名时不带 skills / agents 字段；计划模式仍然只多带 mode
    await store.getState().sendPrompt('hello', 'plan', { skills: [], agents: [] })
    expect(calls.filter(([method]) => method === 'session.prompt').at(-1)).toEqual([
      'session.prompt',
      {
        sessionId: 's1',
        content: [{ type: 'text', text: 'hello' }],
        mode: 'plan',
      },
    ])

    // 协议只收 5 个 Agent，多出来的丢掉而不是让整条消息失败
    const manyAgents = Array.from({ length: 6 }, (_, index) => ({
      agentId: `user.a${index}`,
      name: `A${index}`,
    }))
    await store.getState().sendPrompt('hi', 'normal', { agents: manyAgents })
    const sent = calls.filter(([method]) => method === 'session.prompt').at(-1)?.[1] as {
      agents: unknown[]
    }
    expect(sent.agents).toHaveLength(5)
  })

  it('forwards custom slash command references with prompt and editMessage（M13-02）', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.prompt': () => ({ messageId: 'm1' }),
      'session.editMessage': () => ({ messageId: 'm2' }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    const commands = [{ name: 'review', args: 'src/a.ts' }]
    expect(await store.getState().sendPrompt('/review src/a.ts', 'normal', { commands })).toBe(true)
    expect(calls.filter(([method]) => method === 'session.prompt').at(-1)).toEqual([
      'session.prompt',
      {
        sessionId: 's1',
        content: [{ type: 'text', text: '/review src/a.ts' }],
        commands,
      },
    ])
    expect(await store.getState().editMessage('u1', '/review src/a.ts', { commands })).toBe(true)
    expect(calls.filter(([method]) => method === 'session.editMessage').at(-1)).toEqual([
      'session.editMessage',
      {
        sessionId: 's1',
        messageId: 'u1',
        content: [{ type: 'text', text: '/review src/a.ts' }],
        commands,
      },
    ])
  })

  it('sends @ sessions with prompt and editMessage, without treating them as file mentions', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.prompt': () => ({ messageId: 'm1' }),
      'session.editMessage': () => ({ messageId: 'm2' }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    const sessions = [{ sessionId: 's2', title: '会话二' }]
    const sessionNames = ['会话二', 's2']
    await store.getState().sendPrompt('@会话二 看 @a.ts', 'normal', { sessions, sessionNames })
    expect(calls.filter(([method]) => method === 'session.prompt')).toEqual([
      [
        'session.prompt',
        {
          sessionId: 's1',
          content: [{ type: 'text', text: '@会话二 看 @a.ts' }],
          mentions: [{ path: 'a.ts' }],
          sessions,
        },
      ],
    ])

    await store.getState().editMessage('u1', '@会话二 改 @a.ts', { sessions, sessionNames })
    expect(calls.filter(([method]) => method === 'session.editMessage')).toEqual([
      [
        'session.editMessage',
        {
          sessionId: 's1',
          messageId: 'u1',
          content: [{ type: 'text', text: '@会话二 改 @a.ts' }],
          mentions: [{ path: 'a.ts' }],
          sessions,
        },
      ],
    ])
  })

  it('resolves file references to project paths, without failing the reply', async () => {
    const { api } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'fs.exists': (params: { paths: string[] }) => ({
        resolved: Object.fromEntries(
          params.paths.filter((path) => path === 'a.ts').map((path) => [path, 'src/a.ts']),
        ),
      }),
    })
    const store = createSessionStore(api)
    expect(await store.getState().pathsExist('p1', [])).toEqual(new Map())
    expect(await store.getState().pathsExist('p1', ['a.ts', 'b.ts'])).toEqual(
      new Map([['a.ts', 'src/a.ts']]),
    )

    const failing = createSessionStore(
      fakeApi({ 'fs.exists': () => Promise.reject(new RpcError('fs.failed')) }).api,
    )
    expect(await failing.getState().pathsExist('p1', ['a.ts'])).toEqual(new Map())
  })

  it('sends version and other optional fields only when given', async () => {
    const { api, calls } = fakeApi({
      'agent.get': () => ({ agentId: 'a', source: 'user', archived: false }),
      'agent.export': () => ({ markdown: '# a' }),
      'agent.effectiveConfig': () => ({}),
      'fs.search': () => ({ entries: [], truncated: false }),
      'activity.resolve': () => ({}),
      'changeset.apply': () => ({}),
      'changeset.reject': () => ({}),
      'provider.models': () => ({ models: [] }),
    })
    const store = createSessionStore(api)
    await store.getState().getAgent('a', 2)
    await store.getState().exportAgent('a', 2)
    await store.getState().agentEffectiveConfig('a')
    await store.getState().searchFiles({ projectId: 'p1' }, 'q')
    await store.getState().resolveActivity('ap', 'allow_once', ' 收紧 ')
    await store.getState().applyChangeSet('s1', 'cs', ['a.ts'])
    await store.getState().rejectChangeSet('s1', 'cs')
    await store.getState().agentEffectiveConfig('a', 's1')
    await store.getState().fetchModels({ id: 'p' } as never, 'key')
    await store.getState().fetchModels({ id: 'p' } as never)

    const picked = calls.filter(([method]) =>
      [
        'agent.get',
        'agent.export',
        'agent.effectiveConfig',
        'fs.search',
        'activity.resolve',
        'changeset.apply',
        'changeset.reject',
        'provider.models',
      ].includes(method),
    )
    expect(picked).toEqual([
      ['agent.get', { agentId: 'a', version: 2 }],
      ['agent.export', { agentId: 'a', version: 2 }],
      ['agent.effectiveConfig', { agentId: 'a' }],
      ['fs.search', { projectId: 'p1', query: 'q' }],
      ['activity.resolve', { approvalId: 'ap', decision: 'allow_once', feedback: '收紧' }],
      ['changeset.apply', { sessionId: 's1', changeSetId: 'cs', paths: ['a.ts'] }],
      ['changeset.reject', { sessionId: 's1', changeSetId: 'cs' }],
      ['agent.effectiveConfig', { agentId: 'a', sessionId: 's1' }],
      ['provider.models', { provider: { id: 'p' }, secret: 'key' }],
      ['provider.models', { provider: { id: 'p' } }],
    ])
  })

  it('reads delegation targets and tolerates an old main process', async () => {
    const calls: unknown[] = []
    const { api } = fakeApi({
      'agent.delegationTargets': (params: { sessionId?: string }) => {
        calls.push(params)
        return params.sessionId === undefined
          ? { enabled: true, agentIds: ['builtin.explorer'] }
          : { enabled: false, agentIds: [] }
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().delegationTargets()).resolves.toEqual({
      enabled: true,
      agentIds: ['builtin.explorer'],
    })
    await expect(store.getState().delegationTargets('s1')).resolves.toEqual({
      enabled: false,
      agentIds: [],
    })
    // 新对话页带上所选的 Agent。
    await expect(
      store.getState().delegationTargets(undefined, { agent: { id: 'user.checker', version: 3 } }),
    ).resolves.toEqual({ enabled: true, agentIds: ['builtin.explorer'] })
    expect(calls).toContainEqual({ agent: { id: 'user.checker', version: 3 } })

    // 旧主进程返回 `{}`：不做过滤。
    const old = fakeApi()
    await expect(
      createSessionStore(old.api).getState().delegationTargets('s1'),
    ).resolves.toBeUndefined()
  })

  it('marks a session as awaiting its turn until the turn starts', async () => {
    let emitStarted = () => {}
    const { api, emit } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1'), summary('s2')] }),
      'session.subscribe': ({ sessionId }: { sessionId: string }) => {
        if (sessionId === 's2') throw new RpcError('rpc.closed')
        return { events: [created('s1')], lastSeq: 1 }
      },
      'session.prompt': () => {
        // turn.started 早于请求响应到达
        emitStarted()
        return { messageId: 'm1' }
      },
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await store.getState().selectSession('s1')

    expect(await store.getState().sendPrompt('hi')).toBe(true)
    expect(store.getState().awaitingTurn).toEqual({ s1: true })
    expect(store.getState().sessions.map((s) => s.status)).toEqual(['running', 'idle'])
    emit('s1', [ev('s1', 2, 'session.crashed', { error: { code: 'host.start_failed' } })])
    expect(store.getState().awaitingTurn).toEqual({})
    expect(store.getState().sessions[0]?.status).toBe('crashed')

    emitStarted = () => emit('s1', [ev('s1', 3, 'turn.started', {}, { turnId: 't1' })])
    expect(await store.getState().sendPrompt('again')).toBe(true)
    expect(store.getState().awaitingTurn).toEqual({})

    // 订阅失败、还没有投影的会话只记标记
    await store.getState().selectSession('s2')
    emitStarted = () => {}
    await store.getState().sendPrompt('x')
    expect(store.getState().awaitingTurn).toEqual({ s2: true })
    expect(store.getState().views['s2']).toBeUndefined()
    await store.getState().abort()
    expect(store.getState().awaitingTurn).toEqual({})
  })

  it('does not mark awaitingTurn when steering a running turn', async () => {
    const { api, calls } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({
        events: [
          created('s1'),
          ...thinking('s1', 2),
          ev('s1', 4, 'turn.started', {}, { turnId: 't1' }),
        ],
        lastSeq: 4,
      }),
      'session.prompt': () => ({ messageId: 'm9' }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await store.getState().selectSession('s1')

    expect(await store.getState().sendPrompt('补充')).toBe(true)
    // 引导注入当前轮，不产生新的 turn.started：不置等待标记
    expect(store.getState().awaitingTurn).toEqual({})
    expect(calls.some(([method]) => method === 'session.prompt')).toBe(true)
    expect(store.getState().sessions[0]?.status).toBe('running')
  })

  it('marks awaitingTurn and sends interrupt when interrupting a running turn', async () => {
    const { api, calls } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({
        events: [
          created('s1'),
          ...thinking('s1', 2),
          ev('s1', 4, 'turn.started', {}, { turnId: 't1' }),
        ],
        lastSeq: 4,
      }),
      'session.prompt': () => ({ messageId: 'm10' }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await store.getState().selectSession('s1')

    expect(await store.getState().sendPrompt('换个方向', 'normal', { send: 'interrupt' })).toBe(
      true,
    )
    // 中断会开新一轮（turn.started），需要等待标记。
    expect(store.getState().awaitingTurn).toEqual({ s1: true })
    expect(
      calls.some(
        ([method, params]) =>
          method === 'session.prompt' &&
          typeof params === 'object' &&
          params !== null &&
          'send' in params &&
          params.send === 'interrupt',
      ),
    ).toBe(true)
  })

  it('marks awaitingTurn for a plan prompt even while the turn is running', async () => {
    const { api, calls } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({
        events: [
          created('s1'),
          ...thinking('s1', 2),
          ev('s1', 4, 'turn.started', {}, { turnId: 't1' }),
        ],
        lastSeq: 4,
      }),
      'session.prompt': () => ({ messageId: 'm-plan' }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await store.getState().selectSession('s1')

    expect(await store.getState().sendPrompt('先出个计划', 'plan')).toBe(true)
    // 计划轮会 interrupt 当前轮再开新一轮，需要等待标记。
    expect(store.getState().awaitingTurn).toEqual({ s1: true })
    expect(
      calls.some(
        ([method, params]) =>
          method === 'session.prompt' &&
          typeof params === 'object' &&
          params !== null &&
          'mode' in params &&
          params.mode === 'plan',
      ),
    ).toBe(true)
  })

  it('treats waiting_approval like running for steer vs plan awaiting markers', async () => {
    const approvalEvents = [
      created('s1'),
      ...thinking('s1', 2),
      ev('s1', 4, 'turn.started', {}, { turnId: 't1' }),
      ev('s1', 5, 'run.state.changed', { from: 'thinking', to: 'tooling' }),
      ev('s1', 6, 'run.state.changed', { from: 'tooling', to: 'awaiting_approval' }),
    ]
    const { api: steerApi } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({ events: approvalEvents, lastSeq: 6 }),
      'session.prompt': () => ({ messageId: 'm-steer' }),
    })
    const steerStore = createSessionStore(steerApi)
    await steerStore.getState().refreshSessions()
    await steerStore.getState().selectSession('s1')
    expect(steerStore.getState().sessions[0]?.status).toBe('waiting_approval')
    expect(await steerStore.getState().sendPrompt('补充')).toBe(true)
    expect(steerStore.getState().awaitingTurn).toEqual({})

    const { api: planApi } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1')] }),
      'session.subscribe': () => ({ events: approvalEvents, lastSeq: 6 }),
      'session.prompt': () => ({ messageId: 'm-plan-approval' }),
    })
    const planStore = createSessionStore(planApi)
    await planStore.getState().refreshSessions()
    await planStore.getState().selectSession('s1')
    expect(await planStore.getState().sendPrompt('先出个计划', 'plan')).toBe(true)
    expect(planStore.getState().awaitingTurn).toEqual({ s1: true })
  })

  it('stops listening after dispose', async () => {
    const { api, listeners, channels } = fakeApi()
    const store = createSessionStore(api)
    expect(listeners.size).toBe(1)
    expect([...channels.values()].some((set) => set.size > 0)).toBe(true)
    store.getState().dispose()
    expect(listeners.size).toBe(0)
    for (const set of channels.values()) expect(set.size).toBe(0)
  })
})

describe('settings', () => {
  it('saves settings and records failures', async () => {
    let fail = false
    const { api, calls } = fakeApi({
      'settings.update': (patch: { locale: string }) => {
        if (fail) throw new RpcError('settings.write_failed')
        return { locale: patch.locale }
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().updateSettings({ locale: 'en-US' })).resolves.toEqual({
      locale: 'en-US',
    })
    expect(calls).toEqual([['settings.update', { locale: 'en-US' }]])
    expect(store.getState().error).toBeUndefined()

    fail = true
    await expect(store.getState().updateSettings({ locale: 'zh-CN' })).resolves.toBeUndefined()
    expect(store.getState().error).toEqual({ code: 'settings.write_failed' })
  })
})

describe('updates (M5-07)', () => {
  const idle = {
    phase: 'idle' as const,
    currentVersion: '0.1.0',
    channel: 'beta' as const,
    enabled: true,
    autoCheck: true,
    installable: true,
    signatureVerified: false,
    requiresRestart: false,
  }

  it('loads status and applies every update action result', async () => {
    const available = { ...idle, phase: 'available' as const, availableVersion: '0.1.1' }
    const downloading = {
      ...available,
      phase: 'downloading' as const,
      progress: { percent: 10, transferred: 10, total: 100 },
    }
    const downloaded = {
      ...available,
      phase: 'downloaded' as const,
      requiresRestart: true,
    }
    const { api, calls } = fakeApi({
      'update.status': () => idle,
      'update.check': () => available,
      'update.download': () => downloading,
      'update.install': () => downloaded,
      'update.cancel': () => available,
    })
    const store = createSessionStore(api)

    await expect(store.getState().loadUpdateStatus()).resolves.toEqual(idle)
    expect(store.getState().updateStatus).toEqual(idle)

    await expect(store.getState().checkUpdate()).resolves.toEqual(available)
    await expect(store.getState().checkUpdate(true)).resolves.toEqual(available)
    await expect(store.getState().downloadUpdate()).resolves.toEqual(downloading)
    await expect(store.getState().installUpdate()).resolves.toEqual(downloaded)
    await expect(store.getState().cancelUpdate()).resolves.toEqual(available)
    expect(calls).toEqual([
      ['update.status', {}],
      ['update.check', {}],
      ['update.check', { force: true }],
      ['update.download', {}],
      ['update.install', {}],
      ['update.cancel', {}],
    ])
  })

  it('applies pushed status events', () => {
    const { api, emitChannel } = fakeApi()
    const store = createSessionStore(api)
    const next = { ...idle, phase: 'available' as const, availableVersion: '0.1.1' }
    emitChannel('update.status', next)
    expect(store.getState().updateStatus).toEqual(next)
  })

  it('skips and restores a version through settings', async () => {
    const skipped = {
      ...idle,
      phase: 'skipped' as const,
      availableVersion: '0.1.1',
      skippedVersion: '0.1.1',
    }
    const { api, calls } = fakeApi({
      'settings.update': (patch: object) => ({ ...patch }),
      'update.status': () => skipped,
    })
    const store = createSessionStore(api)
    await expect(store.getState().skipUpdateVersion('0.1.1')).resolves.toBe(true)
    await expect(store.getState().restoreSkippedUpdate()).resolves.toBe(true)
    expect(calls).toEqual([
      ['settings.update', { updateSkippedVersion: '0.1.1' }],
      ['update.status', {}],
      ['settings.update', { updateSkippedVersion: null }],
      ['update.status', {}],
    ])
    expect(store.getState().updateStatus).toEqual(skipped)
  })

  it('reports settings failures and keeps the previous status', async () => {
    const { api } = fakeApi({
      'settings.update': () => {
        throw new RpcError('settings.write_failed')
      },
    })
    const store = createSessionStore(api)
    store.setState({ updateStatus: idle })
    await expect(store.getState().skipUpdateVersion('0.1.1')).resolves.toBe(false)
    expect(store.getState().updateStatus).toEqual(idle)
    expect(store.getState().error).toEqual({ code: 'settings.write_failed' })
    await expect(store.getState().restoreSkippedUpdate()).resolves.toBe(false)
    expect(store.getState().error).toEqual({ code: 'settings.write_failed' })
  })

  it('loads license notices and records failures', async () => {
    let fail = false
    const notices = { available: true, text: 'MIT', truncated: false }
    const { api } = fakeApi({
      'app.licenses': () => {
        if (fail) throw new RpcError('storage.not_found')
        return notices
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().licenses()).resolves.toEqual(notices)
    fail = true
    await expect(store.getState().licenses()).resolves.toBeUndefined()
    expect(store.getState().error).toEqual({ code: 'storage.not_found' })
  })
})

describe('projects and model settings', () => {
  const project = (projectId: string) => ({
    projectId,
    name: projectId,
    path: `/work/${projectId}`,
    createdAt: 1,
  })

  it('lists projects and puts an opened project first', async () => {
    let picked: ReturnType<typeof project> | undefined = project('b')
    const { api } = fakeApi({
      'project.list': () => ({ projects: [project('a'), project('b')] }),
      'project.open': () => (picked ? { project: picked } : {}),
    })
    const store = createSessionStore(api)
    await store.getState().refreshProjects()
    expect(store.getState().projects.map((p) => p.projectId)).toEqual(['a', 'b'])

    await expect(store.getState().openProject()).resolves.toEqual(project('b'))
    expect(store.getState().projects.map((p) => p.projectId)).toEqual(['b', 'a'])

    picked = undefined
    await expect(store.getState().openProject()).resolves.toBeUndefined()
    expect(store.getState().projects.map((p) => p.projectId)).toEqual(['b', 'a'])
  })

  it('records project dialog failures', async () => {
    const { api } = fakeApi({
      'project.open': () => {
        throw new RpcError('project.invalid_path', { path: 'x' })
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().openProject()).resolves.toBeUndefined()
    expect(store.getState().error).toEqual({
      code: 'project.invalid_path',
      params: { path: 'x' },
    })
  })

  it('clears a timeout error when the folder was registered after the dialog', async () => {
    const opened = project('late')
    const { api, calls } = fakeApi({
      'project.open': () => {
        throw new RpcError('rpc.timeout', { timeoutMs: 30_000 })
      },
      'project.list': () => ({ projects: [opened] }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().openProject()).resolves.toBeUndefined()
    expect(store.getState().error).toBeUndefined()
    expect(store.getState().projects.map((item) => item.projectId)).toEqual(['late'])
    expect(calls.map(([method]) => method)).toEqual(['project.open', 'project.list'])
  })

  it('keeps a non-timeout error when refreshing after a failed open', async () => {
    const { api } = fakeApi({
      'project.open': () => {
        throw new RpcError('project.invalid_path', { path: 'x' })
      },
      'project.list': () => ({ projects: [project('a')] }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().openProject()).resolves.toBeUndefined()
    expect(store.getState().error).toEqual({
      code: 'project.invalid_path',
      params: { path: 'x' },
    })
  })

  it('clears a prior error when openProject succeeds', async () => {
    const opened = project('ok')
    const { api } = fakeApi({
      'project.open': () => ({ project: opened }),
    })
    const store = createSessionStore(api)
    store.setState({ error: { code: 'rpc.timeout', params: { timeoutMs: 1 } } })
    await expect(store.getState().openProject()).resolves.toEqual(opened)
    expect(store.getState().error).toBeUndefined()
  })

  it('returns undefined when the folder dialog is cancelled', async () => {
    const { api } = fakeApi({
      'project.open': () => ({ project: undefined }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().openProject()).resolves.toBeUndefined()
    expect(store.getState().error).toBeUndefined()
  })

  it('keeps a timeout toast when refresh after open fails to clear it', async () => {
    const { api } = fakeApi({
      'project.open': () => {
        throw new RpcError('rpc.timeout', { timeoutMs: 30_000 })
      },
      'project.list': () => {
        throw new RpcError('rpc.internal')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().openProject()).resolves.toBeUndefined()
    // refreshProjects records its own failure; timeout reconciliation only clears rpc.timeout.
    expect(store.getState().error?.code).toBe('rpc.internal')
  })

  it('dedupes sessions that appear twice in the list response', async () => {
    const { api } = fakeApi({
      'session.list': () => ({
        sessions: [
          {
            sessionId: 's1',
            title: 'one',
            projectPath: '/work',
            status: 'running',
            createdAt: 1,
            updatedAt: 2,
          },
          {
            sessionId: 's1',
            title: 'one-dup',
            projectPath: '/work',
            status: 'idle',
            createdAt: 1,
            updatedAt: 3,
          },
          {
            sessionId: 's2',
            title: 'two',
            projectPath: '/work',
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    expect(store.getState().sessions.map((item) => item.sessionId)).toEqual(['s1', 's2'])
    expect(store.getState().sessions[0]?.title).toBe('one')
  })

  it('loads settings and keeps the latest saved settings', async () => {
    const { api } = fakeApi({
      'settings.get': () => ({ locale: 'zh-CN', providers: [] }),
      'settings.update': (patch: object) => ({ locale: 'zh-CN', providers: [], ...patch }),
    })
    const store = createSessionStore(api)
    expect(store.getState().settings).toBeUndefined()
    await store.getState().loadSettings()
    expect(store.getState().settings).toEqual({ locale: 'zh-CN', providers: [] })
    await store.getState().updateSettings({ defaultModel: { providerId: 'p', modelId: 'm' } })
    expect(store.getState().settings?.defaultModel).toEqual({ providerId: 'p', modelId: 'm' })
  })

  it('saves keys and reads key status without returning secrets', async () => {
    let fail = false
    const { api, calls } = fakeApi({
      'credentials.set': () => {
        if (fail) throw new RpcError('credentials.unavailable')
        return {}
      },
      'credentials.status': () => ({ configured: true, available: true }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().saveCredential('deepseek', 'secret')).resolves.toBe(true)
    await expect(store.getState().credentialStatus('deepseek')).resolves.toEqual({
      configured: true,
      available: true,
    })
    expect(calls).toEqual([
      ['credentials.set', { ref: 'deepseek', secret: 'secret' }],
      ['credentials.status', { ref: 'deepseek' }],
    ])

    fail = true
    await expect(store.getState().saveCredential('deepseek', 'secret')).resolves.toBe(false)
    expect(store.getState().error).toEqual({ code: 'credentials.unavailable' })
  })

  it('reads the shell options (M2-09)', async () => {
    const { api } = fakeApi({
      'settings.shell': () => ({ detected: 'PowerShell 7.5.4', options: ['auto', 'cmd'] }),
    })
    await expect(createSessionStore(api).getState().shellOptions()).resolves.toEqual({
      detected: 'PowerShell 7.5.4',
      options: ['auto', 'cmd'],
    })
  })

  it('lists, adds and deletes permission rules (M2-11)', async () => {
    const rule = {
      id: 'r1',
      scope: 'project' as const,
      effect: 'deny' as const,
      match: { tool: 'read_file', path: ['secrets/**'] },
      source: 'user' as const,
    }
    let fail = false
    const { api, calls } = fakeApi({
      'permissions.list': () => ({ rules: [{ rule, projectId: 'p1', createdAt: 1 }] }),
      'permissions.add': (params) => ({ ...(params as object), createdAt: 2 }),
      'permissions.delete': () => {
        if (fail) throw Object.assign(new Error('x'), { code: 'storage.not_found' })
        return {}
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().permissionRules()).resolves.toEqual([
      { rule, projectId: 'p1', createdAt: 1 },
    ])
    await expect(store.getState().addPermissionRule(rule, 'p1')).resolves.toEqual({
      rule,
      projectId: 'p1',
      createdAt: 2,
    })
    await store.getState().addPermissionRule({ ...rule, scope: 'global' })
    expect(calls.filter(([m]) => m === 'permissions.add').map(([, p]) => p)).toEqual([
      { rule, projectId: 'p1' },
      { rule: { ...rule, scope: 'global' } },
    ])
    await expect(store.getState().deletePermissionRule('r1')).resolves.toBe(true)
    fail = true
    await expect(store.getState().deletePermissionRule('r1')).resolves.toBe(false)
  })
})

describe('file changes (M2-07)', () => {
  const change = (changeId: string, over: object = {}) => ({
    changeId,
    path: 'a.ts',
    kind: 'modify',
    status: 'pending',
    hunks: [],
    added: 1,
    removed: 0,
    createdAt: 1,
    ...over,
  })

  it('loads changes on subscribe and reloads them after file.changed', async () => {
    let changes = [change('c1')]
    const { api, calls, emit } = fakeApi({
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
      'changes.list': () => ({ changes }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(store.getState().changes['s1']?.map((c) => c.changeId)).toEqual(['c1'])

    changes = [change('c1'), change('c2')]
    emit('s1', [ev('s1', 2, 'message.user', { messageId: 'm', content: [] })])
    await vi.waitFor(() => expect(calls.filter(([m]) => m === 'changes.list')).toHaveLength(1))
    emit('s1', [ev('s1', 3, 'file.changed', { changeId: 'c2', path: 'a.ts', kind: 'modify' })])
    await vi.waitFor(() =>
      expect(store.getState().changes['s1']?.map((c) => c.changeId)).toEqual(['c1', 'c2']),
    )
    // 恢复检查点会把之后的改动标记为已撤销
    changes = [change('c1'), { ...change('c2'), status: 'reverted' }]
    emit('s1', [
      ev('s1', 4, 'checkpoint.restored', {
        checkpointId: 'a'.repeat(40),
        truncateConversation: false,
      }),
    ])
    await vi.waitFor(() => expect(store.getState().changes['s1']?.[1]?.status).toBe('reverted'))
  })

  it('keeps only the latest response and the previous list on failure', async () => {
    const resolvers: ((value: unknown) => void)[] = []
    let fail = false
    const { api } = fakeApi({
      'changes.list': () => {
        if (fail) throw new RpcError('changes.not_found')
        return new Promise((resolve) => resolvers.push(resolve))
      },
    })
    const store = createSessionStore(api)
    const first = store.getState().loadChanges('s1')
    const second = store.getState().loadChanges('s1')
    await vi.waitFor(() => expect(resolvers).toHaveLength(2))
    resolvers[1]!({ changes: [change('new')] })
    await second
    resolvers[0]!({ changes: [change('old')] })
    await first
    expect(store.getState().changes['s1']?.map((c) => c.changeId)).toEqual(['new'])

    fail = true
    await store.getState().loadChanges('s1')
    expect(store.getState().changes['s1']?.map((c) => c.changeId)).toEqual(['new'])
    expect(store.getState().error).toEqual({ code: 'changes.not_found' })
  })

  it('reads change content and reverts files, reloading the list', async () => {
    let reverted = false
    const { api, calls } = fakeApi({
      'changes.content': () => ({ after: { kind: 'text', text: 'x' } }),
      'changes.revert': () => {
        if (reverted) throw new RpcError('changes.conflict', { path: 'a.ts' })
        reverted = true
        return { changes: [] }
      },
      'changes.list': () => ({
        changes: [change('c1', { status: reverted ? 'reverted' : 'pending' })],
      }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().changeContent('s1', 'c1')).resolves.toEqual({
      after: { kind: 'text', text: 'x' },
    })
    await expect(store.getState().revertChanges('s1', ['c1'])).resolves.toBe(true)
    expect(calls).toContainEqual(['changes.revert', { sessionId: 's1', changeIds: ['c1'] }])
    expect(store.getState().changes['s1']?.[0]?.status).toBe('reverted')
    await expect(store.getState().revertChanges('s1', ['c1'])).resolves.toBe(false)
    expect(store.getState().error).toEqual({ code: 'changes.conflict', params: { path: 'a.ts' } })
  })

  it('reverts one hunk and reloads the list', async () => {
    let reverted = false
    const { api, calls } = fakeApi({
      'changes.revertHunk': () => {
        if (reverted) throw new RpcError('changes.hunk_conflict', { path: 'a.ts' })
        reverted = true
        return { changes: [] }
      },
      'changes.list': () => ({
        changes: [
          change('c1', {
            hunks: [
              {
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 1,
                status: reverted ? 'reverted' : 'pending',
              },
            ],
          }),
        ],
      }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().revertHunk('s1', 'c1', 0)).resolves.toBe(true)
    expect(calls).toContainEqual([
      'changes.revertHunk',
      { sessionId: 's1', changeId: 'c1', hunkIndex: 0 },
    ])
    expect(store.getState().changes['s1']?.[0]?.hunks[0]?.status).toBe('reverted')
    await expect(store.getState().revertHunk('s1', 'c1', 0)).resolves.toBe(false)
    expect(store.getState().error?.code).toBe('changes.hunk_conflict')
  })

  it('sends plan mode only when asked, and forwards plan decisions (M3-05)', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.prompt': () => ({ messageId: 'm1' }),
      'plan.approve': () => ({ messageId: 'm2' }),
      'plan.replan': () => ({ messageId: 'm3' }),
      'plan.abandon': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(await store.getState().sendPrompt('  计划  ', 'plan')).toBe(true)
    expect(calls.at(-1)).toEqual([
      'session.prompt',
      { sessionId: 's1', content: [{ type: 'text', text: '计划' }], mode: 'plan' },
    ])
    expect(await store.getState().approvePlan('pl1', [{ id: 'read', title: '读' }])).toBe(true)
    expect(calls.at(-1)).toEqual([
      'plan.approve',
      { sessionId: 's1', planId: 'pl1', steps: [{ id: 'read', title: '读' }] },
    ])
    expect(await store.getState().replan('pl2', '换个做法')).toBe(true)
    expect(await store.getState().abandonPlan('pl3')).toBe(true)
    expect(calls.at(-1)).toEqual(['plan.abandon', { sessionId: 's1', planId: 'pl3' }])
  })

  it('treats a missing list from a test double as empty', async () => {
    const { api } = fakeApi()
    const store = createSessionStore(api)
    await store.getState().loadChanges('s1')
    expect(store.getState().changes['s1']).toEqual([])
  })
})

describe('change sets (M4-10)', () => {
  const summary = (changeSetId = 'cs1', over: object = {}) => ({
    changeSetId,
    runId: 'child1',
    parentRunId: 'r1',
    status: 'pending' as const,
    createdAt: 10,
    baseCreatedAt: 5,
    files: 1,
    conflicts: 0,
    added: 2,
    removed: 1,
    ...over,
  })
  const detail = (changeSetId = 'cs1', over: object = {}) => ({
    changeSetId,
    sessionId: 's1',
    runId: 'child1',
    parentRunId: 'r1',
    baseCommit: 'a'.repeat(40),
    baseCreatedAt: 5,
    status: 'pending' as const,
    createdAt: 10,
    conflicts: 0,
    files: [
      {
        path: 'src/a.ts',
        status: 'pending' as const,
        kind: 'modified' as const,
        added: 2,
        removed: 1,
        binary: false,
        large: false,
      },
    ],
    ...over,
  })

  it('loads summaries when subscribing and details on demand', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
      'changeset.list': () => ({ changeSets: [summary()] }),
      'changeset.get': () => ({ changeSet: detail() }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(store.getState().changeSets['s1']?.map((item) => item.changeSetId)).toEqual(['cs1'])
    expect(calls).toContainEqual(['changeset.list', { sessionId: 's1' }])

    await expect(store.getState().loadChangeSet('s1', 'cs1')).resolves.toMatchObject({
      changeSetId: 'cs1',
    })
    expect(store.getState().changeSetDetails['cs1']?.files[0]?.path).toBe('src/a.ts')
    expect(store.getState().changeSetLoading['cs1']).toBe(false)
  })

  it('caches change set details and dedupes concurrent on-demand loads', async () => {
    const resolvers: ((value: unknown) => void)[] = []
    const { api, calls } = fakeApi({
      'changeset.get': () => new Promise((resolve) => resolvers.push(resolve)),
    })
    const store = createSessionStore(api)
    const first = store.getState().ensureChangeSetLoaded('s1', 'cs1')
    const second = store.getState().ensureChangeSetLoaded('s1', 'cs1')
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))
    resolvers[0]!({ changeSet: detail() })
    await expect(first).resolves.toMatchObject({ changeSetId: 'cs1' })
    await expect(second).resolves.toMatchObject({ changeSetId: 'cs1' })
    expect(calls.filter(([method]) => method === 'changeset.get')).toHaveLength(1)

    // 缓存命中后不再请求。
    await expect(store.getState().ensureChangeSetLoaded('s1', 'cs1')).resolves.toMatchObject({
      changeSetId: 'cs1',
    })
    expect(calls.filter(([method]) => method === 'changeset.get')).toHaveLength(1)
  })

  it('records change set summary failures and clears the loading flag', async () => {
    const { api } = fakeApi({
      'changeset.list': () => {
        throw new RpcError('changeset.list_failed')
      },
    })
    const store = createSessionStore(api)
    await store.getState().loadChangeSets('s1')
    expect(store.getState().changeSetsLoading['s1']).toBe(false)
    expect(store.getState().error).toEqual({ code: 'changeset.list_failed' })
  })

  it('treats a missing change set list from a test double as empty', async () => {
    const { api } = fakeApi({ 'changeset.list': () => ({}) })
    const store = createSessionStore(api)
    await store.getState().loadChangeSets('s1')
    expect(store.getState().changeSets['s1']).toEqual([])
  })

  it('keeps the latest detail response and records failures without dropping the previous detail', async () => {
    const resolvers: ((value: unknown) => void)[] = []
    let fail = false
    const { api } = fakeApi({
      'changeset.get': () => {
        if (fail) throw new RpcError('changeset.failed')
        return new Promise((resolve) => resolvers.push(resolve))
      },
    })
    const store = createSessionStore(api)
    const first = store.getState().loadChangeSet('s1', 'cs1')
    const second = store.getState().loadChangeSet('s1', 'cs1')
    await vi.waitFor(() => expect(resolvers).toHaveLength(2))
    resolvers[1]!({ changeSet: detail('cs1', { createdAt: 20 }) })
    await second
    resolvers[0]!({ changeSet: detail('cs1', { createdAt: 30 }) })
    await first
    expect(store.getState().changeSetDetails['cs1']?.createdAt).toBe(20)

    fail = true
    await expect(store.getState().loadChangeSet('s1', 'cs1')).resolves.toBeUndefined()
    expect(store.getState().changeSetDetails['cs1']?.createdAt).toBe(20)
    expect(store.getState().changeSetErrors['cs1']).toEqual({ code: 'changeset.failed' })
  })

  it('applies, rejects and resolves conflicts, refreshing summaries and file changes', async () => {
    const { api, calls } = fakeApi({
      'changeset.create': () => ({ changeSetId: 'cs1', files: [] }),
      'changeset.apply': () => ({
        changeSet: detail('cs1', { status: 'applied', checkpointCommit: 'b'.repeat(40) }),
        applied: ['src/a.ts'],
        conflicts: [],
      }),
      'changeset.reject': () => ({
        changeSet: detail('cs1', { status: 'rejected' }),
      }),
      'changeset.resolveConflict': () => ({
        changeSet: detail('cs1', {
          files: [{ ...detail().files[0]!, status: 'accepted' }],
        }),
      }),
      'changeset.list': () => ({ changeSets: [summary('cs1', { status: 'applied' })] }),
      'changes.list': () => ({ changes: [] }),
    })
    const store = createSessionStore(api)
    await expect(store.getState().createChangeSet('s1')).resolves.toBe('cs1')
    expect(calls).toContainEqual(['changeset.create', { sessionId: 's1' }])

    await expect(store.getState().applyChangeSet('s1', 'cs1', ['src/a.ts'])).resolves.toMatchObject(
      { status: 'applied' },
    )
    expect(calls).toContainEqual([
      'changeset.apply',
      { sessionId: 's1', changeSetId: 'cs1', paths: ['src/a.ts'] },
    ])
    expect(calls).toContainEqual(['changeset.list', { sessionId: 's1' }])
    expect(calls).toContainEqual(['changes.list', { sessionId: 's1' }])

    await expect(store.getState().applyChangeSet('s1', 'cs1')).resolves.toMatchObject({
      status: 'applied',
    })
    expect(calls).toContainEqual(['changeset.apply', { sessionId: 's1', changeSetId: 'cs1' }])

    await expect(store.getState().rejectChangeSet('s1', 'cs1')).resolves.toMatchObject({
      status: 'rejected',
    })
    expect(calls).toContainEqual(['changeset.reject', { sessionId: 's1', changeSetId: 'cs1' }])

    await expect(
      store.getState().resolveChangeSetConflict('s1', 'cs1', 'src/a.ts', 'continue'),
    ).resolves.toMatchObject({ changeSetId: 'cs1' })
    expect(calls).toContainEqual([
      'changeset.resolveConflict',
      { sessionId: 's1', changeSetId: 'cs1', path: 'src/a.ts', resolution: 'continue' },
    ])
    expect(store.getState().changeSetDetails['cs1']?.files[0]?.status).toBe('accepted')
  })

  it('records operation failures and refreshes summaries after change set events', async () => {
    let listCalls = 0
    let detailCalls = 0
    const { api, emit } = fakeApi({
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
      'changeset.list': () => {
        listCalls += 1
        return { changeSets: [summary('cs1', { status: listCalls > 1 ? 'applied' : 'pending' })] }
      },
      'changeset.get': () => {
        detailCalls += 1
        return { changeSet: detail('cs1', { createdAt: detailCalls }) }
      },
      'changeset.apply': () => {
        throw new RpcError('changeset.not_pending')
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().loadChangeSet('s1', 'cs1')
    expect(store.getState().changeSetDetails['cs1']?.createdAt).toBe(1)

    emit('s1', [
      ev('s1', 2, 'changeset.applied', {
        changeSetId: 'cs1',
        paths: ['src/a.ts'],
        checkpointCommit: 'b'.repeat(40),
      }),
    ])
    await vi.waitFor(() => expect(store.getState().changeSets['s1']?.[0]?.status).toBe('applied'))
    await vi.waitFor(() => expect(store.getState().changeSetDetails['cs1']?.createdAt).toBe(2))

    await expect(store.getState().applyChangeSet('s1', 'cs1')).resolves.toBeUndefined()
    expect(store.getState().changeSetErrors['cs1']).toEqual({ code: 'changeset.not_pending' })
  })
})

describe('skills (M3-08)', () => {
  const summary = (name = 'demo') => ({
    name,
    description: `${name} description.`,
    sha256: 'a'.repeat(64),
    source: 'user' as const,
    enabled: true,
    pinned: false,
    tokens: { index: 5, pinned: 12 },
    shadowed: false,
    hasScripts: false,
    files: [],
  })

  it('lists, reads, picks, installs, toggles and uninstalls skills', async () => {
    const { api, calls } = fakeApi({
      'skill.list': (params: { projectId?: string }) => ({
        skills: [summary(params.projectId ?? 'global')],
      }),
      'skill.get': () => ({ ...summary(), markdown: '---\n', body: 'body' }),
      'skill.pickSource': () => ({ source: { kind: 'zip', path: '/tmp/demo.zip' } }),
      'skill.install': () => ({ installed: true, skill: summary() }),
      'skill.setEnabled': (input: object) => ({ ...summary(), ...input }),
      'skill.uninstall': () => ({}),
    })
    const store = createSessionStore(api)
    await expect(store.getState().listSkills()).resolves.toEqual([summary('global')])
    await expect(store.getState().listSkills('p1')).resolves.toEqual([summary('p1')])
    await expect(
      store.getState().getSkill({ name: 'demo', source: 'user' }),
    ).resolves.toMatchObject({ body: 'body' })
    await expect(store.getState().pickSkillSource('zip')).resolves.toEqual({
      kind: 'zip',
      path: '/tmp/demo.zip',
    })
    await expect(
      store.getState().installSkill({ kind: 'zip', path: '/tmp/demo.zip' }, true),
    ).resolves.toMatchObject({ installed: true })
    await expect(
      store.getState().setSkillEnabled({ name: 'demo', source: 'user', pinned: true }),
    ).resolves.toMatchObject({ pinned: true })
    await expect(store.getState().uninstallSkill('demo')).resolves.toBe(true)
    expect(calls).toContainEqual([
      'skill.install',
      { source: { kind: 'zip', path: '/tmp/demo.zip' }, confirm: true },
    ])
    expect(calls).toContainEqual([
      'skill.setEnabled',
      { name: 'demo', source: 'user', pinned: true },
    ])
  })

  it('treats a cancelled picker as no source and records failures', async () => {
    const { api } = fakeApi({
      'skill.pickSource': () => ({}),
      'skill.install': () => {
        throw new RpcError('skills.duplicate', { name: 'demo' })
      },
      'skill.uninstall': () => {
        throw new RpcError('skills.not_found', { name: 'demo' })
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().pickSkillSource('directory')).resolves.toBeUndefined()
    await expect(
      store.getState().installSkill({ kind: 'directory', path: '/tmp/demo' }, true),
    ).resolves.toBeUndefined()
    expect(store.getState().error).toEqual({ code: 'skills.duplicate', params: { name: 'demo' } })
    await expect(store.getState().uninstallSkill('demo')).resolves.toBe(false)
    expect(store.getState().error).toEqual({ code: 'skills.not_found', params: { name: 'demo' } })
  })
})

describe('inactive and failing commands', () => {
  it('rejects actions without a selected session', async () => {
    const { api } = fakeApi()
    const store = createSessionStore(api)
    await expect(store.getState().compactSession()).resolves.toBe(false)
    await expect(store.getState().sendPrompt('hello')).resolves.toBe(false)
    await expect(store.getState().sendPrompt('   ')).resolves.toBe(false)
    await expect(store.getState().approvePlan('plan')).resolves.toBe(false)
    await expect(store.getState().replan('plan', 'feedback')).resolves.toBe(false)
    await expect(store.getState().abandonPlan('plan')).resolves.toBe(false)
    await expect(store.getState().resolveApproval('a1', 'allow_once')).resolves.toBe(false)
  })

  it('reports compacted, nothing-to-compact, and failure separately', async () => {
    const compactedApi = fakeApi({ 'session.compact': () => ({ compacted: true }) }).api
    const compacted = createSessionStore(compactedApi)
    compacted.setState({ activeSessionId: 's1' })
    await expect(compacted.getState().compactSession()).resolves.toBe(true)

    const emptyApi = fakeApi({ 'session.compact': () => ({ compacted: false }) }).api
    const empty = createSessionStore(emptyApi)
    empty.setState({ activeSessionId: 's1' })
    await expect(empty.getState().compactSession()).resolves.toBe(false)

    const failingApi = fakeApi({
      'session.compact': () => {
        throw new RpcError('run.busy')
      },
    }).api
    const failing = createSessionStore(failingApi)
    failing.setState({ activeSessionId: 's1' })
    await expect(failing.getState().compactSession()).resolves.toBeUndefined()
  })

  it('clears awaiting and returns false when requests fail', async () => {
    const { api } = fakeApi({
      'session.subscribe': () => ({ events: [created('s1')], lastSeq: 1 }),
      'session.prompt': () => undefined,
      'plan.approve': () => {
        throw new RpcError('run.busy')
      },
      'plan.replan': () => undefined,
      'plan.abandon': () => undefined,
      'approval.pending': () => undefined,
      'settings.get': () => undefined,
      'project.list': () => ({}),
      'project.update': () => undefined,
      'project.remove': () => undefined,
      'provider.models': () => ({ ok: true, models: [] }),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')

    await expect(store.getState().sendPrompt('hello')).resolves.toBe(false)
    await expect(store.getState().approvePlan('plan')).resolves.toBe(false)
    await expect(store.getState().replan('plan', 'again')).resolves.toBe(false)
    await expect(store.getState().abandonPlan('plan')).resolves.toBe(false)
    await expect(store.getState().resolveApproval('a1', 'deny', '  ')).resolves.toBe(true)
    await expect(store.getState().loadSettings()).resolves.toBeUndefined()
    await store.getState().refreshProjects()
    await expect(store.getState().updateProject('p1', { name: 'x' })).resolves.toBeUndefined()
    await expect(store.getState().removeProject('p1')).resolves.toBe(false)
    const provider = {
      id: 'p',
      kind: 'openai' as const,
      displayName: 'P',
      baseUrl: 'https://example.com',
      models: [],
    }
    await expect(store.getState().fetchModels(provider)).resolves.toEqual({ ok: true, models: [] })
  })

  it('updates one project without touching the others', async () => {
    const a = {
      projectId: 'p1',
      name: 'A',
      path: '/a',
      createdAt: 1,
      sessionCount: 0,
      readAgentsMd: true,
      enableProjectSkills: false,
    }
    const b = { ...a, projectId: 'p2', name: 'B', path: '/b' }
    const { api } = fakeApi({
      'project.list': () => ({ projects: [a, b] }),
      'project.update': ({ projectId }: { projectId: string }) => ({
        ...(projectId === 'p2' ? b : a),
        name: 'Renamed',
      }),
    })
    const store = createSessionStore(api)
    await store.getState().refreshProjects()
    await store.getState().updateProject('p2', { name: 'Renamed' })
    expect(store.getState().projects.map((project) => project.name)).toEqual(['A', 'Renamed'])
  })

  it('reloads projects after removal so the seeded default project appears immediately', async () => {
    const a = {
      projectId: 'p1',
      name: 'A',
      path: '/a',
      createdAt: 1,
      sessionCount: 0,
    }
    const fallback = {
      projectId: 'default-project',
      name: 'Default Project',
      path: '/app/default-project',
      createdAt: 2,
      sessionCount: 0,
      isDefault: true,
    }
    let removed = false
    const { api } = fakeApi({
      'project.list': () => ({ projects: removed ? [fallback] : [a] }),
      'project.remove': () => {
        removed = true
        return {}
      },
    })
    const store = createSessionStore(api)
    await store.getState().refreshProjects()

    await expect(store.getState().removeProject('p1')).resolves.toBe(true)
    expect(store.getState().projects).toEqual([fallback])
  })
})

describe('activity center', () => {
  const snapshot = {
    approvals: [
      {
        approvalId: 'a1',
        sessionId: 's1',
        sessionTitle: '修复登录',
        runId: 'r1',
        agent: { id: 'builtin.coder', version: 1 },
        toolName: 'run_command',
        toolCategory: 'execute',
        kind: 'tool',
        summary: 'npm install',
        reasonCode: 'permission.ask',
        matchedRuleIds: [],
        requestedAt: 10,
      },
    ],
    running: [],
    completed: [],
    counts: { approvals: 1, running: 0 },
  }

  it('loads snapshots, refreshes on push, resolves approvals, and forwards opens', async () => {
    const { api, calls, emitChannel } = fakeApi({
      'activity.list': () => snapshot,
      'activity.resolve': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().refreshActivity()
    expect(store.getState().activity).toEqual(snapshot)
    expect(store.getState().activityLoading).toBe(false)

    emitChannel('activity.changed', {})
    await vi.waitFor(() =>
      expect(calls.filter(([method]) => method === 'activity.list')).toHaveLength(2),
    )
    expect(store.getState().activityLoading).toBe(false)

    await expect(store.getState().resolveActivity('a1', 'allow_session', '  ')).resolves.toBe(true)
    expect(calls).toContainEqual([
      'activity.resolve',
      { approvalId: 'a1', decision: 'allow_session' },
    ])

    const opened: string[] = []
    const off = store.getState().onActivityOpen(({ sessionId }) => opened.push(sessionId))
    emitChannel('activity.open', { sessionId: 's1' })
    expect(opened).toEqual(['s1'])
    off()
  })

  it('does not toggle activityLoading on background refreshes when a snapshot exists', async () => {
    const { api } = fakeApi({
      'activity.list': () => snapshot,
    })
    const store = createSessionStore(api)
    await store.getState().refreshActivity({ showLoading: true })
    expect(store.getState().activity).toEqual(snapshot)

    const refresh = store.getState().refreshActivity()
    expect(store.getState().activityLoading).toBe(false)
    await refresh
    expect(store.getState().activityLoading).toBe(false)
  })

  it('records activity load failures without clearing a previous snapshot', async () => {
    const { api } = fakeApi({
      'activity.list': () => {
        throw new RpcError('activity.failed')
      },
    })
    const store = createSessionStore(api)
    await store.getState().refreshActivity()
    expect(store.getState().activity).toBeUndefined()
    expect(store.getState().activityLoading).toBe(false)
    expect(store.getState().activityError?.code).toBe('activity.failed')
  })

  it('subscribes to command output, appends pushes and unsubscribes', async () => {
    const command = {
      commandId: 'cmd1',
      sessionId: 's1',
      runId: 'r1',
      command: 'npm run dev',
      cwd: '/work',
      startedAt: 10,
      status: 'running' as const,
    }
    const output = {
      command,
      chunks: [{ stream: 'stdout' as const, text: 'ready\n' }],
      omittedChars: 0,
    }
    const { api, calls, emitChannel } = fakeApi({
      'command.list': () => ({ commands: [command] }),
      'command.output': () => output,
      'command.subscribeOutput': () => ({ output, offset: 6 }),
      'command.unsubscribeOutput': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().refreshCommands()
    expect(store.getState().commands).toEqual([command])
    expect(store.getState().commandsLoading).toBe(false)

    await store.getState().subscribeCommandOutput('cmd1')
    expect(store.getState().commandOutputs.cmd1).toEqual(output)

    emitChannel('command.output', {
      commandId: 'cmd1',
      offset: 6,
      chunks: [{ stream: 'stdout', text: 'more\n' }],
      done: false,
    })
    await vi.waitFor(() =>
      expect(store.getState().commandOutputs.cmd1?.chunks).toEqual([
        { stream: 'stdout', text: 'ready\nmore\n' },
      ]),
    )

    // 缺口：offset 跳变时重新读取快照。
    emitChannel('command.output', {
      commandId: 'cmd1',
      offset: 100,
      chunks: [{ stream: 'stdout', text: 'gap\n' }],
      done: false,
    })
    await vi.waitFor(() =>
      expect(calls.filter(([method]) => method === 'command.output')).toHaveLength(1),
    )

    // 生命周期通知只刷新列表，不再整段重读输出。
    emitChannel('command.changed', { commandId: 'cmd1' })
    await vi.waitFor(() =>
      expect(calls.filter(([method]) => method === 'command.list')).toHaveLength(2),
    )
    expect(calls.filter(([method]) => method === 'command.output')).toHaveLength(1)

    store.getState().unsubscribeCommandOutput('cmd1')
    expect(calls.some(([method]) => method === 'command.unsubscribeOutput')).toBe(true)
  })
})

describe('user questions', () => {
  const pending = {
    questionId: 'q1',
    toolCallId: 'tc1',
    questions: [{ id: 'a', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }],
  }
  const subscribe = ({ sessionId }: { sessionId: string }) => ({
    events: [created(sessionId)],
    lastSeq: 1,
  })

  it('answers the active session and reloads the pending list', async () => {
    const { api, calls, emitChannel } = fakeApi({
      'session.subscribe': subscribe,
      'approval.pending': () => ({ approvals: [] }),
      'question.pending': () => ({ questions: [pending] }),
      'question.resolve': () => ({ resolved: true }),
    })
    const store = createSessionStore(api)
    // 没有选中的会话：什么也不做
    expect(await store.getState().resolveQuestion('q1', { cancelled: true })).toBe(false)

    await store.getState().selectSession('s1')
    expect(store.getState().questions['s1']).toEqual([pending])

    const answers = [{ questionId: 'a', selected: ['A'] }]
    expect(await store.getState().resolveQuestion('q1', { answers })).toBe(true)
    expect(calls).toContainEqual([
      'question.resolve',
      { sessionId: 's1', questionId: 'q1', answers },
    ])
    // 取消只回传 cancelled，不带空答案
    expect(await store.getState().resolveQuestion('q1', { cancelled: true })).toBe(true)
    expect(calls).toContainEqual([
      'question.resolve',
      { sessionId: 's1', questionId: 'q1', cancelled: true },
    ])

    const before = calls.filter(([method]) => method === 'question.pending').length
    emitChannel('question.changed', { sessionId: 's1' })
    await vi.waitFor(() =>
      expect(calls.filter(([method]) => method === 'question.pending')).toHaveLength(before + 1),
    )
  })

  it('keeps only the latest approvals/questions response when earlier requests resolve later (P1-12)', async () => {
    const approval = (approvalId: string) => ({
      approvalId,
      toolCallId: `call-${approvalId}`,
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      tool: { name: 'run_command', category: 'execute', trust: 'builtin' as const },
      input: { command: 'npm test' },
      targets: { command: 'npm test' },
      kind: 'tool' as const,
      preview: { summary: 'Run npm test', command: 'npm test' },
      reasonCode: 'permission.category_default',
      matchedRuleIds: [],
    })
    const approvalResolvers: ((value: unknown) => void)[] = []
    const questionResolvers: ((value: unknown) => void)[] = []
    let approvalCalls = 0
    let questionCalls = 0
    const { api, emitChannel } = fakeApi({
      'session.subscribe': subscribe,
      'approval.pending': () => {
        approvalCalls += 1
        // 选中会话时的第一次读取立即返回；之后的读取挂起，由测试控制返回顺序。
        if (approvalCalls === 1) return { approvals: [approval('initial')] }
        return new Promise((resolve) => approvalResolvers.push(resolve))
      },
      'question.pending': () => {
        questionCalls += 1
        if (questionCalls === 1) return { questions: [{ ...pending, questionId: 'initial' }] }
        return new Promise((resolve) => questionResolvers.push(resolve))
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(store.getState().approvals['s1']?.map((item) => item.approvalId)).toEqual(['initial'])

    emitChannel('approval.changed', { sessionId: 's1' })
    emitChannel('question.changed', { sessionId: 's1' })
    emitChannel('approval.changed', { sessionId: 's1' })
    emitChannel('question.changed', { sessionId: 's1' })
    await vi.waitFor(() => expect(approvalResolvers).toHaveLength(2))
    await vi.waitFor(() => expect(questionResolvers).toHaveLength(2))
    // 较新的请求先返回；较早的请求晚返回。
    approvalResolvers[1]!({ approvals: [approval('new')] })
    questionResolvers[1]!({ questions: [{ ...pending, questionId: 'new' }] })
    await vi.waitFor(() =>
      expect(store.getState().approvals['s1']?.map((item) => item.approvalId)).toEqual(['new']),
    )
    approvalResolvers[0]!({ approvals: [approval('old')] })
    questionResolvers[0]!({ questions: [{ ...pending, questionId: 'old' }] })
    await vi.waitFor(() =>
      expect(store.getState().questions['s1']?.map((item) => item.questionId)).toEqual(['new']),
    )
    // 较早的请求晚返回：不覆盖较新的列表
    expect(store.getState().approvals['s1']?.map((item) => item.approvalId)).toEqual(['new'])
    expect(store.getState().questions['s1']?.map((item) => item.questionId)).toEqual(['new'])
  })
})

describe('memory proposals (M7-03)', () => {
  const subscribe = ({ sessionId }: { sessionId: string }) => ({
    events: [created(sessionId)],
    lastSeq: 1,
  })

  it('sends accept and reject for the active session only', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': subscribe,
      'approval.pending': () => ({ approvals: [] }),
      'question.pending': () => ({ questions: [] }),
      'memory.respond': () => ({}),
    })
    const store = createSessionStore(api)
    expect(await store.getState().resolveMemory('m1', 'accept')).toBe(false)

    await store.getState().selectSession('s1')
    expect(await store.getState().resolveMemory('m1', 'accept')).toBe(true)
    expect(await store.getState().resolveMemory('m2', 'reject')).toBe(true)
    expect(calls).toContainEqual([
      'memory.respond',
      { sessionId: 's1', memoryId: 'm1', action: 'accept' },
    ])
    expect(calls).toContainEqual([
      'memory.respond',
      { sessionId: 's1', memoryId: 'm2', action: 'reject' },
    ])
  })

  it('reports a failed response without throwing', async () => {
    const { api } = fakeApi({
      'session.subscribe': subscribe,
      'approval.pending': () => ({ approvals: [] }),
      'question.pending': () => ({ questions: [] }),
      'memory.respond': () => {
        throw new RpcError('memory.not_found')
      },
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    expect(await store.getState().resolveMemory('m1', 'accept')).toBe(false)
  })

  it('responds for an explicit session, the active one, or a legacy entry without a session', async () => {
    const { api, calls } = fakeApi({
      'session.subscribe': subscribe,
      'approval.pending': () => ({ approvals: [] }),
      'question.pending': () => ({ questions: [] }),
      'memory.respond': () => ({}),
    })
    const store = createSessionStore(api)

    expect(await store.getState().respondMemory('m1', 'accept', 's9')).toBe(true)
    expect(calls).toContainEqual([
      'memory.respond',
      { sessionId: 's9', memoryId: 'm1', action: 'accept' },
    ])

    await store.getState().selectSession('s1')
    expect(await store.getState().respondMemory('m2', 'reject')).toBe(true)
    expect(calls).toContainEqual([
      'memory.respond',
      { sessionId: 's1', memoryId: 'm2', action: 'reject' },
    ])

    // 管理界面处理遗留提议：没有显式会话，也没有选中会话时不带 sessionId。
    const legacy = createSessionStore(api)
    expect(await legacy.getState().respondMemory('m3', 'accept')).toBe(true)
    expect(calls).toContainEqual(['memory.respond', { memoryId: 'm3', action: 'accept' }])
  })

  it('reports a failed management response without throwing', async () => {
    const { api } = fakeApi({
      'session.subscribe': subscribe,
      'approval.pending': () => ({ approvals: [] }),
      'question.pending': () => ({ questions: [] }),
      'memory.respond': () => {
        throw new RpcError('memory.not_found')
      },
    })
    const store = createSessionStore(api)
    expect(await store.getState().respondMemory('m1', 'accept')).toBe(false)
  })
})

describe('memory management (M7-04)', () => {
  const entry = {
    memoryId: 'm1',
    scope: 'project' as const,
    projectId: 'p1',
    content: '用 pnpm',
    status: 'active' as const,
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user' as const,
    createdAt: 1,
    updatedAt: 1,
  }

  it('lists, updates and deletes through the API', async () => {
    const { api, calls } = fakeApi({
      'memory.list': () => ({ entries: [entry] }),
      'memory.update': () => ({ entry: { ...entry, content: 'new' } }),
      'memory.create': () => ({ entry: { ...entry, memoryId: 'm2', content: '新约定' } }),
      'memory.pin': () => ({ entry: { ...entry, pinned: true } }),
      'memory.delete': () => ({}),
      'memory.embeddingStatus': () => ({ configured: true, indexed: 1, total: 2 }),
      'memory.testEmbedding': () => ({ ok: true, dims: 3 }),
    })
    const store = createSessionStore(api)
    expect(await store.getState().listMemories()).toEqual([entry])
    expect(await store.getState().listMemories({ scope: 'project', status: 'active' })).toEqual([
      entry,
    ])
    expect(calls).toContainEqual(['memory.list', { scope: 'project', status: 'active' }])
    expect(await store.getState().updateMemory('m1', 'new')).toBe(true)
    expect(calls).toContainEqual(['memory.update', { memoryId: 'm1', content: 'new' }])
    expect(
      await store.getState().createMemory({ scope: 'global', content: '新约定' }),
    ).toMatchObject({
      memoryId: 'm2',
    })
    expect(calls).toContainEqual(['memory.create', { scope: 'global', content: '新约定' }])
    expect(
      await store.getState().createMemory({
        scope: 'project',
        content: '项目约定',
        sessionId: 's1',
        projectId: 'p1',
        importance: 0.8,
      }),
    ).toMatchObject({ memoryId: 'm2' })
    expect(calls).toContainEqual([
      'memory.create',
      {
        scope: 'project',
        content: '项目约定',
        sessionId: 's1',
        projectId: 'p1',
        importance: 0.8,
      },
    ])
    expect(await store.getState().pinMemory('m1', true)).toBe(true)
    expect(calls).toContainEqual(['memory.pin', { memoryId: 'm1', pinned: true }])
    expect(await store.getState().deleteMemory('m1', 's1')).toBe(true)
    expect(calls).toContainEqual(['memory.delete', { memoryId: 'm1', sessionId: 's1' }])
    expect(await store.getState().getMemoryEmbeddingStatus()).toEqual({
      configured: true,
      indexed: 1,
      total: 2,
    })
    expect(
      await store.getState().testMemoryEmbedding({
        providerId: 'openai',
        modelId: 'text-embedding-3-small',
      }),
    ).toEqual({ ok: true, dims: 3 })
  })

  it('reports failures without throwing', async () => {
    const { api } = fakeApi({
      'memory.list': () => {
        throw new RpcError('rpc.internal')
      },
      'memory.update': () => {
        throw new RpcError('memory.not_found')
      },
      'memory.create': () => {
        throw new RpcError('rpc.internal')
      },
      'memory.pin': () => {
        throw new RpcError('memory.not_found')
      },
      'memory.delete': () => {
        throw new RpcError('memory.not_found')
      },
    })
    const store = createSessionStore(api)
    expect(await store.getState().listMemories()).toBeUndefined()
    expect(await store.getState().updateMemory('m1', 'x')).toBe(false)
    expect(await store.getState().createMemory({ scope: 'global', content: 'x' })).toBeUndefined()
    expect(await store.getState().pinMemory('m1', true)).toBe(false)
    expect(await store.getState().deleteMemory('m1')).toBe(false)
  })
})

describe('首屏请求合并（single-flight）', () => {
  /** 手动控制返回时机，用来观察同一 tick 里的并发调用。 */
  function deferred<T>() {
    let settle!: (value: T) => void
    const promise = new Promise<T>((resolve) => {
      settle = resolve
    })
    return { promise, settle }
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('settings.get 并发只发一次，读到的设置写入状态', async () => {
    const gate = deferred<unknown>()
    const { api, calls } = fakeApi({ 'settings.get': () => gate.promise })
    const store = createSessionStore(api)

    const first = store.getState().loadSettings()
    const second = store.getState().loadSettings()
    gate.settle({ locale: 'zh-CN' })
    await Promise.all([first, second])

    expect(calls.filter(([method]) => method === 'settings.get')).toHaveLength(1)
    expect(store.getState().settings).toEqual({ locale: 'zh-CN' })
  })

  it('project.list 在列表为空时并发只发一次，之后仍可重新读取', async () => {
    const gate = deferred<unknown>()
    let requests = 0
    const { api, calls } = fakeApi({
      'project.list': () => {
        requests += 1
        return requests === 1
          ? gate.promise
          : { projects: [{ projectId: 'p1', name: 'P', path: '/' }] }
      },
    })
    const store = createSessionStore(api)

    const first = store.getState().refreshProjects()
    const second = store.getState().refreshProjects()
    gate.settle({ projects: [{ projectId: 'p0', name: 'P0', path: '/' }] })
    await Promise.all([first, second])
    expect(calls.filter(([method]) => method === 'project.list')).toHaveLength(1)

    // 列表非空后的刷新仍会重新请求（mutation 后需要最新数据）。
    await store.getState().refreshProjects()
    expect(calls.filter(([method]) => method === 'project.list')).toHaveLength(2)
    expect(store.getState().projects.map((project) => project.projectId)).toEqual(['p1'])
  })

  it('较慢的 project.list 不会覆盖较新的 project.update 信任状态', async () => {
    const gate = deferred<unknown>()
    const untrusted = {
      projectId: 'p1',
      name: 'P',
      path: '/demo',
      createdAt: 1,
      trustState: 'unknown' as const,
    }
    const trusted = { ...untrusted, trustState: 'trusted' as const }
    const { api } = fakeApi({
      'project.list': () => gate.promise,
      'project.update': () => trusted,
    })
    const store = createSessionStore(api)
    store.setState({ projects: [untrusted] })
    const refresh = store.getState().refreshProjects()
    const updated = store.getState().updateProject('p1', { trustState: 'trusted' })
    gate.settle({ projects: [untrusted] })
    await Promise.all([refresh, updated])
    expect(store.getState().projects[0]?.trustState).toBe('trusted')
  })

  it('skill.list 同一项目并发只发一次，不同项目分别请求', async () => {
    const gate = deferred<unknown>()
    const { api, calls } = fakeApi({ 'skill.list': () => gate.promise })
    const store = createSessionStore(api)

    const first = store.getState().listSkills('p1')
    const second = store.getState().listSkills('p1')
    const other = store.getState().listSkills('p2')
    gate.settle({ skills: [] })
    await Promise.all([first, second, other])

    const methods = calls.filter(([method]) => method === 'skill.list')
    expect(methods).toHaveLength(2)
    expect(methods).toContainEqual(['skill.list', { projectId: 'p1' }])
    expect(methods).toContainEqual(['skill.list', { projectId: 'p2' }])
  })

  it('slashCommand.list 同一工作区并发只发一次，失败返回 undefined（M13-02）', async () => {
    const gate = deferred<unknown>()
    let fail = false
    const { api, calls } = fakeApi({
      'slashCommand.list': (_params: { workspacePath?: string }) => {
        if (fail) throw new RpcError('slash_command.invalid_frontmatter')
        return gate.promise
      },
    })
    const store = createSessionStore(api)
    const first = store.getState().listSlashCommands({ workspacePath: '/work' })
    const second = store.getState().listSlashCommands({ workspacePath: '/work' })
    gate.settle({
      commands: [
        {
          name: 'review',
          description: 'Review',
          source: 'project',
          shadowed: false,
        },
      ],
    })
    await expect(Promise.all([first, second])).resolves.toEqual([
      [{ name: 'review', description: 'Review', source: 'project', shadowed: false }],
      [{ name: 'review', description: 'Review', source: 'project', shadowed: false }],
    ])
    expect(calls.filter(([method]) => method === 'slashCommand.list')).toEqual([
      ['slashCommand.list', { workspacePath: '/work' }],
    ])
    fail = true
    await expect(
      store.getState().listSlashCommands({ workspacePath: '/work' }),
    ).resolves.toBeUndefined()
    expect(calls.filter(([method]) => method === 'slashCommand.list')).toHaveLength(2)
  })

  it('drops a pending activity refresh when the store is disposed', async () => {
    vi.useFakeTimers()
    try {
      const { api, calls, emitChannel } = fakeApi({
        'activity.list': () => ({
          approvals: [],
          running: [],
          completed: [],
          counts: { approvals: 0, running: 0 },
        }),
      })
      const store = createSessionStore(api)
      emitChannel('activity.changed', {})
      store.getState().dispose()
      await vi.advanceTimersByTimeAsync(ACTIVITY_REFRESH_COALESCE_MS)
      expect(calls.filter(([method]) => method === 'activity.list')).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('debounces activity.changed before refreshing', async () => {
    vi.useFakeTimers()
    try {
      const { api, calls, emitChannel } = fakeApi({
        'activity.list': () => ({
          approvals: [],
          running: [],
          completed: [],
          counts: { approvals: 0, running: 0 },
        }),
      })
      createSessionStore(api)
      for (let i = 0; i < 5; i++) emitChannel('activity.changed', {})
      expect(calls.filter(([method]) => method === 'activity.list')).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(499)
      expect(calls.filter(([method]) => method === 'activity.list')).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      await vi.runOnlyPendingTimersAsync()
      expect(calls.filter(([method]) => method === 'activity.list')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('activity.list 并发时合并，并在完成后补一次刷新', async () => {
    const gates = [deferred<unknown>(), deferred<unknown>()]
    let requests = 0
    const { api, calls } = fakeApi({
      'activity.list': () => {
        const gate = gates[requests]!
        requests += 1
        return gate.promise
      },
    })
    const store = createSessionStore(api)
    const empty = {
      approvals: [],
      running: [],
      completed: [],
      counts: { approvals: 0, running: 0 },
    }

    const first = store.getState().refreshActivity()
    const second = store.getState().refreshActivity()
    gates[0]!.settle(empty)
    await Promise.all([first, second])
    // 进行中的再次请求不会立刻发，而是在完成后补一次。
    await flush()
    expect(calls.filter(([method]) => method === 'activity.list')).toHaveLength(2)
    gates[1]!.settle(empty)
    await flush()
    expect(calls.filter(([method]) => method === 'activity.list')).toHaveLength(2)
    expect(store.getState().activityLoading).toBe(false)
  })
})

describe('provider icon actions (ADR-0050)', () => {
  it('asks for each icon source once and treats failures as no icon', async () => {
    const { api, calls } = fakeApi({
      'providerIcon.resolve': (params: never) => {
        if ((params as { homepage?: string }).homepage === 'https://down.example') {
          throw new Error('offline')
        }
        return { dataUrl: 'data:image/png;base64,AAAA' }
      },
    })
    const store = createSessionStore(api)
    const source = { homepage: 'https://acme.example' }
    const [a, b] = await Promise.all([
      store.getState().providerIcon(source),
      store.getState().providerIcon({ ...source }),
    ])
    expect(a).toBe('data:image/png;base64,AAAA')
    expect(b).toBe(a)
    expect(calls.filter(([method]) => method === 'providerIcon.resolve')).toHaveLength(1)
    expect(
      await store.getState().providerIcon({ homepage: 'https://down.example' }),
    ).toBeUndefined()
    expect(store.getState().error).toBeUndefined()
  })
})

describe('view cache retention', () => {
  const loaderStubs = {
    'approval.pending': () => ({ approvals: [] }),
    'question.pending': () => ({ questions: [] }),
    'changes.list': () => ({ changes: [] }),
    'changeset.list': () => ({ changeSets: [] }),
  }

  const subscribeSnapshot = (sessionId: string, text: string) => {
    const view = reduceSessionEvents(createSessionView(sessionId), [
      created(sessionId),
      user(sessionId, 2, text),
    ])
    return {
      events: [],
      lastSeq: view.lastSeq,
      snapshot: { seq: view.lastSeq, version: 1, payload: encodeSessionView(view) },
    }
  }

  it('keeps the session the user just left when switching away', async () => {
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': ({ sessionId }: { sessionId: string }) =>
        subscribeSnapshot(sessionId, `body-${sessionId}`),
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().selectSession('s2')
    expect(store.getState().views['s1']?.messages[0]?.content).toEqual([
      { type: 'text', text: 'body-s1' },
    ])
  })

  it('evicts cached views beyond the recent-opened LRU while keeping the active session', async () => {
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': ({ sessionId }: { sessionId: string }) =>
        subscribeSnapshot(sessionId, sessionId),
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    for (const sessionId of ['s1', 's2', 's3', 's4', 's5']) {
      await store.getState().selectSession(sessionId)
    }
    expect(store.getState().activeSessionId).toBe('s5')
    expect(store.getState().views['s1']).toBeUndefined()
    expect(store.getState().views['s2']).toBeUndefined()
    expect(store.getState().views['s3']).toBeDefined()
    expect(store.getState().views['s4']).toBeDefined()
    expect(store.getState().views['s5']).toBeDefined()
  })

  it('retains watched sessions when they fall outside the recent-opened LRU', async () => {
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': ({ sessionId }: { sessionId: string }) =>
        subscribeSnapshot(sessionId, sessionId),
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    for (const sessionId of ['s1', 's2', 's3', 's4', 's5']) {
      await store.getState().selectSession(sessionId)
    }
    expect(store.getState().views['s1']).toBeUndefined()
    await store.getState().watchSession('s1')
    await store.getState().selectSession('s6')
    expect(store.getState().views['s1']).toBeDefined()
    expect(store.getState().views['s2']).toBeUndefined()
  })

  it('reloads an evicted session through subscribe snapshot after clearing prefetch dedupe', async () => {
    let prefetchSubscribes = 0
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': ({ sessionId }: { sessionId: string }) => {
        if (sessionId === 'stale') prefetchSubscribes += 1
        return subscribeSnapshot(sessionId, `content-${sessionId}`)
      },
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    for (const sessionId of ['s1', 's2', 's3', 's4', 'stale', 's6', 's7', 's8']) {
      await store.getState().selectSession(sessionId)
    }
    expect(store.getState().views['stale']).toBeUndefined()
    prefetchSubscribes = 0
    await store.getState().prefetchSessionView('stale')
    expect(prefetchSubscribes).toBe(1)
    expect(store.getState().views['stale']?.messages[0]?.content).toEqual([
      { type: 'text', text: 'content-stale' },
    ])
    await store.getState().selectSession('fresh-active')
    expect(store.getState().views['stale']).toBeUndefined()
    prefetchSubscribes = 0
    await store.getState().prefetchSessionView('stale')
    expect(prefetchSubscribes).toBe(1)
  })
})

describe('hover prefetch race with selectSession', () => {
  const loaderStubs = {
    'approval.pending': () => ({ approvals: [] }),
    'question.pending': () => ({ questions: [] }),
    'changes.list': () => ({ changes: [] }),
    'changeset.list': () => ({ changeSets: [] }),
  }

  it('keeps the active subscription and view when select beats hover prefetch subscribe', async () => {
    let releasePrefetchSubscribe!: () => void
    const view = reduceSessionEvents(createSessionView('s1'), [
      created('s1'),
      user('s1', 2, 'hover-body'),
    ])
    const { api, calls } = fakeApi({
      ...loaderStubs,
      'session.subscribe': (params: { sessionId: string; restoreWorkspace?: boolean }) => {
        if (params.restoreWorkspace === false) {
          return new Promise((resolve) => {
            releasePrefetchSubscribe = () =>
              resolve({
                events: [],
                lastSeq: view.lastSeq,
                snapshot: { seq: view.lastSeq, version: 1, payload: encodeSessionView(view) },
              })
          })
        }
        return { events: [created('s1'), user('s1', 2, 'live')], lastSeq: 2 }
      },
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    const prefetch = store.getState().prefetchSessionView('s1')
    await Promise.resolve()
    const select = store.getState().selectSession('s1')
    await vi.waitFor(() => expect(releasePrefetchSubscribe).toBeDefined())
    releasePrefetchSubscribe()
    await Promise.all([prefetch, select])
    expect(store.getState().activeSessionId).toBe('s1')
    expect(store.getState().views['s1']?.messages).toHaveLength(1)
    const unsubscribes = calls.filter(
      ([method, params]) =>
        method === 'session.unsubscribe' &&
        typeof params === 'object' &&
        params !== null &&
        'sessionId' in params &&
        (params as { sessionId: string }).sessionId === 's1',
    )
    expect(unsubscribes).toHaveLength(0)
  })

  it('ignores duplicate hover prefetch while the first subscribe is in flight', async () => {
    let release!: () => void
    let subscribeCalls = 0
    const view = reduceSessionEvents(createSessionView('s1'), [created('s1')])
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': (params: { restoreWorkspace?: boolean }) => {
        if (params.restoreWorkspace === false) {
          subscribeCalls += 1
          return new Promise((resolve) => {
            release = () =>
              resolve({
                events: [],
                lastSeq: view.lastSeq,
                snapshot: { seq: view.lastSeq, version: 1, payload: encodeSessionView(view) },
              })
          })
        }
        return { events: [], lastSeq: 0 }
      },
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    const first = store.getState().prefetchSessionView('s1')
    await Promise.resolve()
    await store.getState().prefetchSessionView('s1')
    expect(subscribeCalls).toBe(1)
    release()
    await first
  })

  it('drops a stale hover prefetch when a newer row is hovered', async () => {
    let releaseFirst!: () => void
    const view = reduceSessionEvents(createSessionView('s1'), [created('s1')])
    const view2 = reduceSessionEvents(createSessionView('s2'), [created('s2')])
    const { api, calls } = fakeApi({
      ...loaderStubs,
      'session.subscribe': (params: { sessionId: string; restoreWorkspace?: boolean }) => {
        if (params.restoreWorkspace === false && params.sessionId === 's1') {
          return new Promise((resolve) => {
            releaseFirst = () =>
              resolve({
                events: [],
                lastSeq: view.lastSeq,
                snapshot: { seq: view.lastSeq, version: 1, payload: encodeSessionView(view) },
              })
          })
        }
        if (params.restoreWorkspace === false) {
          return {
            events: [],
            lastSeq: view2.lastSeq,
            snapshot: { seq: view2.lastSeq, version: 1, payload: encodeSessionView(view2) },
          }
        }
        return { events: [], lastSeq: 0 }
      },
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    const stale = store.getState().prefetchSessionView('s1')
    await store.getState().prefetchSessionView('s2')
    await vi.waitFor(() => expect(releaseFirst).toBeDefined())
    releaseFirst()
    await stale
    expect(store.getState().views['s1']).toBeUndefined()
    expect(store.getState().views['s2']).toBeDefined()
    expect(calls).toContainEqual(['session.unsubscribe', { sessionId: 's1' }])
  })

  it('does not hover-prefetch a watched session', async () => {
    let prefetchSubscribes = 0
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': (params: { restoreWorkspace?: boolean }) => {
        if (params.restoreWorkspace === false) prefetchSubscribes += 1
        return { events: [created('s1')], lastSeq: 1 }
      },
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().watchSession('s1')
    prefetchSubscribes = 0
    await store.getState().prefetchSessionView('s1')
    expect(prefetchSubscribes).toBe(0)
  })

  it('unsubscribes when hover prefetch subscribe returns without a snapshot', async () => {
    const { api, calls } = fakeApi({
      ...loaderStubs,
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().prefetchSessionView('s1')
    expect(calls).toContainEqual(['session.unsubscribe', { sessionId: 's1' }])
  })
})

describe('hover prefetch view cache', () => {
  const loaderStubs = {
    'approval.pending': () => ({ approvals: [] }),
    'question.pending': () => ({ questions: [] }),
    'changes.list': () => ({ changes: [] }),
    'changeset.list': () => ({ changeSets: [] }),
  }

  const subscribeSnapshot = (sessionId: string) => {
    const view = reduceSessionEvents(createSessionView(sessionId), [created(sessionId)])
    return {
      events: [],
      lastSeq: view.lastSeq,
      snapshot: { seq: view.lastSeq, version: 1, payload: encodeSessionView(view) },
    }
  }

  it('does not accumulate views when many sessions are hover-prefetched without switching', async () => {
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': ({ sessionId }: { sessionId: string }) => subscribeSnapshot(sessionId),
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('active')
    for (let index = 1; index <= 20; index += 1) {
      await store.getState().prefetchSessionView(`hover-${index}`)
    }
    const viewIds = Object.keys(store.getState().views)
    expect(viewIds).toContain('active')
    expect(viewIds).toContain('hover-20')
    expect(viewIds).not.toContain('hover-1')
    expect(viewIds.length).toBeLessThanOrEqual(2)
  })
})

describe('prefetchSessionView', () => {
  const loaderStubs = {
    'approval.pending': () => ({ approvals: [] }),
    'question.pending': () => ({ questions: [] }),
    'changes.list': () => ({ changes: [] }),
    'changeset.list': () => ({ changeSets: [] }),
  }

  it('reuses cached view when subscribe returns metadata-only snapshot', async () => {
    const view = reduceSessionEvents(createSessionView('s1'), [created('s1')])
    let secondSubscribe = false
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': ({ afterSeq }: { afterSeq: number }) => {
        if (afterSeq === 0) {
          return {
            events: [],
            lastSeq: view.lastSeq,
            snapshot: { seq: view.lastSeq, version: 1, payload: encodeSessionView(view) },
          }
        }
        secondSubscribe = true
        return { events: [], lastSeq: view.lastSeq, snapshot: { seq: view.lastSeq, version: 1 } }
      },
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().selectSession('s1')
    await store.getState().selectSession(undefined)
    await store.getState().selectSession('s1')
    expect(secondSubscribe).toBe(true)
    expect(store.getState().views['s1']?.lastSeq).toBe(view.lastSeq)
  })

  it('prefetches once and keeps the projection in the store', async () => {
    const view = reduceSessionEvents(createSessionView('s1'), [created('s1')])
    let subscribeCalls = 0
    const { api } = fakeApi({
      ...loaderStubs,
      'session.subscribe': () => {
        subscribeCalls += 1
        return {
          events: [],
          lastSeq: view.lastSeq,
          snapshot: { seq: view.lastSeq, version: 1, payload: encodeSessionView(view) },
        }
      },
      'session.unsubscribe': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().prefetchSessionView('s1')
    await store.getState().prefetchSessionView('s1')
    expect(subscribeCalls).toBe(1)
    expect(store.getState().views['s1']?.lastSeq).toBe(view.lastSeq)
  })
})
