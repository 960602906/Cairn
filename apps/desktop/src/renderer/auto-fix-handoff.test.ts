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
  sessionAutoFixHandoffs,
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
        {
          watchId: 'w1',
          repo: '960602906/Cairn',
          prNumber: 409,
          projectPath: '/w/cairn',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 0,
          createdAt: 1,
        },
        {
          watchId: 'w2',
          repo: 'o/other',
          prNumber: 7,
          projectPath: '/w/cairn',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 0,
          createdAt: 1,
        },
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
    expect(autoFixHandoffDisplayStatus(undefined, { ...job, status: 'pushed' })).toBe('pushed')
    expect(autoFixHandoffDisplayStatus(undefined, { ...job, status: 'passed' })).toBe('passed')
    expect(autoFixHandoffDisplayStatus(undefined, { ...job, status: 'cancelled' })).toBe(
      'cancelled',
    )
  })

  it('derives display status and open targets', () => {
    const watch = {
      watchId: 'w1',
      repo: 'o/r',
      prNumber: 12,
      projectPath: '/w',
      triggers: ['ci' as const],
      maxAttempts: 3,
      enabled: true,
      attempts: 0,
      createdAt: 1,
    }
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
      watchId: 'w1',
      jobId: 'j1',
      sessionId: 'fix-1',
    })
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: 'w1',
        jobId: undefined,
        sessionId: undefined,
      }),
    ).toBe(true)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'plan', {
        watchId: 'w1',
        jobId: undefined,
        sessionId: undefined,
      }),
    ).toBe(false)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: undefined,
        jobId: 'j1',
        sessionId: undefined,
      }),
    ).toBe(true)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: undefined,
        jobId: undefined,
        sessionId: 'fix-1',
      }),
    ).toBe(true)
    expect(
      autoFixHandoffSidebarActive(handoff, autofix, '/w', 'autofix', {
        watchId: 'w-missing',
        jobId: undefined,
        sessionId: undefined,
      }),
    ).toBe(false)
  })

  it('ignores failed tools and mismatched project paths', () => {
    const base = createSessionView('s1')
    const view = {
      ...base,
      info: { ...base.info!, projectPath: '/w/cairn' },
      tools: {
        ok: watchTool(),
        bad: watchTool({ status: 'failed', error: { code: 'x', message: 'no' } }),
        junk: watchTool({ name: 'other_tool' }),
        badInput: watchTool({ input: { repo: 'only-repo' } }),
      },
    } as SessionView
    expect(sessionAutoFixHandoffs(view, undefined)).toHaveLength(1)
    expect(
      findWatchForHandoff(
        { repo: '960602906/Cairn', prNumber: 409 },
        [
          {
            watchId: 'w1',
            repo: '960602906/Cairn',
            prNumber: 409,
            projectPath: '/other',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1,
          },
        ],
        '/w/cairn',
      ),
    ).toBeUndefined()
  })
})
