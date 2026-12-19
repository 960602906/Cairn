import { describe, expect, it } from 'vitest'
import { createSessionView, type LiveMessageView, type SessionView } from '@cairn/core'
import {
  approvalsAwaitingForStream,
  isDelegationStream,
  isRootStreamRun,
  liveMessagesForStream,
  showMainSessionStreamChrome,
} from './delegation-stream.js'

describe('delegation stream invariants', () => {
  const watchTool = {
    toolCallId: 'tc-watch',
    runId: 'r-root',
    turnId: 't-root',
    name: 'read_file',
    input: { repo: 'o/r', prNumber: 421 },
    status: 'completed' as const,
    requestedAt: 1,
    output: [{ type: 'text' as const, text: 'ok' }],
    display: undefined,
    sandbox: undefined,
    truncated: false,
    error: undefined,
    cancelReason: undefined,
    durationMs: 1,
  }

  const view = {
    ...createSessionView('s1'),
    info: { ...createSessionView('s1').info!, projectPath: '/w' },
    runs: {
      'r-root': { runId: 'r-root', parentRunId: undefined },
      'r-child': { runId: 'r-child', parentRunId: 'r-root' },
    },
    tools: { 'tc-watch': watchTool },
    messages: [
      {
        messageId: 'a-root',
        role: 'assistant' as const,
        runId: 'r-root',
        turnId: 't-root',
        seq: 1,
        ts: 1,
        content: [{ type: 'text' as const, text: 'watching' }],
        toolCalls: [{ id: 'tc-watch', name: 'read_file', input: watchTool.input }],
        model: { providerId: 'p', modelId: 'm' },
      },
      {
        messageId: 'u-child',
        role: 'user' as const,
        runId: 'r-child',
        turnId: 't-child',
        seq: 2,
        ts: 2,
        content: [{ type: 'text' as const, text: '子任务' }],
      },
    ],
  } as unknown as SessionView

  it('treats main-session chrome as off in a delegation stream', () => {
    expect(isDelegationStream(undefined)).toBe(false)
    expect(isDelegationStream('r-child')).toBe(true)
    expect(isDelegationStream('')).toBe(true)
    expect(showMainSessionStreamChrome(undefined)).toBe(true)
    expect(showMainSessionStreamChrome('r-child')).toBe(false)
  })

  it('scopes live messages and approvals to the child run', () => {
    const live: LiveMessageView[] = [
      {
        messageId: 'l-root',
        runId: 'r-root',
        turnId: 't-root',
        startedAt: 1,
        lastDeltaSeq: 0,
        text: '',
        reasoning: 'think',
      },
      {
        messageId: 'l-child',
        runId: 'r-child',
        turnId: 't-child',
        startedAt: 2,
        lastDeltaSeq: 0,
        text: '',
        reasoning: '',
      },
    ]
    expect(liveMessagesForStream(live, undefined, view.runs)).toEqual([live[0]])
    expect(liveMessagesForStream(live, 'r-child').map((item) => item.messageId)).toEqual([
      'l-child',
    ])
    expect(
      liveMessagesForStream(live, undefined, undefined, [
        {
          childRunId: 'r-child',
          parentRunId: 'r-root',
          agent: { id: 'a', version: 1 },
          task: 't',
          workspace: 'shared',
          workspacePath: undefined,
          turnId: 't-root',
          createdAt: 1,
          completed: undefined,
        },
      ]),
    ).toEqual([live[0]])
    expect([...approvalsAwaitingForStream([{ toolCallId: 'tc-watch' }], view, 'r-child')]).toEqual(
      [],
    )
    expect([...approvalsAwaitingForStream([{ toolCallId: 'tc-watch' }], view, undefined)]).toEqual([
      'tc-watch',
    ])
    const childTool = { ...watchTool, toolCallId: 'tc-child', runId: 'r-child' }
    const childView = {
      ...view,
      tools: { ...view.tools, 'tc-child': childTool },
    } as unknown as SessionView
    expect([
      ...approvalsAwaitingForStream([{ toolCallId: 'tc-child' }], childView, 'r-child'),
    ]).toEqual(['tc-child'])
    expect(approvalsAwaitingForStream([], view, 'r-child').size).toBe(0)
    expect(approvalsAwaitingForStream(undefined, view, 'r-child').size).toBe(0)
    expect([...approvalsAwaitingForStream([{ toolCallId: 'nope' }], view, 'r-child')]).toEqual([])
  })

  it('treats a run as delegated when only delegations list it', () => {
    expect(isRootStreamRun('orphan-child', {}, [{ childRunId: 'orphan-child' } as never])).toBe(
      false,
    )
    expect(isRootStreamRun('orphan-child', {}, undefined)).toBe(true)
  })
})
