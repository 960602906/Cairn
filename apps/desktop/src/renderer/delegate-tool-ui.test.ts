import { describe, expect, it } from 'vitest'
import { createSessionView, type SessionView } from '@cairn/core'
import {
  childRunIdFromDelegateOutput,
  delegateAgentAppearance,
  delegateAgentDisplayName,
  delegateAgentId,
  delegateTaskLine,
  delegationStatusForToolCall,
  matchDelegationRunId,
  resolveDelegateOpenRunId,
} from './delegate-tool-ui.js'
import { isStreamMessage as streamFilter } from './message-stream/model.js'

describe('delegate-tool-ui', () => {
  it('reads agent and task fields from delegate input', () => {
    expect(delegateAgentId({ agent: 'builtin.explorer' })).toBe('builtin.explorer')
    expect(delegateAgentId({ agent: '' })).toBeUndefined()
    expect(delegateTaskLine({ task: '  read tree  ' })).toBe('read tree')
    expect(delegateTaskLine({ task: '   ' })).toBeUndefined()
  })

  it('parses childRunId from delegate JSON output', () => {
    expect(childRunIdFromDelegateOutput(JSON.stringify({ childRunId: 'child-9' }))).toBe('child-9')
    expect(childRunIdFromDelegateOutput('not-json')).toBeUndefined()
  })

  it('keeps partial catalog appearance when only icon or color is set', () => {
    expect(
      delegateAgentAppearance('user.a', [
        {
          agentId: 'user.a',
          name: { 'en-US': 'A' },
          description: {},
          version: 1,
          status: 'published',
          source: 'user',
          archived: false,
          hasDraft: false,
          modelMode: 'inherit',
          icon: 'bot',
          updatedAt: 1,
        },
      ]),
    ).toEqual({ icon: 'bot' })
  })

  it('falls back to builtin icon tokens when the catalog entry is missing', () => {
    expect(delegateAgentAppearance('builtin.explorer', [])).toMatchObject({
      icon: 'sparkles',
      color: 'agent-green',
    })
  })

  it('matches delegations by agent and task for navigation before output arrives', () => {
    const view = {
      delegations: [
        {
          childRunId: 'c1',
          parentRunId: 'r1',
          agent: { id: 'builtin.explorer', version: 1 },
          task: 'read tree',
          workspace: 'shared',
          workspacePath: undefined,
          turnId: undefined,
          createdAt: 1,
          completed: undefined,
        },
      ],
    } as unknown as SessionView
    expect(matchDelegationRunId(view, { agent: 'builtin.explorer', task: 'read tree' })).toBe('c1')
    expect(
      resolveDelegateOpenRunId(view, { agent: 'builtin.explorer', task: 'read tree' }, undefined),
    ).toBe('c1')
    expect(
      resolveDelegateOpenRunId(
        view,
        { agent: 'builtin.explorer', task: 'read tree' },
        JSON.stringify({ childRunId: 'c9' }),
      ),
    ).toBe('c9')
  })

  it('matches delegations by agent id when the task line is missing', () => {
    const view = {
      delegations: [
        {
          childRunId: 'c2',
          parentRunId: 'r1',
          agent: { id: 'builtin.explorer', version: 1 },
          task: 'any',
          workspace: 'shared',
          workspacePath: undefined,
          turnId: undefined,
          createdAt: 2,
          completed: undefined,
        },
      ],
    } as unknown as SessionView
    expect(matchDelegationRunId(view, { agent: 'builtin.explorer' })).toBe('c2')
  })

  it('derives compact card status from delegation completion first', () => {
    const view = {
      delegations: [
        {
          childRunId: 'c1',
          parentRunId: 'r1',
          agent: { id: 'builtin.explorer', version: 1 },
          task: 'read tree',
          workspace: 'shared',
          workspacePath: undefined,
          turnId: undefined,
          createdAt: 1,
          completed: { status: 'completed' },
        },
      ],
    } as unknown as SessionView
    expect(
      delegationStatusForToolCall(view, 'c1', {
        toolCallId: 'tc',
        runId: 'r1',
        turnId: undefined,
        name: 'delegate',
        status: 'running',
        input: {},
        requestedAt: 0,
        output: undefined,
        display: undefined,
        sandbox: undefined,
        truncated: false,
        error: undefined,
        cancelReason: undefined,
        durationMs: undefined,
      }),
    ).toBe('completed')
    expect(
      delegationStatusForToolCall(view, 'c-missing', {
        toolCallId: 'tc2',
        runId: 'r1',
        turnId: undefined,
        name: 'delegate',
        status: 'failed',
        input: {},
        requestedAt: 0,
        output: undefined,
        display: undefined,
        sandbox: undefined,
        truncated: false,
        error: undefined,
        cancelReason: undefined,
        durationMs: undefined,
      }),
    ).toBe('failed')
  })

  it('resolves display names through the agent catalog', () => {
    const name = delegateAgentDisplayName(
      'builtin.explorer',
      [
        {
          agentId: 'builtin.explorer',
          name: { 'zh-CN': '代码探索员' },
          description: {},
          version: 1,
          status: 'published',
          source: 'builtin',
          archived: false,
          hasDraft: false,
          modelMode: 'inherit',
          updatedAt: 1,
        },
      ],
      'zh-CN',
      (id) => id,
    )
    expect(name).toBe('代码探索员')
  })
})

describe('isStreamMessage', () => {
  const view = {
    ...createSessionView('s1'),
    runs: {
      root: { runId: 'root', parentRunId: undefined },
      child: { runId: 'child', parentRunId: 'root' },
    },
    messages: [
      {
        messageId: 'u',
        role: 'user',
        runId: 'child',
        seq: 1,
        content: [{ type: 'text', text: 'task' }],
      },
      {
        messageId: 'a',
        role: 'assistant',
        runId: 'child',
        seq: 2,
        content: [{ type: 'text', text: 'done' }],
        toolCalls: [],
      },
      {
        messageId: 'r',
        role: 'assistant',
        runId: 'root',
        seq: 3,
        content: [{ type: 'text', text: 'summary' }],
        toolCalls: [],
      },
    ],
  } as unknown as SessionView

  it('hides child-run messages from the root stream', () => {
    expect(streamFilter(view.messages[0]!, view.runs)).toBe(false)
    expect(streamFilter(view.messages[1]!, view.runs)).toBe(false)
    expect(streamFilter(view.messages[2]!, view.runs)).toBe(true)
  })

  it('shows only the scoped child run in the delegation panel', () => {
    expect(streamFilter(view.messages[0]!, view.runs, 'child')).toBe(true)
    expect(streamFilter(view.messages[2]!, view.runs, 'child')).toBe(false)
  })

  it('hides child-run messages from the root stream when only delegations list the child', () => {
    const runs = {
      root: { runId: 'root', parentRunId: undefined },
    }
    const delegations = [{ childRunId: 'child', parentRunId: 'root' }]
    expect(
      streamFilter(
        {
          messageId: 'a',
          role: 'assistant',
          runId: 'child',
          seq: 1,
          content: [{ type: 'text', text: 'leak' }],
          toolCalls: [],
        } as never,
        runs as never,
        undefined,
        delegations as never,
      ),
    ).toBe(false)
  })
})
