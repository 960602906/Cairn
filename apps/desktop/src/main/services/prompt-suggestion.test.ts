import { describe, expect, it } from 'vitest'
import { EventTypes, type ContentPart, type ModelRef, type PersistedEvent } from '@cairn/protocol'
import {
  normalizeSuggestion,
  PROMPT_SUGGESTION_SYSTEM_PROMPT,
  SUGGESTION_MAX_CHARS,
  suggestionInput,
  suggestionRequest,
} from './prompt-suggestion.js'

const sessionModel: ModelRef = { providerId: 'local', modelId: 'main' }

const text = (value: string): ContentPart[] => [{ type: 'text', text: value }]

const ev = (
  seq: number,
  type: string,
  payload: object,
  extra: Record<string, unknown> = {},
): PersistedEvent =>
  ({
    v: 1,
    sessionId: 's1',
    runId: 'r1',
    ts: seq,
    seq,
    type,
    payload,
    ...extra,
  }) as unknown as PersistedEvent

interface TurnSpec {
  readonly turnId: string
  readonly user: string
  readonly assistants?: readonly string[]
  readonly terminal?: 'completed' | 'failed' | 'aborted' | 'running'
  readonly origin?: 'user' | 'goal' | 'plan'
  readonly plan?: boolean
  readonly userAfterStart?: boolean
  readonly userTurnId?: boolean
  readonly incomplete?: boolean
  readonly parentRunId?: string
}

function build(
  specs: readonly TurnSpec[],
  options: { readonly model?: ModelRef | null } = {},
): PersistedEvent[] {
  const events: PersistedEvent[] = []
  let next = 1
  const push = (type: string, payload: object, extra: Record<string, unknown> = {}) => {
    events.push(ev(next, type, payload, extra))
    next += 1
  }
  push(EventTypes.SESSION_CREATED, {
    projectId: 'p1',
    projectPath: '/w',
    workspacePath: '/w',
    title: '',
    ...(options.model === null ? {} : { model: options.model ?? sessionModel }),
  })
  for (const spec of specs) {
    const parent = spec.parentRunId === undefined ? {} : { parentRunId: spec.parentRunId }
    const userPayload = {
      messageId: `u-${spec.turnId}`,
      content: text(spec.user),
      ...(spec.origin === undefined ? {} : { origin: spec.origin }),
    }
    if (spec.userAfterStart === true) {
      push(EventTypes.TURN_STARTED, {}, { turnId: spec.turnId, ...parent })
      push(EventTypes.MESSAGE_USER, userPayload, {
        ...(spec.userTurnId === false ? {} : { turnId: spec.turnId }),
        ...parent,
      })
    } else {
      push(EventTypes.MESSAGE_USER, userPayload, {
        ...(spec.userTurnId === true ? { turnId: spec.turnId } : {}),
        ...parent,
      })
      push(EventTypes.TURN_STARTED, {}, { turnId: spec.turnId, ...parent })
    }
    for (const [index, assistant] of (spec.assistants ?? ['回答']).entries()) {
      push(
        EventTypes.MESSAGE_ASSISTANT_COMPLETED,
        {
          messageId: `a-${spec.turnId}-${index}`,
          content: text(assistant),
          model: sessionModel,
          ...(spec.incomplete === true ? { incomplete: true } : {}),
        },
        { turnId: spec.turnId, ...parent },
      )
    }
    if (spec.plan === true) push(EventTypes.PLAN_PROPOSED, {}, { turnId: spec.turnId, ...parent })
    const terminal = spec.terminal ?? 'completed'
    if (terminal === 'completed') {
      push(EventTypes.TURN_COMPLETED, { durationMs: 5 }, { turnId: spec.turnId, ...parent })
    } else if (terminal === 'failed') {
      push(
        EventTypes.TURN_FAILED,
        { error: { code: 'model.error' }, retryable: false },
        { turnId: spec.turnId, ...parent },
      )
    } else if (terminal === 'aborted') {
      push(EventTypes.TURN_ABORTED, { reason: 'user' }, { turnId: spec.turnId, ...parent })
    }
  }
  return events
}

const twoTurns = (): PersistedEvent[] =>
  build([
    { turnId: 't1', user: '问题一', assistants: ['回答一'] },
    { turnId: 't2', user: '问题二', assistants: ['回答二'] },
  ])

