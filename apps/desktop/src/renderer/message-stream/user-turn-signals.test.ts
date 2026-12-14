import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import * as agentToolExposure from './agent-tool-exposure.js'
import {
  runHadAssistantToolCallsBeforeTurn,
  userTurnHasCodingWorkCue,
  userTurnFirstStreamProsePrefersThinking,
  userTurnHasExplicitInvokeToolCue,
  userTurnMayLeadToToolSteps,
  userTurnOrdinaryBodyReplyTurn,
  userTurnIsCasualOpener,
  userTurnRequestsReplyOnly,
  userTurnRequestsResponseLanguage,
  userTurnStreamsBodyByUserConstraint,
  userTurnSuggestsToolWork,
  userTurnRequestsVerbatimEcho,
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
  it('returns true when the run does not expose model tools even for Latin prompts', () => {
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    try {
      const session = view(startWithPrompt('implement folding'))
      expect(
        userTurnOrdinaryBodyReplyTurn(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('treats informational Latin prompts as ordinary body turns without routing by script alone', () => {
    for (const prompt of ['summarize this change', 'what does this project do']) {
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
      expect(
        userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
      ).toBe(false)
    }
  })

  it('treats mixed-script informational prompts as ordinary body turns', () => {
    const session = view(startWithPrompt('Cairn 是做什么的'))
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

  it('treats conversational CJK prompts on tool-capable agents as ordinary body turns', () => {
    for (const prompt of [
      '解释一下这段逻辑',
      '写一段项目说明',
      '帮我看看这个问题',
      '为什么界面会闪一下',
      '把这段话翻译成英文',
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

  it('does not treat short fresh coding continuations as ordinary on a tool-capable agent', () => {
    for (const prompt of ['改下吧', '继续改']) {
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
    }
  })

  it('treats Latin coding prompts as non-ordinary first streams', () => {
    for (const prompt of [
      'implement message folding',
      'refactor the storage layer',
      'fix this bug in the parser',
      'add a collapse button to the message list',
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
    }
  })

  it('treats short CJK continuation as non-ordinary only when earlier run steps invoked tools', () => {
    const session = view([
      ...startWithPrompt('改下吧').slice(0, 3),
      ev(3, 'message.user', {
        messageId: 'u0',
        content: [{ type: 'text', text: 'fix locale paths' }],
      }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a0',
        content: [{ type: 'text', text: 'scanning' }],
        toolCalls: [{ id: 'tc0', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'turn.completed', { durationMs: 1 }),
      ev(7, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: '改下吧' }] }, 't2'),
      ev(8, 'turn.started', {}, 't2'),
    ])
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't2',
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
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
    expect(userTextReferencesWorkspace(session.messages, 't1')).toBe(true)
    const configCue = view(startWithPrompt('update config.yaml values'))
    expect(userTextReferencesWorkspace(configCue.messages, 't1')).toBe(true)
  })
})

describe('userTurnMayLeadToToolSteps', () => {
  it('assumes tool work when the user message for the turn is missing', () => {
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
      userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
    ).toBe(true)
  })

  it('is false when the agent does not expose model tools', () => {
    vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    const session = view(startWithPrompt('hello'))
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
    ).toBe(false)
    vi.restoreAllMocks()
  })

  it('counts assistant tools anywhere in the run when the turn id is unknown', () => {
    const hydrated = view([
      ...startWithPrompt('continue'),
      ev(5, 'message.assistant.completed', {
        messageId: 'a0',
        content: [{ type: 'text', text: 'ok' }],
        toolCalls: [{ id: 'tc0', name: 'read_file', input: {} }],
        model,
      }),
    ])
    expect(runHadAssistantToolCallsBeforeTurn(hydrated.messages, undefined, 'r1')).toBe(true)
  })

  it('is true when the same run already completed a tool step in an earlier turn', () => {
    const session = view([
      ...startWithPrompt('first'),
      ev(5, 'message.assistant.completed', {
        messageId: 'a0',
        content: [{ type: 'text', text: 'ok' }],
        toolCalls: [{ id: 'tc0', name: 'read_file', input: {} }],
        model,
      }),
      ev(6, 'turn.completed', { durationMs: 1 }),
      ev(
        7,
        'message.user',
        { messageId: 'u2', content: [{ type: 'text', text: 'continue' }] },
        't2',
      ),
      ev(8, 'turn.started', {}, 't2'),
    ])
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't2', 'r1')).toBe(true)
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't2', session.runs.r1, session.messages, 'r1'),
    ).toBe(true)
  })
})

describe('userTurnStreamsBodyByUserConstraint', () => {
  it('detects reply-only, response-language, and greeting constraints', () => {
    expect(userTurnStreamsBodyByUserConstraint(view(startWithPrompt('你好')).messages, 't1')).toBe(
      true,
    )
    expect(userTurnRequestsReplyOnly(view(startWithPrompt('只回答一句话')).messages, 't1')).toBe(
      true,
    )
    expect(
      userTurnRequestsReplyOnly(
        view(startWithPrompt('Answer in one sentence without using tools.')).messages,
        't1',
      ),
    ).toBe(true)
    expect(
      userTurnRequestsResponseLanguage(
        view(startWithPrompt('请用中文介绍一下 Cairn')).messages,
        't1',
      ),
    ).toBe(true)
    expect(
      userTurnRequestsResponseLanguage(
        view(startWithPrompt('请用英文总结当前进度')).messages,
        't1',
      ),
    ).toBe(true)
  })
})

describe('userTurnFirstStreamProsePrefersThinking', () => {
  it('prefers thinking for tool-capable paths and defers to constraints for greetings', () => {
    const coding = view(startWithPrompt('add a collapse button to the message list'))
    expect(
      userTurnFirstStreamProsePrefersThinking(
        coding.messages,
        't1',
        coding.runs.r1,
        coding.messages,
        'r1',
      ),
    ).toBe(true)
    const greeting = view(startWithPrompt('你好'))
    expect(
      userTurnFirstStreamProsePrefersThinking(
        greeting.messages,
        't1',
        greeting.runs.r1,
        greeting.messages,
        'r1',
      ),
    ).toBe(false)
  })
})

describe('workspace and invoke cues', () => {
  it('marks workspace paths in user text as non-ordinary turns', () => {
    const session = view(startWithPrompt('fix packages/app/src/main.ts'))
    expect(
      userTurnHasExplicitInvokeToolCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(false)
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

describe('userTurnSuggestsToolWork', () => {
  it('returns true when no user message is present for the turn', () => {
    const session = view(startWithPrompt('hello'))
    expect(userTurnSuggestsToolWork([], 't1', session.runs.r1)).toBe(true)
  })

  it('is true for tool-capable agents even without explicit invoke cues', () => {
    const session = view(startWithPrompt('这个项目是做什么的'))
    expect(userTurnSuggestsToolWork(session.messages, 't1', session.runs.r1)).toBe(true)
  })

  it('is false when the agent does not expose tools', () => {
    vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    const session = view(startWithPrompt('这个项目是做什么的'))
    expect(userTurnSuggestsToolWork(session.messages, 't1', session.runs.r1)).toBe(false)
    vi.restoreAllMocks()
  })
})

describe('userTurnOrdinaryBodyReplyTurn edge cases', () => {
  it('treats long conversational CJK without coding markers as ordinary', () => {
    const session = view(startWithPrompt('这个按钮能不能放到右边'))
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

  it('returns false when only Latin coding verbs are present without workspace cues', () => {
    const session = view(startWithPrompt('implement message folding'))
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

  it('returns false for very short CJK prompts without informational markers', () => {
    const session = view(startWithPrompt('好的'))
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

describe('casual openers', () => {
  it('recognizes short afternoon greetings as body-stream cues', () => {
    const session = view(startWithPrompt('Hi!'))
    expect(userTurnIsCasualOpener(session.messages, 't1')).toBe(true)
    expect(userTurnStreamsBodyByUserConstraint(session.messages, 't1')).toBe(true)
  })
})

describe('verbatim echo detection', () => {
  it('returns false when the user did not ask for a verbatim echo', () => {
    const session = view(startWithPrompt('总结一下改动'))
    expect(userTurnRequestsVerbatimEcho(session.messages, 't1')).toBe(false)
  })

  it('returns true when the user asks to repeat text verbatim', () => {
    const session = view(startWithPrompt('请原样回复这句话：hello'))
    expect(userTurnRequestsVerbatimEcho(session.messages, 't1')).toBe(true)
  })
})

describe('userTurnHasExplicitInvokeToolCue', () => {
  it('treats attached skills as explicit invoke cues', () => {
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
        content: [{ type: 'text', text: 'run checklist' }],
        skills: ['code-review'],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnHasExplicitInvokeToolCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(true)
  })

  it('treats delegated agent picks as explicit invoke cues', () => {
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
        content: [{ type: 'text', text: 'review this' }],
        agents: [{ agentId: 'user.review', name: '审查员' }],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnHasExplicitInvokeToolCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(true)
  })

  it('treats @ directory mentions as explicit invoke cues', () => {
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
        content: [{ type: 'text', text: 'fix tests' }],
        mentions: [{ path: 'src', kind: 'dir' }],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnHasExplicitInvokeToolCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(true)
  })

  it('treats plan-origin user messages as invoke cues', () => {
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
        content: [{ type: 'text', text: 'execute step 2' }],
        origin: 'plan',
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnHasExplicitInvokeToolCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(true)
  })

  it('treats goal-origin user messages as invoke cues', () => {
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
        content: [{ type: 'text', text: 'ship it' }],
        origin: 'goal',
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnHasExplicitInvokeToolCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(true)
    expect(
      userTurnHasCodingWorkCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(true)
  })

  it('treats unattended runs and goal origins as invoke cues', () => {
    const unattended = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'unattended',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: 'run' }] }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnHasExplicitInvokeToolCue(
        unattended.messages,
        't1',
        unattended.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(true)
  })
})
