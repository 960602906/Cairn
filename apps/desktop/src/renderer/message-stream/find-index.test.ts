import { describe, expect, it } from 'vitest'
import type { MessageView, SessionView } from '@cairn/core'
import { buildFindTurns, findHits } from './find-index.js'

const model = { providerId: 'p', modelId: 'm' }

const user = (id: string, turnId: string, text: string, runId = 'r1'): MessageView =>
  ({
    messageId: id,
    role: 'user',
    runId,
    turnId,
    seq: 1,
    ts: 1,
    content: [{ type: 'text', text }],
    mentions: [],
    skills: [],
    agents: [],
  }) as MessageView

const assistant = (
  id: string,
  turnId: string,
  text: string,
  extra: Record<string, unknown> = {},
  runId = 'r1',
): MessageView =>
  ({
    messageId: id,
    role: 'assistant',
    runId,
    turnId,
    seq: 2,
    ts: 2,
    content: [{ type: 'text', text }],
    reasoning: undefined,
    toolCalls: [],
    model,
    incomplete: false,
    ...extra,
  }) as MessageView

describe('会话查找数据索引', () => {
  it('按轮次汇总正文，忽略没有 turnId 与子运行的消息', () => {
    const turns = buildFindTurns(
      [
        user('u1', 't1', '检查 cairn'),
        assistant('a1', 't1', 'Cairn 已处理'),
        assistant('child', 'child-turn', '子任务内容', {}, 'child'),
        { ...user('u2', 't2', '第二轮'), turnId: undefined } as MessageView,
      ],
      { child: { runId: 'child', parentRunId: 'r1' } } as unknown as SessionView['runs'],
      {},
    )
    expect(turns.map((turn) => turn.turnId)).toEqual(['t1'])
    expect(turns[0]!.text).toContain('检查 cairn')
    expect(turns[0]!.text).toContain('Cairn 已处理')
    expect(turns[0]!.text).not.toContain('子任务')
  })

  it('ignores delegated children listed only in delegations when runs are not populated yet', () => {
    const turns = buildFindTurns(
      [user('u1', 't1', '主会话'), assistant('child', 'ct1', '子输出', {}, 'child1')],
      {},
      {},
      [{ childRunId: 'child1', parentRunId: 'r1' } as never],
    )
    expect(turns.map((turn) => turn.turnId)).toEqual(['t1'])
    expect(turns[0]!.text).not.toContain('子输出')
  })

  it('统计每轮内的命中序号，不区分大小写', () => {
    const turns = buildFindTurns(
      [user('u1', 't1', 'cairn Cairn'), assistant('a1', 't2', 'CAIRN')],
      undefined,
      {},
    )
    expect(findHits(turns, 'cairn')).toEqual([
      { turnId: 't1', ordinal: 0 },
      { turnId: 't1', ordinal: 1 },
      { turnId: 't2', ordinal: 0 },
    ])
    expect(findHits(turns, '   ')).toEqual([])
    expect(findHits(turns, 'missing')).toEqual([])
  })

  it('文本转小写改变长度时回退到原文匹配', () => {
    const turns = buildFindTurns([user('u1', 't1', 'İstanbul')], undefined, {})
    expect(turns[0]!.lower).toBeUndefined()
    expect(findHits(turns, 'İstanbul')).toEqual([{ turnId: 't1', ordinal: 0 }])
  })

  it('没有工具结果、没有正文或参数无法序列化时也不报错', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    const turns = buildFindTurns(
      [
        assistant('a1', 't1', '', {
          toolCalls: [{ id: 'call1', name: 'read_file', input: cyclic }],
        }),
        assistant('a2', 't1', '', {
          toolCalls: [{ id: 'call2', name: 'run_command', input: { command: 'pnpm test' } }],
        }),
      ],
      undefined,
      {
        call2: { display: { kind: 'terminal', chunks: [] } },
      } as unknown as SessionView['tools'],
    )
    expect(turns.map((turn) => turn.turnId)).toEqual(['t1'])
    expect(findHits(turns, 'read_file')).toHaveLength(1)
    expect(findHits(turns, 'run_command')).toHaveLength(1)
    expect(buildFindTurns(undefined, undefined, undefined)).toEqual([])
    // 正文为空且没有工具调用的轮次仍保留在索引里，只是没有可搜索文本。
    expect(buildFindTurns([assistant('empty', 't2', '', { content: [] })], undefined, {})).toEqual([
      { turnId: 't2', text: '', lower: '' },
    ])
  })

  it('把思考、工具参数、工具输出与终端输出纳入查找', () => {
    const turns = buildFindTurns(
      [
        assistant('a1', 't1', '正文', {
          reasoning: { text: '思考关键字' },
          toolCalls: [{ id: 'call1', name: 'read_file', input: { path: 'src/secret.ts' } }],
        }),
      ],
      undefined,
      {
        call1: {
          output: [{ type: 'text', text: '文件里的关键字' }],
          display: {
            kind: 'terminal',
            chunks: [{ stream: 'stdout', text: '终端关键字' }],
          },
        },
      } as unknown as SessionView['tools'],
    )
    expect(findHits(turns, '关键字')).toHaveLength(3)
    expect(findHits(turns, 'secret.ts')).toHaveLength(1)
    expect(findHits(turns, 'read_file')).toHaveLength(1)
  })
})
