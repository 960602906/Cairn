import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import * as agentToolExposure from './agent-tool-exposure.js'
import {
  runHadAssistantToolCallsBeforeTurn,
  runHadPriorUserWorkspaceCueInRun,
  userTextReferencesWorkspace,
  userTurnFirstStreamProsePrefersThinking,
  userTurnHasCodingWorkCue,
  userTurnHasExplicitInvokeToolCue,
  userTurnHasStructuralCodingHandoff,
  userTurnIsCasualOpener,
  userTurnMayLeadToToolSteps,
  userTurnOrdinaryBodyReplyTurn,
  userTurnRequestsReplyOnly,
  userTurnRequestsResponseLanguage,
  userTurnRequestsVerbatimEcho,
  userTurnStreamsBodyByUserConstraint,
  userTurnSuggestsToolWork,
} from './user-turn-signals.js'

const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const model = { providerId: 'openai', modelId: 'gpt-test' }
const text = (t: string) => [{ type: 'text' as const, text: t }]

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const view = (events: EventEnvelope[]) => reduceSessionEvents(createSessionView('s1'), events)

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
  ev(3, 'message.user', { messageId: 'u1', content: text(prompt) }),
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

  it('treats reply-only and response-language prompts as ordinary body turns', () => {
    for (const prompt of [
      'summarize this change; reply only without tools',
      'what does this project do — answer in one sentence without using tools',
      '请用中文介绍一下 Cairn 是做什么的',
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
      expect(
        userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
      ).toBe(false)
    }
  })

  it('treats casual greetings as ordinary via user constraints', () => {
    const session = view(startWithPrompt('你好'))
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

  it('does not treat fresh short turns as ordinary when they follow an earlier tool chain', () => {
    const session = view([
      ...startWithPrompt('改下吧').slice(0, 3),
      ev(3, 'message.user', {
        messageId: 'u0',
        content: [{ type: 'text', text: 'fix locale paths under packages/i18n/locales' }],
      }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a0',
        content: [{ type: 'text', text: 'ok' }],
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

  it('does not treat workspace-shaped prompts as ordinary', () => {
    for (const prompt of [
      'implement message folding in packages/desktop/src',
      'refactor the storage layer in config.yaml',
      'fix this bug in the parser under apps/desktop',
      'add a collapse button to the message list in ConversationNav.tsx',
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
        content: [{ type: 'text', text: 'fix locale paths under packages/i18n' }],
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

  it('returns false when the user message originates from a goal or plan', () => {
    const session = view([
      ...startWithPrompt('ship it').slice(0, 2),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: [{ type: 'text', text: 'ship it' }],
        origin: 'goal',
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
    expect(userTextReferencesWorkspace(view(startWithPrompt('open auth.ts')).messages, 't1')).toBe(
      true,
    )
    expect(
      userTextReferencesWorkspace(view(startWithPrompt('see settings.yaml')).messages, 't1'),
    ).toBe(true)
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

  it('ignores assistant tool calls that belong to the same turn id', () => {
    const session = view([
      ...startWithPrompt('fix locales'),
      ev(5, 'message.assistant.completed', {
        messageId: 'a0',
        content: [{ type: 'text', text: 'scanning' }],
        toolCalls: [{ id: 'tc0', name: 'read_file', input: {} }],
        model,
      }),
    ])
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't1', 'r1')).toBe(false)
  })

  it('returns false when prior assistants never attached tool calls', () => {
    const session = view([
      ...startWithPrompt('hello'),
      ev(5, 'message.assistant.completed', {
        messageId: 'a0',
        content: [{ type: 'text', text: 'hi' }],
        toolCalls: [],
        model,
      }),
    ])
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't1', 'r1')).toBe(false)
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
  it('returns false for constraint detectors when the turn has no user message', () => {
    expect(userTurnRequestsReplyOnly([], 't1')).toBe(false)
    expect(userTurnRequestsVerbatimEcho([], 't1')).toBe(false)
    expect(userTurnRequestsResponseLanguage([], 't1')).toBe(false)
    expect(userTurnIsCasualOpener([], 't1')).toBe(false)
    expect(userTextReferencesWorkspace([], 't1')).toBe(false)
  })

  it('matches each reply-only constraint pattern independently', () => {
    expect(userTurnRequestsReplyOnly(view(startWithPrompt('不要调用工具')).messages, 't1')).toBe(
      true,
    )
    expect(
      userTurnRequestsReplyOnly(view(startWithPrompt('不要在这里调用工具')).messages, 't1'),
    ).toBe(true)
    expect(
      userTurnRequestsReplyOnly(
        view(startWithPrompt('explain without using tools')).messages,
        't1',
      ),
    ).toBe(true)
    expect(
      userTurnRequestsReplyOnly(view(startWithPrompt('do not use tools; explain')).messages, 't1'),
    ).toBe(true)
    expect(userTurnRequestsReplyOnly(view(startWithPrompt('只需回答')).messages, 't1')).toBe(true)
    expect(
      userTurnRequestsReplyOnly(view(startWithPrompt('reply only with prose')).messages, 't1'),
    ).toBe(true)
    expect(userTurnRequestsReplyOnly(view(startWithPrompt('只回答一句话')).messages, 't1')).toBe(
      true,
    )
    expect(
      userTurnRequestsReplyOnly(view(startWithPrompt('only answer briefly')).messages, 't1'),
    ).toBe(true)
    expect(
      userTurnRequestsReplyOnly(
        view(startWithPrompt('Answer in one sentence about Cairn.')).messages,
        't1',
      ),
    ).toBe(true)
    expect(
      userTurnRequestsReplyOnly(view(startWithPrompt('answer in sentence please')).messages, 't1'),
    ).toBe(true)
    expect(
      userTurnRequestsReplyOnly(view(startWithPrompt('do not use tools')).messages, 't1'),
    ).toBe(true)
    expect(
      userTurnRequestsVerbatimEcho(view(startWithPrompt('repeat it verbatim')).messages, 't1'),
    ).toBe(true)
    expect(
      userTurnRequestsVerbatimEcho(view(startWithPrompt('echo back this line')).messages, 't1'),
    ).toBe(true)
    expect(
      userTurnRequestsResponseLanguage(view(startWithPrompt('请用汉语介绍 Cairn')).messages, 't1'),
    ).toBe(true)
    expect(
      userTurnRequestsResponseLanguage(
        view(startWithPrompt('respond in mandarin please')).messages,
        't1',
      ),
    ).toBe(true)
    expect(userTurnIsCasualOpener(view(startWithPrompt('下午好')).messages, 't1')).toBe(true)
    expect(userTurnIsCasualOpener(view(startWithPrompt('evening')).messages, 't1')).toBe(true)
    for (const greeting of ['哈喽', 'hey', '您好', '嗨', 'morning']) {
      expect(userTurnIsCasualOpener(view(startWithPrompt(greeting)).messages, 't1')).toBe(true)
    }
    for (const prompt of [
      '请用繁体介绍一下',
      '请用英文写总结',
      'reply in english about Cairn',
      'answer in chinese only',
      'respond in mandarin',
    ]) {
      expect(userTurnRequestsResponseLanguage(view(startWithPrompt(prompt)).messages, 't1')).toBe(
        true,
      )
    }
  })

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
  it('returns false when the agent does not expose model tools', () => {
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    try {
      const session = view(startWithPrompt('implement folding'))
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

  it('returns false for ordinary reply-only turns on a tool-capable agent', () => {
    const session = view(startWithPrompt('summarize this; reply only without using tools'))
    expect(
      userTurnFirstStreamProsePrefersThinking(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })

  it('prefers thinking for workspace-backed coding paths and defers to constraints for greetings', () => {
    const coding = view(startWithPrompt('add a collapse button in ConversationNav.tsx'))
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

describe('structural coding handoff cues', () => {
  it('marks prior user workspace mentions as non-ordinary follow-up turns', () => {
    const session = view([
      ...startWithPrompt('fix paths under packages/app').slice(0, 2),
      ev(3, 'message.user', {
        messageId: 'u0',
        content: [{ type: 'text', text: 'fix paths under packages/app' }],
      }),
      ev(4, 'turn.started', {}),
      ev(5, 'turn.completed', { durationMs: 1 }),
      ev(6, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: '继续改' }] }, 't2'),
      ev(7, 'turn.started', {}, 't2'),
    ])
    expect(runHadPriorUserWorkspaceCueInRun(session.messages, 't2', 'r1')).toBe(true)
    expect(
      userTurnHasStructuralCodingHandoff(
        session.messages,
        't2',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(true)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't2',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
    expect(
      userTurnFirstStreamProsePrefersThinking(
        session.messages,
        't2',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(true)
  })

  it('returns false from mayLead for ordinary tool-capable turns', () => {
    const session = view(startWithPrompt('explain the folding behavior'))
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
    ).toBe(false)
  })

  it('assumes tool-capable plain turns may lead to tools when not ordinary', () => {
    vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(true)
    const session = view([
      ...startWithPrompt('   ').slice(0, 2),
      ev(3, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: '   ' }] }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
    ).toBe(true)
    vi.restoreAllMocks()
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
  it('returns false from userTurnHasCodingWorkCue on plain turns without tool-chain cues', () => {
    const session = view(startWithPrompt('改下吧'))
    expect(
      userTurnHasCodingWorkCue(
        session.messages,
        't1',
        session.runs.r1 as SessionView['runs'][string],
      ),
    ).toBe(false)
  })

  it('treats longer CJK questions without workspace cues as ordinary body turns', () => {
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

  it('treats fresh plain prompts without workspace or tool-chain cues as ordinary body turns', () => {
    for (const prompt of [
      'summarize this change',
      'what does this project do',
      'Cairn 是做什么的',
      '解释一下这段逻辑',
      '帮我看看这个问题',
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
      expect(
        userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
      ).toBe(false)
      expect(
        userTurnFirstStreamProsePrefersThinking(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(false)
    }
  })

  it('returns false when workspace path cues are present on a fresh turn', () => {
    const session = view(startWithPrompt('implement message folding in packages/desktop/src'))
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

  it('returns false for structural coding handoffs and prefers thinking on first stream', () => {
    for (const prompt of [
      'implement message folding under packages/desktop',
      '把对话导航预览精简一下，入口在 packages/desktop/src/renderer/ConversationNav.tsx',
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
        userTurnFirstStreamProsePrefersThinking(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(true)
    }
  })

  it('treats plain informational prompts as ordinary without wording heuristics', () => {
    for (const prompt of [
      'summarize this change',
      'what does this project do',
      'Cairn 是做什么的',
      '解释一下这段逻辑',
      '帮我看看这个问题',
      '把这段话翻译成英文',
      '这是一段很长的输入，用来在回复过程中停止或结束宿主进程。',
      'explain the folding behavior',
      'describe the runtime behavior of message folding',
      '好的',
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
      expect(
        userTurnFirstStreamProsePrefersThinking(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(false)
    }
  })

  it('treats short fresh turns without structural tool cues as ordinary', () => {
    for (const prompt of ['好的', '行', '嗯']) {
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
})

describe('casual openers', () => {
  it('recognizes short afternoon greetings as body-stream cues', () => {
    const session = view(startWithPrompt('Hi!'))
    expect(userTurnIsCasualOpener(session.messages, 't1')).toBe(true)
    expect(userTurnStreamsBodyByUserConstraint(session.messages, 't1')).toBe(true)
  })

  it('recognizes each supported greeting opener shape', () => {
    for (const greeting of [
      '你好',
      '您好',
      '嗨',
      '哈喽',
      'hi',
      'hello',
      'hey',
      'morning',
      'afternoon',
      '下午好',
      '晚上好',
      '早',
    ]) {
      expect(userTurnIsCasualOpener(view(startWithPrompt(greeting)).messages, 't1')).toBe(true)
    }
  })
})

describe('response-language constraints', () => {
  it('matches each supported response-language instruction pattern', () => {
    for (const prompt of [
      '请用中文总结',
      '请用汉语介绍',
      '请用简体写一段',
      '请用繁体回复',
      '请用英文翻译',
      '请用英语概括',
      'reply in english',
      'answer in chinese',
      'respond in mandarin',
    ]) {
      expect(userTurnRequestsResponseLanguage(view(startWithPrompt(prompt)).messages, 't1')).toBe(
        true,
      )
    }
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
  it('returns true when the turn has no user message yet', () => {
    const session = view(startWithPrompt('hello'))
    expect(userTurnHasExplicitInvokeToolCue([], 't1', session.runs.r1)).toBe(true)
  })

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
