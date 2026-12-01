import { describe, expect, it, vi } from 'vitest'
import type { CanonicalMessage } from '@cairn/protocol'
import { SESSION_BRIEF_PREFIX, sessionBriefMessage } from './brief.js'
import {
  COMPACTION_KEEP_TURNS,
  OMITTED_TOOL_OUTPUT,
  compactConversation,
  compactionEventPayload,
  coveredSeqRange,
  estimateMessagesTokens,
  historyTokenLimit,
  omitToolOutputs,
  splitForSummary,
} from './compaction.js'

const model = { providerId: 'fake', modelId: 'fake-1' }
const text = (value: string) => [{ type: 'text' as const, text: value }]
const user = (turnId: string, body: string, ts: number): CanonicalMessage => ({
  role: 'user',
  content: text(body),
  ts,
  turnId,
})
const assistant = (body: string, ts: number, toolCallId?: string): CanonicalMessage => ({
  role: 'assistant',
  content: toolCallId ? [] : text(body),
  ...(toolCallId ? { toolCalls: [{ id: toolCallId, name: 'read_file', input: {} }] } : {}),
  model,
  ts,
})
const tool = (id: string, body: string, ts: number): CanonicalMessage => ({
  role: 'tool',
  toolCallId: id,
  content: text(body),
  status: 'ok',
  ts,
})

const tight = { contextWindow: 400, maxOutputTokens: 40, overheadTokens: 0 }
const roomy = { contextWindow: 100_000, maxOutputTokens: 1_000, overheadTokens: 0 }

describe('historyTokenLimit', () => {
  it('is 80% of the space left after reserved output and overhead', () => {
    expect(
      historyTokenLimit({ contextWindow: 1_000, maxOutputTokens: 100, overheadTokens: 200 }),
    ).toBe(Math.floor((1_000 - 100 - 200) * 0.8))
    expect(historyTokenLimit({ contextWindow: 100, maxOutputTokens: 80, overheadTokens: 50 })).toBe(
      0,
    )
  })
})

describe('splitForSummary', () => {
  it('keeps the last two turns and does not split a tool call from its result', () => {
    const output = 'x'.repeat(2_000)
    const messages = [
      user('t1', 'read it', 1),
      assistant('', 2, 'c1'),
      tool('c1', output, 3),
      user('t2', 'next', 4),
      assistant('ok', 5),
      user('t3', 'again', 6),
      assistant('done', 7),
    ]
    const split = splitForSummary(messages, COMPACTION_KEEP_TURNS)
    expect(split?.coversTurns).toEqual(['t1', 't1'])
    expect(split?.earlier.map((message) => message.role)).toEqual(['user', 'assistant', 'tool'])
    expect(
      split?.kept.map((message) => (message.role === 'user' ? message.turnId : message.role)),
    ).toEqual(['t2', 'assistant', 't3', 'assistant'])
    expect(split?.kept.some((message) => message.role === 'tool')).toBe(false)
  })

  it('returns undefined when there is nothing older than the kept turns', () => {
    expect(splitForSummary([user('t1', 'hi', 1), assistant('yo', 2)])).toBeUndefined()
  })

  it('keeps messages before the first user turn in the summarized prefix', () => {
    const messages = [
      assistant('preamble', 0),
      tool('orphan', 'output', 1),
      user('t1', 'one', 2),
      assistant('a', 3),
      user('t2', 'two', 4),
      user('t3', 'three', 5),
    ]
    const split = splitForSummary(messages, 2)
    expect(split?.earlier.map((message) => message.role)).toEqual([
      'assistant',
      'tool',
      'user',
      'assistant',
    ])
    expect(split?.coversTurns).toEqual(['t1', 't1'])
  })

  it('没有 turnId 的用户消息用时间戳组成轮次 id', () => {
    const messages: CanonicalMessage[] = [
      { role: 'user', content: text('first'), ts: 5 },
      user('t2', 'two', 6),
      user('t3', 'three', 7),
    ]
    const split = splitForSummary(messages, 2)
    expect(split?.coversTurns).toEqual(['turn-5', 'turn-5'])
    expect(split?.earlier).toEqual([messages[0]])
  })
})

