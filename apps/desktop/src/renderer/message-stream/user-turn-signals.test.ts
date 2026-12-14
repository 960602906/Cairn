import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import * as agentToolExposure from './agent-tool-exposure.js'
import {
  runHadAssistantToolCallsBeforeTurn,
  userTurnFirstStreamProsePrefersThinking,
  userTurnHasExplicitInvokeToolCue,
  userTurnMayLeadToToolSteps,
  userTurnOrdinaryBodyReplyTurn,
  userTurnRequestsReplyOnly,
  userTurnRequestsResponseLanguage,
  userTurnStreamsBodyByUserConstraint,
  userTurnSuggestsToolWork,
  userTextReferencesWorkspace,
} from './user-turn-signals.js'

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const view = (events: EventEnvelope[]) => reduceSessionEvents(createSessionView('s1'), events)

const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const model = { providerId: 'openai', modelId: 'gpt-test' }

const startWithPrompt = (prompt: string): EventEnvelope[] => [
  ev(1, 'session.created', {
    projectId: 'p1',
    projectPath: '/w',
    workspacePath: '/w',
    title: 'x',
  }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', {
    messageId: 'u1',
    content: [{ type: 'text', text: prompt }],
  }),
  ev(4, 'turn.started', {}),
]

describe('userTurnOrdinaryBodyReplyTurn', () => {
  it('treats English summarize prompts as ordinary when no workspace failure cues appear', () => {
    const session = view(startWithPrompt('summarize this change'))
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(true)
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
    ).toBe(false)
  })

  it('treats English implementation and parser-fix prompts as coding-shaped turns', () => {
    for (const prompt of [
      'implement message folding',
      'refactor the storage layer',
      'fix this bug in the parser',
    ]) {
      const session = view(startWithPrompt(prompt))
      expect(
        userTurnOrdinaryBodyReplyTurn(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(false)
      expect(
        userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
      ).toBe(true)
    }
  })

  it('treats Chinese explanation and introduction prompts as ordinary body turns', () => {
    for (const prompt of [
      '解释一下这段逻辑',
      '写一段项目说明',
      '帮我看看这个问题',
      '请用中文介绍一下这个项目的整体设计',
    ]) {
      const session = view(startWithPrompt(prompt))
      expect(
        userTurnOrdinaryBodyReplyTurn(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(true)
    }
  })

  it('treats very short Chinese continuation commands as coding continuation turns', () => {
    const session = view(startWithPrompt('改下吧'))
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })

  it('treats Chinese feasibility questions ending in 吗 as ordinary body turns', () => {
    const session = view(startWithPrompt('这个按钮可以放到右边吗'))
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(true)
  })

  it('treats long Chinese task prompts with the 把 construction as coding-shaped turns', () => {
    const session = view(startWithPrompt('把对话导航预览精简一下'))
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })

  it('returns false when the user message text is empty', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: '   ' }] }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })

  it('returns false when the turn has no user message', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })

  it('detects workspace-shaped user text as non-ordinary', () => {
    const session = view(startWithPrompt('check packages/i18n/locales'))
    expect(userTextReferencesWorkspace(session.messages, 't1')).toBe(true)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })
})

describe('userTurnRequestsResponseLanguage', () => {
  it('detects reply-language constraints without treating them as coding work', () => {
    const session = view(startWithPrompt('请用中文介绍一下这个项目的整体设计'))
    expect(userTurnRequestsResponseLanguage(session.messages, 't1')).toBe(true)
    expect(userTurnStreamsBodyByUserConstraint(session.messages, 't1')).toBe(true)
  })

  it('detects English reply-language instructions as conversational constraints', () => {
    const session = view(startWithPrompt('Reply in English about the project architecture.'))
    expect(userTurnRequestsResponseLanguage(session.messages, 't1')).toBe(true)
  })
})

describe('userTextReferencesWorkspace', () => {
  it('treats file-suffix cues without path segments as workspace references', () => {
    const session = view(startWithPrompt('check auth.ts'))
    expect(userTextReferencesWorkspace(session.messages, 't1')).toBe(true)
  })
})

describe('userTurnSuggestsToolWork', () => {
  it('returns true when the user message names a skill', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: [{ type: 'text', text: 'run the review' }],
        skills: [{ name: 'review' }],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(userTurnHasExplicitInvokeToolCue(session.messages, 't1', session.runs.r1)).toBe(true)
  })

  it('returns true when the user message originated from a goal', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: [{ type: 'text', text: 'summarize this change' }],
        origin: 'goal',
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(userTurnHasExplicitInvokeToolCue(session.messages, 't1', session.runs.r1)).toBe(true)
  })

  it('returns true for unattended runs even without user invoke cues', () => {
    const session = view(startWithPrompt('summarize this change'))
    const run = { ...session.runs.r1!, mode: 'unattended' as const }
    expect(userTurnSuggestsToolWork(session.messages, 't1', run)).toBe(true)
    expect(userTurnHasExplicitInvokeToolCue(session.messages, 't1', run)).toBe(true)
  })
})

describe('userTurnFirstStreamProsePrefersThinking', () => {
  it('returns false when the run exposes no tools', () => {
    const session = view(startWithPrompt('implement message folding'))
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    try {
      expect(
        userTurnFirstStreamProsePrefersThinking(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('userTurnMayLeadToToolSteps', () => {
  it('returns false when the run is missing and the user turn is informational', () => {
    const session = view(startWithPrompt('summarize this change'))
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't1', undefined, session.messages, 'r1'),
    ).toBe(false)
  })

  it('returns false when the run exposes no tools and the turn is not informational', () => {
    const session = view(startWithPrompt('改下吧'))
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    try {
      expect(
        userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
      ).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('runHadAssistantToolCallsBeforeTurn', () => {
  it('ignores assistant tool calls that belong to the same turn', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: '你好' }] }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [{ type: 'text', text: 'hi' }],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
    ])
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't1', 'r1')).toBe(false)
  })

  it('treats any prior assistant tool use as history when the turn id is missing', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: '你好' }] }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [{ type: 'text', text: 'hi' }],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
    ])
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, undefined, 'r1')).toBe(true)
  })

  it('ignores assistant tool calls that belong to another run', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
    ])
    const crossRun = {
      ...session,
      messages: [
        ...session.messages,
        {
          role: 'assistant' as const,
          messageId: 'a-x',
          runId: 'r-other',
          turnId: 't9',
          seq: 99,
          ts: 99,
          content: [{ type: 'text' as const, text: 'x' }],
          toolCalls: [{ id: 'tc-x', name: 'read_file', input: { path: 'a.ts' } }],
          model,
          incomplete: false,
          reasoning: undefined,
        },
      ],
    } as SessionView
    expect(runHadAssistantToolCallsBeforeTurn(crossRun.messages, 't1', 'r1')).toBe(false)
  })

  it('returns false when no assistant used tools on the run', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'a', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
    ]) as SessionView
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't1', 'r1')).toBe(false)
    expect(userTurnRequestsReplyOnly(session.messages, 't1')).toBe(false)
  })
})
