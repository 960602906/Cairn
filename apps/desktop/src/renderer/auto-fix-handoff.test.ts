import { describe, expect, it } from 'vitest'
import { createSessionView, type SessionView, type ToolCallView } from '@cairn/core'
import type { AutoFixStatus } from '@cairn/protocol'
import {
  WATCH_PULL_REQUEST_TOOL_NAME,
  autoFixHandoffDisplayStatus,
  autoFixHandoffOpenTarget,
  autoFixHandoffSidebarActive,
  findWatchForHandoff,
  parseWatchPullRequestInput,
  resolveAutoFixHandoff,
  resolveAutoFixPanelSelection,
  resolveWatchFromSelection,
  sessionAutoFixHandoffs,
  sessionAutoFixIdleWatches,
} from './auto-fix-handoff.js'

const watchTool = (patch: Partial<ToolCallView> = {}): ToolCallView => ({
  toolCallId: 'tc-watch',
  runId: 'r1',
  turnId: 't1',
  name: WATCH_PULL_REQUEST_TOOL_NAME,
  input: { repo: '960602906/Cairn', prNumber: 409 },
  status: 'completed',
  requestedAt: 10,
  output: [{ type: 'text', text: 'Watching' }],
  display: undefined,
  sandbox: undefined,
  truncated: false,
  error: undefined,
  cancelReason: undefined,
  durationMs: 12,
  ...patch,
})

const watchRecord = (
  patch: Partial<AutoFixStatus['watches'][number]> = {},
): AutoFixStatus['watches'][number] => ({
  watchId: 'w1',
  repo: '960602906/Cairn',
  prNumber: 409,
  projectPath: '/other/workspace',
  triggers: ['ci'],
  maxAttempts: 3,
  enabled: true,
  attempts: 0,
  createdAt: 1,
  ...patch,
})