describe('compactConversation', () => {
  const long = 'word '.repeat(800)

  it('does nothing under the threshold', async () => {
    const summarize = vi.fn(async () => 'nope')
    const outcome = await compactConversation({
      messages: [user('t1', 'hi', 1), assistant('yo', 2)],
      budget: roomy,
      summarize,
      now: 9,
    })
    expect(outcome).toEqual({ kind: 'none' })
    expect(summarize).not.toHaveBeenCalled()
  })

  it('summarizes older turns once history exceeds the limit and keeps the last two', async () => {
    const messages = [
      user('t1', long, 1),
      assistant('one', 2),
      user('t2', long, 3),
      assistant('two', 4),
      user('t3', 'latest', 5),
      assistant('three', 6),
    ]
    expect(estimateMessagesTokens(messages)).toBeGreaterThan(historyTokenLimit(tight))
    const outcome = await compactConversation({
      messages,
      budget: tight,
      summarize: async () => '  goals stay  ',
      now: 9,
    })
    expect(outcome.kind).toBe('summary')
    if (outcome.kind !== 'summary') return
    expect(outcome.summary).toBe('goals stay')
    expect(outcome.coversTurns).toEqual(['t1', 't1'])
    expect(outcome.messages[0]).toMatchObject({ role: 'summary', content: 'goals stay' })
    expect(
      outcome.messages
        .filter((message) => message.role === 'user')
        .map((message) => message.turnId),
    ).toEqual(['t2', 't3'])
    expect(outcome.tokensAfter).toBeLessThan(outcome.tokensBefore)
  })

  it('counts image and file attachments as placeholder text (ADR-0052)', () => {
    const withAttachments: CanonicalMessage = {
      role: 'user',
      content: [
        { type: 'image', blobRef: 'b1', mimeType: 'image/png' },
        { type: 'file', blobRef: 'b2', name: 'a.pdf', mimeType: 'application/pdf', size: 3 },
      ],
      ts: 1,
      turnId: 't1',
    }
    expect(estimateMessagesTokens([withAttachments])).toBe(
      estimateMessagesTokens([user('t1', '[image][file: a.pdf]', 1)]),
    )
  })

  it('drops the earliest tool output when the summary fails', async () => {
    const summarize = vi.fn(async () => '   ')
    const messages = [
      user('t1', 'read', 1),
      assistant('', 2, 'c1'),
      tool('c1', long, 3),
      tool('c2', 'small', 4),
      user('t2', 'go on', 5),
      assistant('ok', 6),
      user('t3', 'and then', 7),
      assistant('done', 8),
    ]
    const outcome = await compactConversation({
      messages,
      budget: tight,
      summarize,
      now: 9,
    })
    expect(summarize).toHaveBeenCalledOnce()
    expect(outcome.kind).toBe('degraded')
    if (outcome.kind !== 'degraded') return
    expect(outcome.omittedToolCallIds).toEqual(['c1'])
    const replaced = outcome.messages.find(
      (message) => message.role === 'tool' && message.toolCallId === 'c1',
    )
    expect(replaced).toMatchObject({ content: text(OMITTED_TOOL_OUTPUT) })
    const kept = outcome.messages.find(
      (message) => message.role === 'tool' && message.toolCallId === 'c2',
    )
    expect(kept).toMatchObject({ content: text('small') })
  })

  it('compacts on demand even under the threshold, and does nothing with too few turns', async () => {
    const summarize = vi.fn(async () => 'brief')
    const three = [
      user('t1', 'one', 1),
      assistant('a', 2),
      user('t2', 'two', 3),
      assistant('b', 4),
      user('t3', 'three', 5),
      assistant('c', 6),
    ]
    const forced = await compactConversation({
      messages: three,
      budget: roomy,
      force: true,
      summarize,
      now: 8,
    })
    expect(forced.kind).toBe('summary')
    expect(summarize).toHaveBeenCalledOnce()

    const once = await compactConversation({
      messages: [user('t1', 'only', 1), assistant('a', 2)],
      budget: roomy,
      force: true,
      summarize,
      now: 8,
    })
    expect(once).toEqual({ kind: 'none' })
  })

  it('degrades tool output without any user turn and reports a fallback span', async () => {
    const outcome = await compactConversation({
      messages: [tool('orphan', 'word '.repeat(800), 1)],
      budget: tight,
      now: 2,
    })
    expect(outcome.kind).toBe('degraded')
    if (outcome.kind !== 'degraded') return
    expect(outcome.coversTurns).toEqual(['compacted', 'compacted'])
    expect(outcome.omittedToolCallIds).toEqual(['orphan'])
    expect(compactionEventPayload(outcome)).toMatchObject({
      summary: '',
      degraded: true,
      omittedToolCallIds: ['orphan'],
    })
  })

  it('returns none when over budget but no tool output can be omitted', async () => {
    const outcome = await compactConversation({
      messages: [user('t1', 'word '.repeat(800), 1)],
      budget: tight,
      now: 2,
    })
    expect(outcome).toEqual({ kind: 'none' })
  })

  it('recovers from a rejected summarizer by omitting tool output', async () => {
    const outcome = await compactConversation({
      messages: [
        user('t1', 'read', 1),
        assistant('', 2, 'c1'),
        tool('c1', 'word '.repeat(800), 3),
        user('t2', 'next', 4),
        user('t3', 'latest', 5),
      ],
      budget: tight,
      summarize: async () => {
        throw new Error('model unavailable')
      },
      now: 6,
    })
    expect(outcome.kind).toBe('degraded')
    if (outcome.kind !== 'degraded') return
    expect(outcome.coversTurns).toEqual(['t1', 't3'])
    expect(outcome.omittedToolCallIds).toEqual(['c1'])
  })

  it('omits kept tool output when a successful summary is still over the limit', async () => {
    const outcome = await compactConversation({
      messages: [
        user('t1', 'old', 1),
        assistant('a', 2),
        user('t2', 'read', 3),
        assistant('', 4, 'c1'),
        tool('c1', 'word '.repeat(400), 5),
        user('t3', 'latest', 6),
        assistant('b', 7),
      ],
      budget: tight,
      summarize: async () => 'brief',
      now: 8,
    })
    expect(outcome.kind).toBe('summary')
    if (outcome.kind !== 'summary') return
    expect(outcome.summary).toBe('brief')
    expect(outcome.coversTurns).toEqual(['t1', 't1'])
    expect(outcome.omittedToolCallIds).toEqual(['c1'])
    expect(outcome.messages.find((message) => message.role === 'tool')).toMatchObject({
      content: text(OMITTED_TOOL_OUTPUT),
    })
    expect(compactionEventPayload(outcome).omittedToolCallIds).toEqual(['c1'])
  })

  it('keeps the session brief in front of the summary and out of the replaced turns', async () => {
    let transcript = ''
    const outcome = await compactConversation({
      messages: [
        sessionBriefMessage('旧要点', 0),
        user('t1', '很早的目标', 1),
        assistant('a', 2, 'c1'),
        tool('c1', 'file', 3),
        user('t2', '最近', 4),
        assistant('b', 5),
        user('t3', '更近', 6),
        assistant('c', 7),
      ],
      brief: '目标：修复测试',
      budget: roomy,
      force: true,
      summarize: async (text) => {
        transcript = text
        return '只剩目标'
      },
      now: 9,
    })
    expect(outcome.kind).toBe('summary')
    if (outcome.kind !== 'summary') return
    expect(transcript.startsWith(`${SESSION_BRIEF_PREFIX}目标：修复测试`)).toBe(true)
    expect(transcript).not.toContain(`Previous summary:\n${SESSION_BRIEF_PREFIX}`)
    expect(transcript).toContain('很早的目标')
    expect(outcome.messages[0]).toMatchObject({
      role: 'summary',
      content: `${SESSION_BRIEF_PREFIX}目标：修复测试`,
    })
    expect(outcome.messages[1]).toMatchObject({ role: 'summary', content: '只剩目标' })
    expect(outcome.messages.map((message) => message.role)).toEqual([
      'summary',
      'summary',
      'user',
      'assistant',
      'user',
      'assistant',
    ])
    const keptTool = outcome.messages.find(
      (message) => message.role === 'tool' && message.toolCallId === 'c1',
    )
    expect(keptTool).toBeUndefined()
  })
})