describe('suggestionInput', () => {
  it('builds history from completed turns and returns the latest turn identity', () => {
    const input = suggestionInput(twoTurns())
    expect(input).toBeDefined()
    expect(input?.model).toEqual(sessionModel)
    expect(input?.runId).toBe('r1')
    expect(input?.turnId).toBe('t2')
    expect(input?.messages).toEqual([
      { userText: '问题一', assistantText: '回答一' },
      { userText: '问题二', assistantText: '回答二' },
    ])
    const request = suggestionRequest(input!)
    expect(request).toContain('Conversation so far:')
    expect(request).toContain('问题一')
    expect(request).toContain('回答一')
    expect(request).toContain('问题二')
    expect(request).toContain('回答二')
  })

  it('returns undefined for legacy events without a turnId', () => {
    const events = [
      ev(1, EventTypes.SESSION_CREATED, {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: '',
        model: sessionModel,
      }),
      ev(2, EventTypes.MESSAGE_USER, {
        messageId: 'u1',
        content: [{ type: 'text', text: '问题一' }],
      }),
      ev(3, EventTypes.TURN_STARTED, {}),
      ev(4, EventTypes.MESSAGE_ASSISTANT_COMPLETED, {
        messageId: 'a1',
        content: [{ type: 'text', text: '回答一' }],
        model: sessionModel,
      }),
      ev(5, EventTypes.TURN_COMPLETED, { durationMs: 5 }),
      ev(6, EventTypes.MESSAGE_USER, {
        messageId: 'u2',
        content: [{ type: 'text', text: '问题二' }],
      }),
      ev(7, EventTypes.TURN_STARTED, {}),
      ev(8, EventTypes.MESSAGE_ASSISTANT_COMPLETED, {
        messageId: 'a2',
        content: [{ type: 'text', text: '回答二' }],
        model: sessionModel,
      }),
      ev(9, EventTypes.TURN_COMPLETED, { durationMs: 5 }),
    ]
    expect(suggestionInput(events)).toBeUndefined()
  })

  it('uses the latest session model and ignores non-text content parts', () => {
    const changed = { providerId: 'local', modelId: 'changed' }
    const events = [
      ev(1, EventTypes.SESSION_CREATED, {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: '',
        model: sessionModel,
      }),
      ev(2, EventTypes.MESSAGE_USER, {
        messageId: 'u1',
        content: [
          { type: 'text', text: '问题一' },
          { type: 'image', data: 'ignored' },
        ],
      }),
      ev(3, EventTypes.TURN_STARTED, {}, { turnId: 't1' }),
      ev(
        4,
        EventTypes.MESSAGE_ASSISTANT_COMPLETED,
        { messageId: 'a1', content: [{ type: 'text', text: '回答一' }], model: sessionModel },
        { turnId: 't1' },
      ),
      ev(5, EventTypes.TURN_COMPLETED, { durationMs: 5 }, { turnId: 't1' }),
      ev(6, EventTypes.MESSAGE_USER, {
        messageId: 'u2',
        content: [{ type: 'text', text: '问题二' }],
      }),
      ev(7, EventTypes.TURN_STARTED, {}, { turnId: 't2' }),
      ev(
        8,
        EventTypes.MESSAGE_ASSISTANT_COMPLETED,
        { messageId: 'a2', content: [{ type: 'text', text: '回答二' }], model: sessionModel },
        { turnId: 't2' },
      ),
      ev(9, EventTypes.TURN_COMPLETED, { durationMs: 5 }, { turnId: 't2' }),
      ev(10, EventTypes.SESSION_MODEL_CHANGED, { model: changed }),
    ]
    const input = suggestionInput(events)
    expect(input?.model).toEqual(changed)
    expect(input?.messages[0]?.userText).toBe('问题一')
  })

  it('accepts both user-message orderings and optional turnId on the user event', () => {
    const withUserTurnId = build([
      { turnId: 't1', user: '问题一', assistants: ['回答一'], userTurnId: true },
      { turnId: 't2', user: '问题二', assistants: ['回答二'], userTurnId: true },
    ])
    expect(suggestionInput(withUserTurnId)?.messages.map((turn) => turn.userText)).toEqual([
      '问题一',
      '问题二',
    ])

    const userAfterStart = build([
      { turnId: 't1', user: '问题一', assistants: ['回答一'], userAfterStart: true },
      {
        turnId: 't2',
        user: '问题二',
        assistants: ['回答二'],
        userAfterStart: true,
        userTurnId: false,
      },
    ])
    expect(suggestionInput(userAfterStart)?.turnId).toBe('t2')
    expect(suggestionInput(userAfterStart)?.messages).toEqual([
      { userText: '问题一', assistantText: '回答一' },
      { userText: '问题二', assistantText: '回答二' },
    ])
  })

  it('joins multiple assistant replies in one turn', () => {
    const input = suggestionInput(
      build([
        { turnId: 't1', user: '问题一', assistants: ['回答一'] },
        { turnId: 't2', user: '问题二', assistants: ['第一步', '第二步'] },
      ]),
    )
    expect(input?.messages.at(-1)).toEqual({
      userText: '问题二',
      assistantText: '第一步\n第二步',
    })
  })

  it('skips a last turn that failed, was aborted, or is still running', () => {
    for (const terminal of ['failed', 'aborted', 'running'] as const) {
      const input = suggestionInput(
        build([
          { turnId: 't1', user: '问题一', assistants: ['回答一'] },
          { turnId: 't2', user: '问题二', assistants: ['回答二'], terminal },
        ]),
      )
      expect(input, terminal).toBeUndefined()
    }
  })

  it('skips a plan turn that proposed a plan', () => {
    const input = suggestionInput(
      build([
        { turnId: 't1', user: '问题一', assistants: ['回答一'] },
        { turnId: 't2', user: '问题二', assistants: ['回答二'], plan: true },
      ]),
    )
    expect(input).toBeUndefined()
  })

  it('skips when there are fewer than two assistant replies', () => {
    expect(suggestionInput(build([{ turnId: 't1', user: '问题一', assistants: ['回答一'] }]))).toBe(
      undefined,
    )
    expect(
      suggestionInput(
        build([
          { turnId: 't1', user: '问题一', assistants: ['回答一'] },
          { turnId: 't2', user: '问题二', assistants: ['回答二'] },
        ]),
      ),
    ).toBeDefined()
  })

  it('does not count empty or incomplete assistant replies', () => {
    expect(
      suggestionInput(
        build([
          { turnId: 't1', user: '问题一', assistants: ['回答一'] },
          { turnId: 't2', user: '问题二', assistants: [''] },
        ]),
      ),
    ).toBeUndefined()
    expect(
      suggestionInput(
        build([
          { turnId: 't1', user: '问题一', assistants: ['回答一'] },
          { turnId: 't2', user: '问题二', assistants: ['部分', '部分'], incomplete: true },
        ]),
      ),
    ).toBeUndefined()
  })

  it('skips goal / plan auto-continuation user messages as the last turn', () => {
    for (const origin of ['goal', 'plan'] as const) {
      const input = suggestionInput(
        build([
          { turnId: 't1', user: '问题一', assistants: ['回答一'] },
          { turnId: 't2', user: '自动续轮', assistants: ['回答二'], origin },
        ]),
      )
      expect(input, origin).toBeUndefined()
    }
  })

  it('skips when a new user message arrived before turn.started', () => {
    const events = twoTurns()
    events.push(
      ev(events.length + 1, EventTypes.MESSAGE_USER, {
        messageId: 'u-new',
        content: text('新输入'),
      }),
    )
    expect(suggestionInput(events)).toBeUndefined()
  })

  it('ignores child-run events', () => {
    const input = suggestionInput(
      build([
        { turnId: 't1', user: '问题一', assistants: ['回答一'] },
        {
          turnId: 't2',
          user: '子问题',
          assistants: ['子回答一', '子回答二'],
          parentRunId: 'r-root',
        },
      ]),
    )
    expect(input).toBeUndefined()
  })

  it('ignores events removed by conversation.rewound', () => {
    const events = build([
      { turnId: 't1', user: '旧问题一', assistants: ['旧回答一'] },
      { turnId: 't2', user: '旧问题二', assistants: ['旧回答二'] },
    ])
    const rewindSeq = events.length + 1
    events.push(ev(rewindSeq, EventTypes.CONVERSATION_REWOUND, { fromSeq: 2, reason: 'edit' }))
    // 回退之后的轮次重新开始，仍按新事件计数。
    const forward = build([
      { turnId: 't3', user: '新问题一', assistants: ['新回答一'] },
      { turnId: 't4', user: '新问题二', assistants: ['新回答二'] },
    ])
    const tail = forward.filter((event) => event.type !== EventTypes.SESSION_CREATED)
    const merged = [
      ...events,
      ...tail.map((event, index) => ({
        ...event,
        seq: rewindSeq + 1 + index,
        ts: rewindSeq + 1 + index,
      })),
    ]
    const input = suggestionInput(merged)
    expect(input?.messages.map((turn) => turn.userText)).toEqual(['新问题一', '新问题二'])
  })

  it('keeps at most the last six turns in the prompt', () => {
    const input = suggestionInput(
      build(
        Array.from({ length: 8 }, (_, index) => ({
          turnId: `t${index + 1}`,
          user: `问题${index + 1}`,
          assistants: [`回答${index + 1}`],
        })),
      ),
    )
    expect(input?.messages).toHaveLength(6)
    expect(input?.messages[0]?.userText).toBe('问题3')
    expect(input?.messages.at(-1)?.userText).toBe('问题8')
  })

  it('returns the input without a model when the session has no model recorded', () => {
    const noModel = suggestionInput(
      build(
        [
          { turnId: 't1', user: '问题一', assistants: ['回答一'] },
          { turnId: 't2', user: '问题二', assistants: ['回答二'] },
        ],
        { model: null },
      ),
    )
    expect(noModel).toBeDefined()
    expect(noModel?.model).toBeUndefined()
  })

  it('clips long user and assistant text in the prompt', () => {
    const long = 'x'.repeat(2_000)
    const input = suggestionInput(
      build([
        { turnId: 't1', user: long, assistants: [long] },
        { turnId: 't2', user: long, assistants: [long] },
      ]),
    )
    const request = suggestionRequest(input!)
    expect(request).toContain('x'.repeat(1_200))
    expect(request).not.toContain('x'.repeat(1_201))
  })
})