describe('auto-fix handoff helpers', () => {
  it('parses watch_pull_request input', () => {
    expect(parseWatchPullRequestInput({ repo: 'o/r', prNumber: 3 })).toEqual({
      repo: 'o/r',
      prNumber: 3,
    })
    expect(parseWatchPullRequestInput({ repo: '', prNumber: 1 })).toBeUndefined()
    expect(parseWatchPullRequestInput({ repo: 'o/r', prNumber: 0 })).toBeUndefined()
    expect(parseWatchPullRequestInput({ repo: 'o/r', prNumber: 2.5 })).toBeUndefined()
    expect(parseWatchPullRequestInput(null)).toBeUndefined()
  })

  it('collects one handoff per PR from successful tools', () => {
    const base = createSessionView('s1')
    const view = {
      ...base,
      info: { ...base.info!, projectPath: '/w/cairn' },
      tools: {
        a: watchTool({ toolCallId: 'a', requestedAt: 20, turnId: 't2' }),
        b: watchTool({ toolCallId: 'b', requestedAt: 5, turnId: 't1' }),
        c: watchTool({
          toolCallId: 'c',
          input: { repo: 'o/other', prNumber: 7 },
          turnId: 't3',
          requestedAt: 30,
        }),
      },
    } as SessionView
    const autofix = {
      paused: false,
      watches: [
        watchRecord({
          watchId: 'w1',
          repo: '960602906/Cairn',
          prNumber: 409,
          projectPath: '/w/cairn',
        }),
        watchRecord({ watchId: 'w2', repo: 'o/other', prNumber: 7, projectPath: '/w/cairn' }),
      ],
      jobs: [],
    } as AutoFixStatus
    const handoffs = sessionAutoFixHandoffs(view, autofix)
    expect(handoffs).toHaveLength(2)
    expect(handoffs[0]?.key).toBe('w1')
    expect(handoffs[0]?.turnId).toBe('t1')
    expect(handoffs[1]?.key).toBe('w2')
  })

  it('maps terminal job statuses for card copy', () => {
    const job = {
      jobId: 'j',
      watchId: 'w',
      trigger: 'ci' as const,
      signature: 's',
      attempt: 1,
      createdAt: 1,
      updatedAt: 2,
    }
    expect(autoFixHandoffDisplayStatus(undefined, { ...job, status: 'pushed' })).toBe(
      'watch_stopped',
    )
    expect(autoFixHandoffDisplayStatus(watchRecord(), { ...job, status: 'pushed' })).toBe('pushed')
    expect(autoFixHandoffDisplayStatus(watchRecord({ enabled: false }), undefined)).toBe(
      'watch_stopped',
    )
    expect(autoFixHandoffDisplayStatus(undefined, undefined)).toBe('watch_stopped')
    expect(autoFixHandoffDisplayStatus(watchRecord(), undefined)).toBe('watching')
    expect(autoFixHandoffDisplayStatus(watchRecord(), undefined, true)).toBe('watch_paused')
  })

  it('derives display status and open targets', () => {
    const watch = watchRecord({ watchId: 'w1', repo: 'o/r', prNumber: 12, projectPath: '/w' })
    expect(autoFixHandoffDisplayStatus(watch, undefined)).toBe('watching')
    expect(
      autoFixHandoffDisplayStatus(watch, {
        jobId: 'j1',
        watchId: 'w1',
        trigger: 'ci',
        signature: 's',
        status: 'running',
        attempt: 1,
        createdAt: 1,
        updatedAt: 2,
      }),
    ).toBe('running')

    const handoff = { key: 'w1', turnId: 't1', repo: 'o/r', prNumber: 12 }
    const autofix = {
      paused: false,
      watches: [watch],
      jobs: [
        {
          jobId: 'j1',
          watchId: 'w1',
          sessionId: 'fix-1',
          trigger: 'ci' as const,
          signature: 'sig',
          status: 'pushed' as const,
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }
    expect(autoFixHandoffOpenTarget(handoff, autofix, '/w')).toEqual({
      repo: 'o/r',
      prNumber: 12,
      watchId: 'w1',
      jobId: 'j1',
      sessionId: 'fix-1',
    })
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: 'w1',
        jobId: undefined,
        sessionId: undefined,
        repo: 'o/r',
        prNumber: 12,
      }),
    ).toBe(true)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: undefined,
        jobId: 'j1',
        sessionId: undefined,
        repo: 'o/r',
        prNumber: 12,
      }),
    ).toBe(true)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'plan', {
        watchId: 'w1',
        jobId: undefined,
        sessionId: undefined,
        repo: 'o/r',
        prNumber: 12,
      }),
    ).toBe(false)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: 'w-missing',
        jobId: undefined,
        sessionId: undefined,
        repo: 'o/r',
        prNumber: 12,
      }),
    ).toBe(true)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: 'w-missing',
        jobId: 'j1',
        sessionId: undefined,
        repo: 'other/repo',
        prNumber: 99,
      }),
    ).toBe(true)
  })

  it('ignores failed tools and resolves watches across project paths', () => {
    const base = createSessionView('s1')
    const view = {
      ...base,
      info: { ...base.info!, projectPath: '/w/cairn-autofix-test' },
      tools: {
        ok: watchTool(),
        bad: watchTool({ status: 'failed', error: { code: 'x' } }),
        junk: watchTool({ name: 'other_tool' }),
        badInput: watchTool({ input: { repo: 'only-repo' } }),
      },
    } as SessionView
    expect(sessionAutoFixHandoffs(view, undefined)).toHaveLength(1)
    const stored = watchRecord({ projectPath: '/Users/me/cairn-run' })
    expect(
      findWatchForHandoff(
        { repo: '960602906/Cairn', prNumber: 409 },
        [stored],
        '/w/cairn-autofix-test',
      ),
    ).toEqual(stored)
    const handoff = sessionAutoFixHandoffs(view, { paused: false, watches: [stored], jobs: [] })[0]!
    expect(handoff.key).toBe('w1')
    expect(
      resolveAutoFixHandoff(
        handoff,
        { paused: false, watches: [stored], jobs: [] },
        view.info?.projectPath,
      ).watch,
    ).toEqual(stored)
    expect(
      autoFixHandoffOpenTarget(
        handoff,
        { paused: false, watches: [stored], jobs: [] },
        view.info?.projectPath,
      ).watchId,
    ).toBe('w1')
  })

  it('resolves sidebar watches from id or repo and pr', () => {
    const watches = [watchRecord({ watchId: 'w9', repo: 'a/b', prNumber: 3 })]
    expect(
      resolveWatchFromSelection(watches, '/w', {
        watchId: 'w9',
        jobId: undefined,
        sessionId: undefined,
        repo: undefined,
        prNumber: undefined,
      }),
    ).toEqual(watches[0])
    expect(
      resolveWatchFromSelection(watches, '/w', {
        watchId: undefined,
        jobId: undefined,
        sessionId: undefined,
        repo: 'a/b',
        prNumber: 3,
      }),
    ).toEqual(watches[0])
    expect(
      autoFixHandoffSidebarActive(
        { key: 'w9', turnId: 't', repo: 'a/b', prNumber: 3 },
        { paused: false, watches, jobs: [] },
        '/w',
        'autofix',
        {
          watchId: undefined,
          jobId: undefined,
          sessionId: undefined,
          repo: 'other',
          prNumber: 9,
        },
      ),
    ).toBe(false)
  })

  it('handles missing autofix, errored tools, and duplicate pr tool calls', () => {
    const base = createSessionView('s1')
    const view = {
      ...base,
      info: { ...base.info!, projectPath: '/w' },
      tools: {
        ok: watchTool({ requestedAt: 5, turnId: 't-earlier' }),
        dup: watchTool({ toolCallId: 'dup', requestedAt: 50, turnId: 't-later' }),
        errored: watchTool({
          toolCallId: 'err',
          status: 'completed',
          error: { code: 'watch_failed' },
        }),
      },
    } as SessionView
    expect(sessionAutoFixHandoffs(view, undefined)).toHaveLength(1)
    expect(sessionAutoFixHandoffs(view, undefined)[0]?.turnId).toBe('t-earlier')
    const handoff = sessionAutoFixHandoffs(view, undefined)[0]!
    expect(resolveAutoFixHandoff(handoff, undefined, '/w')).toEqual({
      watch: undefined,
      latestJob: undefined,
    })
    const bare = { ...base, tools: {} } as SessionView
    expect(sessionAutoFixHandoffs(bare, { paused: false, watches: [], jobs: [] })).toEqual([])
    const noTools = { ...base, tools: undefined } as unknown as SessionView
    expect(sessionAutoFixHandoffs(noTools, { paused: false, watches: [], jobs: [] })).toEqual([])
  })

  it('matches sidebar selection by session id and watch id fallback', () => {
    const handoff = { key: 'w1', turnId: 't1', repo: 'o/r', prNumber: 12 }
    const autofix = {
      paused: false,
      watches: [watchRecord({ watchId: 'w1', repo: 'o/r', prNumber: 12 })],
      jobs: [
        {
          jobId: 'j1',
          watchId: 'w1',
          sessionId: 'fix-session',
          trigger: 'ci' as const,
          signature: 'sig',
          status: 'running' as const,
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: undefined,
        jobId: undefined,
        sessionId: 'fix-session',
        repo: undefined,
        prNumber: undefined,
      }),
    ).toBe(true)
    const watches = [watchRecord({ watchId: 'w1', repo: 'o/r', prNumber: 12 })]
    expect(
      resolveWatchFromSelection(watches, '/w', {
        watchId: 'missing',
        jobId: undefined,
        sessionId: undefined,
        repo: 'o/r',
        prNumber: 12,
      }),
    ).toEqual(watches[0])
  })

  it('lists idle session watches for background tasks', () => {
    const base = createSessionView('s1')
    const view = {
      ...base,
      info: { ...base.info!, projectPath: '/w' },
      tools: { ok: watchTool() },
    } as SessionView
    const autofix = { paused: false, watches: [watchRecord()], jobs: [] } as AutoFixStatus
    expect(sessionAutoFixIdleWatches(view, undefined)).toEqual([])
    expect(sessionAutoFixIdleWatches(view, {} as AutoFixStatus)).toEqual([])
    expect(
      sessionAutoFixIdleWatches(view, { watches: [watchRecord()] } as unknown as AutoFixStatus).map(
        (w) => w.watchId,
      ),
    ).toEqual(['w1'])
    expect(sessionAutoFixIdleWatches(view, autofix).map((w) => w.watchId)).toEqual(['w1'])
    expect(
      sessionAutoFixIdleWatches(view, {
        ...autofix,
        watches: [watchRecord({ enabled: false })],
      }),
    ).toHaveLength(0)
    expect(
      sessionAutoFixIdleWatches(view, {
        ...autofix,
        jobs: [
          {
            jobId: 'j1',
            watchId: 'w1',
            sessionId: 's-fix',
            trigger: 'ci',
            signature: 'sig',
            status: 'running',
            attempt: 1,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      }),
    ).toHaveLength(0)
  })

  it('resolves panel selection from watch, job, or fallback targets', () => {
    const jobs: AutoFixStatus['jobs'] = [
      {
        jobId: 'j1',
        watchId: 'w1',
        sessionId: 's-fix-1',
        trigger: 'ci',
        signature: 'sig',
        status: 'running',
        attempt: 1,
        createdAt: 1,
        updatedAt: 2,
      },
    ]
    expect(resolveAutoFixPanelSelection(undefined)).toEqual({
      watchId: undefined,
      jobId: undefined,
      sessionId: undefined,
      repo: undefined,
      prNumber: undefined,
    })
    expect(
      resolveAutoFixPanelSelection(jobs, {
        autoFixWatchId: 'w1',
        autoFixRepo: 'o/r',
        autoFixPrNumber: 12,
      }),
    ).toEqual({
      watchId: 'w1',
      jobId: 'j1',
      sessionId: 's-fix-1',
      repo: 'o/r',
      prNumber: 12,
    })
    expect(
      resolveAutoFixPanelSelection(jobs, {
        autoFixJobId: 'j1',
        autoFixSessionId: 'explicit-session',
      }),
    ).toEqual({
      watchId: undefined,
      jobId: 'j1',
      sessionId: 'explicit-session',
      repo: undefined,
      prNumber: undefined,
    })
    expect(
      resolveAutoFixPanelSelection(jobs, {
        autoFixWatchId: 'w1',
        autoFixJobId: 'j-stale',
        autoFixSessionId: 's-stale',
      }),
    ).toEqual({
      watchId: 'w1',
      jobId: 'j1',
      sessionId: 's-fix-1',
      repo: undefined,
      prNumber: undefined,
    })
    expect(
      resolveAutoFixPanelSelection(
        [
          {
            jobId: 'j-old',
            watchId: 'w-old',
            sessionId: 's-old',
            trigger: 'ci',
            signature: 'sig-old',
            status: 'failed',
            attempt: 1,
            createdAt: 1,
            updatedAt: 2,
            detail: 'PR #390',
          },
        ],
        {
          autoFixWatchId: 'w-new',
          autoFixRepo: '960602906/Cairn',
          autoFixPrNumber: 421,
        },
      ),
    ).toEqual({
      watchId: 'w-new',
      jobId: undefined,
      sessionId: undefined,
      repo: '960602906/Cairn',
      prNumber: 421,
    })
  })

  it('does not borrow another watch’s job when the selected watch has none yet', () => {
    const jobs: AutoFixStatus['jobs'] = [
      {
        jobId: 'j-424',
        watchId: 'w-424',
        sessionId: 's-424',
        trigger: 'ci',
        signature: 'sig',
        status: 'running',
        attempt: 2,
        createdAt: 1,
        updatedAt: 2,
      },
    ]
    expect(
      resolveAutoFixPanelSelection(jobs, {
        autoFixWatchId: 'w-425',
        autoFixRepo: 'o/r',
        autoFixPrNumber: 425,
      }),
    ).toEqual({
      watchId: 'w-425',
      jobId: undefined,
      sessionId: undefined,
      repo: 'o/r',
      prNumber: 425,
    })
  })
})