describe('omitToolOutputs', () => {
  it('returns undefined when every output is already omitted', () => {
    const messages = [tool('c1', OMITTED_TOOL_OUTPUT, 1)]
    expect(omitToolOutputs(messages, 0)).toBeUndefined()
  })

  it('永远保留最后一条助手消息之后尚未被模型消费的新工具输出', async () => {
    const hugeAssistant = assistant('word '.repeat(800), 2, 'c1')
    const messages = [
      user('t1', 'fix', 1),
      hugeAssistant,
      tool('c1', 'word '.repeat(400), 3),
      assistant('', 4, 'c2'),
      tool('c2', 'echo hi output', 5),
      tool('c3', 'word '.repeat(200), 6),
    ]
    const outcome = await compactConversation({
      messages,
      budget: tight,
      now: 7,
    })
    expect(outcome.kind).toBe('degraded')
    if (outcome.kind !== 'degraded') return
    // 只省略更早的 c1；紧跟在最后助手消息后的 c2 / c3 即使仍超限也不得抹掉
    expect(outcome.omittedToolCallIds).toEqual(['c1'])
    expect(outcome.messages.find((m) => m.role === 'tool' && m.toolCallId === 'c2')).toMatchObject({
      content: text('echo hi output'),
    })
    expect(outcome.messages.find((m) => m.role === 'tool' && m.toolCallId === 'c3')).toMatchObject({
      content: text('word '.repeat(200)),
    })

    // 下一轮调用新工具 c4：上一轮的大输出 c3 变为历史可被省略，但本轮刚产生的 c4 必须保留
    const nextMessages = [
      ...outcome.messages,
      assistant('word '.repeat(800), 8, 'c4'),
      tool('c4', 'hi\n', 9),
    ]
    const nextOutcome = await compactConversation({
      messages: nextMessages,
      budget: tight,
      now: 10,
    })
    expect(nextOutcome.kind).toBe('degraded')
    if (nextOutcome.kind !== 'degraded') return
    expect(nextOutcome.omittedToolCallIds).toEqual(['c3'])
    expect(
      nextOutcome.messages.find((m) => m.role === 'tool' && m.toolCallId === 'c4'),
    ).toMatchObject({
      content: text('hi\n'),
    })

    // 所有大历史输出都已省略后再次调用新工具 c5：返回 none，绝不抹掉 c5
    const afterExhausted = await compactConversation({
      messages: [...nextOutcome.messages, assistant('', 11, 'c5'), tool('c5', 'echo output', 12)],
      budget: tight,
      now: 13,
    })
    expect(afterExhausted).toEqual({ kind: 'none' })
  })

  it('不把比占位提示还短的历史工具输出越替越长', () => {
    const messages = [
      user('t1', 'word '.repeat(800), 1),
      assistant('', 2, 'c1'),
      tool('c1', 'hi\n', 3),
      assistant('ok', 4),
    ]
    expect(omitToolOutputs(messages, 10)).toBeUndefined()
  })
})

describe('coveredSeqRange', () => {
  it('spans the first event of the start turn through the last event of the end turn', () => {
    const events = [
      { seq: 1, turnId: 't1' },
      { seq: 2, turnId: 't1' },
      { seq: 3, turnId: 't2' },
      { seq: 4, turnId: 't3' },
    ]
    expect(coveredSeqRange(events, ['t1', 't2'])).toEqual([1, 3])
    expect(coveredSeqRange(events, ['missing', 't2'])).toBeUndefined()
  })
})
