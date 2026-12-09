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

const stepLabel = (step: TurnActivityStep) => {
  if (step.text !== undefined) return `${step.key}=${step.text}`
  if (step.reasoning !== undefined) return `${step.key}~${step.reasoning}`
  return step.key
}

/** 条目的简写：`m:id`（`~思考` 表示正文上方的思考，`+tools` 表示工具在后面的组里）或 `g:key[步骤]`（`^` 表示接在正文后面）。 */
const describe_ = (items: readonly RenderItem[]) =>
  items.map((item) =>
    item.kind === 'message'
      ? `m:${item.message.messageId}${item.leadingReasoning === undefined ? '' : `~${item.leadingReasoning}`}${item.toolsFollow ? '+tools' : ''}`
      : `g:${item.key}[${item.steps.map(stepLabel).join(',')}]${item.afterProse ? '^' : ''}`,
  )

const keyOf = (item: RenderItem) => (item.kind === 'message' ? item.message.messageId : item.key)

const group = (items: readonly RenderItem[], key: string) => {
  const item = items.find((entry) => entry.kind === 'activity_group' && entry.key === key)
  expect(item?.kind).toBe('activity_group')
  return item as Extract<RenderItem, { kind: 'activity_group' }>
}

describe('groupMessages', () => {
  it('mid-turn prose folds with thinking and tools; only the final prose stays outside', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { text: '我先看一下', tools: ['read_file'] }),
      assistant('a2', { tools: ['search'] }),
      assistant('a3', { reasoning: '想一想', tools: ['run_command'] }),
      assistant('a4', { text: '改好了' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'g:a1[a1=我先看一下,a2,a3~想一想]', 'm:a4'])
    expect(group(items, 'a1').steps[0]?.text).toBe('我先看一下')
  })

  it('final prose with tools on the same message keeps prose outside and tools in a following group', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { text: '先检查', tools: ['read_file'] }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'm:a1+tools', 'g:a1:tools[a1]^'])
  })

  it('final prose with reasoning on the same message keeps the reasoning above the prose', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { text: '改好了', reasoning: '想一想' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'm:a1~想一想'])
    expect(items[1]).toMatchObject({ leadingReasoning: '想一想' })
  })

  it('final prose with tools keeps the reasoning and tools in the following group', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { text: '先检查', reasoning: '想一想', tools: ['read_file'] }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'm:a1+tools', 'g:a1:tools[a1~想一想]^'])
  })

  it('mid-turn explanations stay inside a single activity group', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { tools: ['read_file'] }),
      assistant('a2', { text: '问题出在配置', tools: ['edit_file'] }),
      assistant('a3', { tools: ['run_command'] }),
      assistant('a4', { text: '完成' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'g:a1[a1,a2=问题出在配置,a3]', 'm:a4'])
  })

  it('matches the English mid-turn narration pattern from packaged sessions', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { tools: ['run_command'] }),
      assistant('a2', {
        text: 'The diff was truncated. Let me read the remaining parts and the new files.',
      }),
      assistant('a3', { tools: ['read_file'] }),
      assistant('a4', { text: 'Now the new (untracked) files.', tools: ['list_dir'] }),
      assistant('a5', { tools: ['grep'] }),
      assistant('a6', {
        text: 'Now let me verify it compiles and check tests/lint.',
        tools: ['run_command'],
      }),
      assistant('a7', { text: 'All checks pass; here is the summary.' }),
    ])
    expect(describe_(items)).toEqual([
      'm:u1',
      'g:a1[a1,a2=The diff was truncated. Let me read the remaining parts and the new files.,a3,a4=Now the new (untracked) files.,a5,a6=Now let me verify it compiles and check tests/lint.]',
      'm:a7',
    ])
  })

  it('trailing prose stays visible until more activity arrives in the same run turn', () => {
    const prefix = [
      user('u1'),
      assistant('a1', { text: 'Let me read the diff.', tools: ['run_command'] }),
    ]
    expect(describe_(groupMessages(prefix))).toEqual(['m:u1', 'm:a1+tools', 'g:a1:tools[a1]^'])
    const continued = [
      ...prefix,
      assistant('a2', { text: 'Still exploring.', tools: ['read_file'] }),
    ]
    expect(describe_(groupMessages(continued))).toEqual([
      'm:u1',
      'g:a1[a1=Let me read the diff.]',
      'm:a2+tools',
      'g:a2:tools[a2]^',
    ])
    const moreActivity = [...continued, assistant('a3', { tools: ['grep'] })]
    expect(describe_(groupMessages(moreActivity))).toEqual([
      'm:u1',
      'g:a1[a1=Let me read the diff.,a2=Still exploring.,a3]',
    ])
    const finished = [...moreActivity, assistant('a4', { text: 'Done.' })]
    expect(describe_(groupMessages(finished))).toEqual([
      'm:u1',
      'g:a1[a1=Let me read the diff.,a2=Still exploring.,a3]',
      'm:a4',
    ])
  })

  it('逐条追加纯工具步骤时，活动组的 key 不变', () => {
    const toolRun = [
      user('u1'),
      assistant('a1', { tools: ['read_file'] }),
      assistant('a2', { tools: ['search'] }),
      assistant('a3', { tools: ['edit_file'] }),
    ]
    const fullKeys = groupMessages(toolRun).map(keyOf)
    expect(fullKeys).toEqual(['u1', 'a1'])
    for (let n = 2; n <= toolRun.length; n++) {
      const keys = groupMessages(toolRun.slice(0, n)).map(keyOf)
      expect(keys).toEqual(fullKeys.slice(0, keys.length))
    }
  })

  it('思考-only steps fold into the activity group even without tool calls', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { reasoning: '想一想' }),
      assistant('a2', { text: '答案' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'g:a1[a1~想一想]', 'm:a2'])
  })

  it('merges reasoning-only and tool steps into one activity group', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { reasoning: '先想' }),
      assistant('a2', { tools: ['read_file'] }),
      assistant('a3', { text: '完成' }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'g:a1[a1~先想,a2]', 'm:a3'])
  })

  it('轮次或运行不同就不并组；空回复与纯空白思考照常一条', () => {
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
    const first = groupedWithBlankReasoning[0]
    expect(first).toMatchObject({ kind: 'activity_group', steps: [{ key: 'a5' }] })
    if (first?.kind === 'activity_group') {
      expect(first.steps[0]?.reasoning).toBeUndefined()
    }
  })

  it('folds earlier prose when tools arrive after the last prose block in the same run turn', () => {
    const items = groupMessages([
      user('u1'),
      assistant('a1', { tools: ['read_file'] }),
      assistant('a2', { text: 'found it' }),
      assistant('a3', { tools: ['edit_file'] }),
    ])
    expect(describe_(items)).toEqual(['m:u1', 'g:a1[a1,a2=found it,a3]'])
  })
})