describe('normalizeSuggestion', () => {
  it('accepts short natural suggestions in any language and strips outer quotes', () => {
    expect(normalizeSuggestion('修复登录 bug')).toBe('修复登录 bug')
    expect(normalizeSuggestion('  Run the tests  ')).toBe('Run the tests')
    expect(normalizeSuggestion('"Run the tests"')).toBe('Run the tests')
    expect(normalizeSuggestion('「跑一下测试」')).toBe('跑一下测试')
    expect(normalizeSuggestion('升级到 Node 20.0')).toBe('升级到 Node 20.0')
    expect(normalizeSuggestion('继续')).toBe('继续')
    expect(normalizeSuggestion('  修复   登录  ')).toBe('修复 登录')
    expect(normalizeSuggestion('Run the tests.')).toBe('Run the tests.')
    expect(normalizeSuggestion('修复登录。')).toBe('修复登录。')
    expect(normalizeSuggestion('Node 20.0')).toBe('Node 20.0')
  })

  it('rejects empty, multi-line, too short and too long output', () => {
    expect(normalizeSuggestion('')).toBeUndefined()
    expect(normalizeSuggestion('   ')).toBeUndefined()
    expect(normalizeSuggestion('Run the tests\nThen report')).toBeUndefined()
    expect(normalizeSuggestion('a')).toBeUndefined()
    expect(normalizeSuggestion('x'.repeat(SUGGESTION_MAX_CHARS + 1))).toBeUndefined()
    expect(normalizeSuggestion(Array.from({ length: 20 }, () => 'word').join(' '))).toBeUndefined()
  })

  it('rejects error text and evaluations', () => {
    for (const value of [
      'Error: something failed',
      'Failed to run the tests',
      '抱歉，我无法完成',
      '对不起，出错了',
      '谢谢',
      '多谢！',
      '完成了',
      '看起来不错',
      '好的',
      '没问题',
      'OK',
      'Thanks!',
      'Looks good',
    ]) {
      expect(normalizeSuggestion(value), value).toBeUndefined()
    }
  })

  it('rejects questions and assistant-voice output', () => {
    for (const value of [
      '为什么这样？',
      '这个怎么改？',
      '可以帮我修复吗',
      'How do I fix this',
      'What should I do next',
      'Really?!',
      '让我看看',
      '我会修复登录',
      '我先跑测试',
      'Let me check',
      "I'll fix the login bug",
      'I can fix it',
      "I'd fix it",
      'We will fix it',
      'Here is the fix',
    ]) {
      expect(normalizeSuggestion(value), value).toBeUndefined()
    }
  })

  it('rejects multiple sentences, markdown, quotes and labelled explanations', () => {
    for (const value of [
      '修复登录。然后跑测试',
      'Fix the login bug. Then run tests.',
      '**修复登录**',
      '`npm test`',
      '- 修复登录',
      '# 修复登录',
      '> 修复登录',
      '[run tests](https://example.com)',
      '修复 "登录" 按钮',
      'Suggestion: run tests',
      '建议：修复登录',
      '步骤如下：',
    ]) {
      expect(normalizeSuggestion(value), value).toBeUndefined()
    }
  })

  it('keeps the system prompt focused on predicting the user next message', () => {
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('most likely to type next')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('from the user perspective')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('same language')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('empty string')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('Do not evaluate')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('Do not ask questions')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('assistant voice')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('Do not introduce ideas')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('One sentence only')
    expect(PROMPT_SUGGESTION_SYSTEM_PROMPT).toContain('no quotes or explanation')
  })
})
