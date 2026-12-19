// @vitest-environment jsdom
import type { MessageView } from '@cairn/core'
import { describe, expect, it } from 'vitest'
import { groupMessages, type RenderItem, type TurnActivityStep } from './MessageStream.js'

interface AssistantOptions {
  readonly text?: string
  readonly tools?: readonly string[]
  readonly reasoning?: string
  readonly turnId?: string
  readonly runId?: string
}

const user = (messageId: string, turnId = 't1') =>
  ({
    role: 'user',
    messageId,
    runId: 'r1',
    turnId,
    seq: 0,
    content: [{ type: 'text', text: 'hi' }],
  }) as unknown as MessageView

const assistant = (messageId: string, options: AssistantOptions = {}) =>
  ({
    role: 'assistant',
    messageId,
    runId: options.runId ?? 'r1',
    turnId: options.turnId ?? 't1',
    seq: 0,
    content: options.text === undefined ? [] : [{ type: 'text', text: options.text }],
    toolCalls: (options.tools ?? []).map((name, i) => ({
      id: `${messageId}-${i}`,
      name,
      input: {},
    })),
    ...(options.reasoning === undefined ? {} : { reasoning: { text: options.reasoning } }),
  }) as unknown as MessageView

const stepLabel = (step: TurnActivityStep) =>
  step.reasoning !== undefined ? `${step.key}~${step.reasoning}` : step.key

/** 条目的简写：`m:id`（`~思考` 表示正文上方的思考，`+tools` 表示工具在后面的组里）或 `g:key[步骤]`（`^` 表示接在正文后面）。 */
const describe_ = (items: readonly RenderItem[]) =>
  items.map((item) =>
    item.kind === 'message'
      ? `m:${item.message.messageId}${item.leadingReasoning === undefined ? '' : `~${item.leadingReasoning}`}${item.toolsFollow ? '+tools' : ''}`
      : `g:${item.key}[${item.steps.map(stepLabel).join(',')}]${item.afterProse ? '^' : ''}`,
  )

const keyOf = (item: RenderItem) => (item.kind === 'message' ? item.message.messageId : item.key)

describe('groupMessages', () => {
  it('keeps prose outside and folds only thinking and tools into activity groups', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { text: '我先看一下', tools: ['read_file'] }),
      assistant('a2', { tools: ['search'] }),
      assistant('a3', { reasoning: '想一想', tools: ['run_command'] }),
      assistant('a4', { text: '改好了' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'm:a1+tools', 'g:a1:tools[a1,a2,a3~想一想]^', 'm:a4'])
  })

  it('keeps prose with thinking above it and tool calls in the following group', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { text: '先检查', reasoning: '想一想', tools: ['read_file'] }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'm:a1~想一想+tools', 'g:a1:tools[a1]^'])
  })

  it('keeps prose with thinking but no tools as a single message with leading thinking', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { text: '改好了', reasoning: '想一想' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'm:a1~想一想'])
    expect(items[1]).toMatchObject({ kind: 'message', leadingReasoning: '想一想' })
  })

  it('splits consecutive tool steps at prose instead of folding the prose in', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { tools: ['read_file'] }),
      assistant('a2', { text: '问题出在配置' }),
      assistant('a3', { tools: ['edit_file'] }),
      assistant('a4', { text: '完成' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'g:a1[a1]', 'm:a2', 'g:a3[a3]', 'm:a4'])
  })

  it('never changes already-emitted items when a new message is appended', () => {
    const stream = [
      user('u1'),
      assistant('a1', { tools: ['read_file'] }),
      assistant('a2', { text: '我先改配置', tools: ['edit_file'] }),
      assistant('a3', { tools: ['run_command'] }),
      assistant('a4', { text: '完成' }),
    ]
    const fullKeys = groupMessages(stream).map(keyOf)
    expect(fullKeys).toEqual(['u1', 'a1', 'a2', 'a2:tools', 'a4'])
    for (let n = 1; n <= stream.length; n++) {
      const keys = groupMessages(stream.slice(0, n)).map(keyOf)
      expect(keys).toEqual(fullKeys.slice(0, keys.length))
    }
  })

  it('drops leading reasoning from the tool group so it is not shown twice', () => {
    const items = groupMessages([
      assistant('a1', { text: '正文', reasoning: '先想', tools: ['read_file'] }),
    ])
    expect(describe_(items)).toEqual(['m:a1~先想+tools', 'g:a1:tools[a1]^'])
  })

  it('does not merge across turns or runs; blank reasoning and empty replies stay intact', () => {
    expect(
      describe_(
        groupMessages([
          assistant('a1', { tools: ['read_file'] }),
          user('u2', 't2'),
          assistant('a2', { tools: ['read_file'], turnId: 't2' }),
          assistant('a3', { tools: ['read_file'], turnId: 't2', runId: 'r2' }),
          assistant('a4', { turnId: 't2', runId: 'r2', reasoning: '\n  ' }),
        ]),
      ),
    ).toEqual(['g:a1[a1]', 'm:u2', 'g:a2[a2]', 'g:a3[a3]', 'm:a4'])

    const groupedWithBlankReasoning = groupMessages([
      assistant('a5', { reasoning: '\n\n', tools: ['read_file'] }),
    ])
    expect(groupedWithBlankReasoning[0]).toMatchObject({
      kind: 'activity_group',
      steps: [{ key: 'a5' }],
    })
    if (groupedWithBlankReasoning[0]?.kind === 'activity_group') {
      expect(groupedWithBlankReasoning[0].steps[0]?.reasoning).toBeUndefined()
    }
  })

  it('does not split activity groups on whitespace-only text, and keeps non-text parts outside', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { tools: ['read_file'] }),
      assistant('a2', { text: ' \n\t ', tools: ['search'] }),
      assistant('a3', { tools: ['edit_file'] }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'g:a1[a1,a2,a3]'])

    const withImage = groupMessages([
      user('u1'),
      {
        role: 'assistant',
        messageId: 'a4',
        runId: 'r1',
        turnId: 't1',
        seq: 0,
        content: [{ type: 'image', mimeType: 'image/png', data: 'abc' }],
        toolCalls: [{ id: 'a4-0', name: 'read_file', input: {} }],
      } as unknown as MessageView,
    ])
    expect(describe_(withImage)).toEqual(['m:u1', 'm:a4+tools', 'g:a4:tools[a4]^'])
  })
})
