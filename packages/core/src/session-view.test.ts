import type { EventEnvelope, EventPayload, EventType, TokenUsage } from '@cairn/protocol'
import { describe, expect, it } from 'vitest'
import {
  activeExecutionPlan,
  activeTaskLists,
  createSessionView,
  decodeSessionViewSnapshot,
  encodeSessionView,
  goalUsage,
  isAwaitingGoalEvaluation,
  MAX_LIVE_TOOL_OUTPUT_CHARS,
  openGoal,
  planProgressSteps,
  plansForMessageStream,
  progressTaskList,
  liveProgressTaskList,
  chatSessionStatus,
  proposedPlan,
  resolvePlanPanelPlan,
  reduceSession,
  reduceSessionEvents,
  rootRun,
  sessionStatus,
  taskListForPlan,
  taskListInProgress,
  type SessionView,
} from './index.js'

const SID = 's1'
const RUN = 'r1'
const model = { providerId: 'fake', modelId: 'fake-1' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const text = (t: string) => [{ type: 'text' as const, text: t }]

interface Header {
  runId?: string
  parentRunId?: string
  turnId?: string
  stepId?: string
  sessionId?: string
}

/** 事件构造器：seq 自动递增，ts = seq * 10。 */
function stream() {
  let seq = 0
  return function ev<T extends EventType>(
    type: T,
    payload: EventPayload<T>,
    header: Header = {},
  ): EventEnvelope<T> {
    seq += 1
    const { runId = RUN, sessionId = SID, ...rest } = header
    return { v: 1, sessionId, runId, ...rest, seq, ts: seq * 10, type, payload } as EventEnvelope<T>
  }
}

/** 一轮完整对话：会话创建 → 运行 → 用户消息 → 一步 → 回复 → 完成。 */
function happyPath() {
  const ev = stream()
  const t = { turnId: 't1' }
  const s = { turnId: 't1', stepId: 'st1' }
  return [
    ev('session.created', {
      projectId: 'p1',
      projectPath: '/code/demo',
      workspacePath: '/code/demo',
      title: '新会话',
    }),
    ev('run.created', {
      agent: { id: 'builtin.coder', version: 1 },
      model,
      mode: 'interactive',
      limits,
    }),
    ev('message.user', { messageId: 'm1', content: text('你好') }, t),
    ev('turn.started', {}, t),
    ev('run.state.changed', { from: 'idle', to: 'thinking' }, t),
    ev('step.started', { model }, s),
    ev('message.assistant.delta', { messageId: 'm2', text: '你' }, s),
    ev('message.assistant.completed', { messageId: 'm2', content: text('你好！'), model }, s),
    ev(
      'step.completed',
      { model, finishReason: 'stop', durationMs: 5, usage: { inputTokens: 1, outputTokens: 1 } },
      s,
    ),
    ev('usage.reported', { model, usage: { inputTokens: 10, outputTokens: 3 } }, t),
    ev('run.state.changed', { from: 'thinking', to: 'completed' }, t),
    ev('turn.completed', { durationMs: 70 }, t),
  ]
}

const reduceAll = (events: readonly EventEnvelope[]) =>
  reduceSessionEvents(createSessionView(SID), events)

/** 构造到某一轮正在进行的状态，返回视图和后续事件构造器。 */
function midTurn(): { view: SessionView; ev: ReturnType<typeof stream> } {
  const ev = stream()
  const view = reduceAll([
    ev('run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
    ev('turn.started', {}, { turnId: 't1' }),
    ev('run.state.changed', { from: 'idle', to: 'thinking' }, { turnId: 't1' }),
  ])
  return { view, ev }
}

describe('createSessionView', () => {
  it('初始为空', () => {
    expect(createSessionView(SID)).toEqual({
      sessionId: SID,
      lastSeq: 0,
      info: undefined,
      archived: false,
      crash: undefined,
      runs: {},
      runOrder: [],
      messages: [],
      live: {},
      tools: {},
      liveToolOutput: {},
      usage: { inputTokens: 0, outputTokens: 0 },
      usageByTurn: {},
      contextTokens: undefined,
      checkpoints: [],
      restores: [],
      plans: [],
      taskLists: [],
      goals: {},
      goalOrder: [],
      latestGoalId: undefined,
      openGoalId: undefined,
      delegations: [],
      memoryProposals: [],
      reviewLoops: [],
      pipelineRuns: [],
    })
  })
})

describe('reduceSession：检查点与恢复（M2-08）', () => {
  it('按顺序记录检查点与恢复', () => {
    const ev = stream()
    const a = 'a'.repeat(40)
    const b = 'b'.repeat(40)
    const view = reduceAll([
      ev('checkpoint.created', { checkpointId: a, reason: 'turn_start' }, { turnId: 't1' }),
      ev('checkpoint.created', { checkpointId: b, reason: 'before_restore' }, { runId: SID }),
      ev('checkpoint.restored', { checkpointId: a, truncateConversation: false }, { runId: SID }),
    ])
    expect(view.checkpoints).toEqual([
      {
        checkpointId: a,
        reason: 'turn_start',
        seq: 1,
        runId: RUN,
        turnId: 't1',
        createdAt: 10,
        skippedLarge: [],
        warnings: '',
      },
      {
        checkpointId: b,
        reason: 'before_restore',
        seq: 2,
        runId: SID,
        turnId: undefined,
        createdAt: 20,
        skippedLarge: [],
        warnings: '',
      },
    ])
    expect(view.restores).toEqual([{ checkpointId: a, seq: 3, ts: 30 }])
  })
})

describe('reduceSession：一轮完整对话', () => {
  const events = happyPath()
  const view = reduceAll(events)

  it('会话信息', () => {
    expect(view.info).toEqual({
      projectId: 'p1',
      projectPath: '/code/demo',
      workspacePath: '/code/demo',
      title: '新会话',
      createdAt: 10,
    })
    expect(view.lastSeq).toBe(events.length)
  })

  it('用户消息带上 @ 引用，展开的上下文不进视图', () => {
    const ev = stream()
    const mentioned = reduceAll([
      ev('message.user', {
        messageId: 'm1',
        content: text('看看 @src'),
        mentions: [{ path: 'src', kind: 'dir' }],
        context: '<directory path="src/">\na.ts\n</directory>',
      }),
    ])
    expect(mentioned.messages[0]).toMatchObject({
      role: 'user',
      content: text('看看 @src'),
      mentions: [{ path: 'src', kind: 'dir' }],
    })
    expect(mentioned.messages[0]).not.toHaveProperty('context')
  })

  it('用户消息带上 / 技能与 @Agent，技能正文不进视图', () => {
    const ev = stream()
    const view = reduceAll([
      ev('message.user', {
        messageId: 'm1',
        content: text('/review @审查员 看看'),
        skills: [{ name: 'review' }],
        agents: [{ agentId: 'user.review', name: '审查员' }],
        context: '<skill name="review">\n正文\n</skill>',
      }),
    ])
    expect(view.messages[0]).toMatchObject({
      role: 'user',
      skills: [{ name: 'review' }],
      agents: [{ agentId: 'user.review', name: '审查员' }],
      mentions: [],
    })
    expect(view.messages[0]).not.toHaveProperty('context')
  })

  it('消息列表', () => {
    expect(view.messages).toEqual([
      {
        role: 'user',
        messageId: 'm1',
        runId: RUN,
        turnId: 't1',
        seq: 3,
        ts: 30,
        content: text('你好'),
        mentions: [],
        skills: [],
        agents: [],
      },
      {
        role: 'assistant',
        messageId: 'm2',
        runId: RUN,
        turnId: 't1',
        seq: 8,
        ts: 80,
        content: text('你好！'),
        reasoning: undefined,
        toolCalls: [],
        model,
        incomplete: false,
      },
    ])
  })

  it('运行、轮次与步骤', () => {
    const run = view.runs[RUN]
    expect(view.runOrder).toEqual([RUN])
    expect(run).toMatchObject({
      runId: RUN,
      parentRunId: undefined,
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      limits,
      state: 'completed',
      createdAt: 20,
    })
    expect(run?.turn).toEqual({
      turnId: 't1',
      status: 'completed',
      startedAt: 40,
      endedAt: 120,
      stepCount: 1,
      step: {
        stepId: 'st1',
        model,
        status: 'completed',
        startedAt: 60,
        finishReason: 'stop',
        durationMs: 5,
      },
      durationMs: 70,
      abortReason: undefined,
      error: undefined,
      retryable: undefined,
      limitReached: undefined,
      retry: undefined,
    })
  })

  it('用量只统计 usage.reported', () => {
    expect(view.usage).toEqual({ inputTokens: 10, outputTokens: 3 })
    expect(view.runs[RUN]?.usage).toEqual({ inputTokens: 10, outputTokens: 3 })
  })

  it('按轮次累计用量（M2-03）', () => {
    const turns = Object.keys(view.usageByTurn)
    expect(turns).toHaveLength(1)
    expect(view.usageByTurn[turns[0]!]).toEqual({ inputTokens: 10, outputTokens: 3 })
  })

  it('上下文占用取最近一次用量（M2-04）', () => {
    expect(view.contextTokens).toBe(13)
  })

  it('后台补全用量计入统计但不改上下文圆环（M3-01）', () => {
    const auxiliary = {
      v: 1 as const,
      sessionId: SID,
      runId: RUN,
      turnId: 't1',
      seq: view.lastSeq + 1,
      ts: view.lastSeq * 10 + 10,
      type: 'usage.reported' as const,
      payload: {
        model,
        usage: { inputTokens: 4, outputTokens: 2 },
        auxiliary: true as const,
      },
    }
    const next = reduceSession(view, auxiliary)
    expect(next.contextTokens).toBe(13)
    expect(next.usage).toEqual({ inputTokens: 14, outputTokens: 5 })
    expect(next.runs[RUN]?.usage).toEqual({ inputTokens: 14, outputTokens: 5 })
    expect(next.usageByTurn['t1']).toEqual({ inputTokens: 14, outputTokens: 5 })

    const alone = reduceSession(createSessionView(SID), { ...auxiliary, seq: 1 })
    expect(alone.contextTokens).toBeUndefined()
    expect(alone.usage).toEqual({ inputTokens: 4, outputTokens: 2 })
  })

  it('压缩后圆环立刻下降，消息仍在，失败提示只出现一次（M3-03）', () => {
    const base = {
      v: 1 as const,
      sessionId: SID,
      runId: RUN,
      turnId: 't1',
      ts: 1,
    }
    const compacted = reduceSession(view, {
      ...base,
      seq: view.lastSeq + 1,
      type: 'context.compacted',
      payload: {
        summary: '只剩目标',
        coversTurns: ['t1', 't1'] as [string, string],
        tokensAfter: 40,
      },
    })
    expect(compacted.compaction).toEqual({ summary: '只剩目标', seq: view.lastSeq + 1 })
    expect(compacted.contextTokens).toBe(40)
    expect(compacted.messages).toBe(view.messages)

    const firstDrop = reduceSession(view, {
      ...base,
      seq: view.lastSeq + 2,
      type: 'context.compacted',
      payload: {
        summary: '',
        coversTurns: ['t1', 't1'] as [string, string],
        degraded: true,
        omittedToolCallIds: ['c1'],
        tokensAfter: 20,
      },
    })
    expect(firstDrop.toolOutputOmitted).toEqual({ seq: view.lastSeq + 2 })
    expect(firstDrop.compaction).toBeUndefined()
    const again = reduceSession(firstDrop, {
      ...base,
      seq: view.lastSeq + 3,
      type: 'context.compacted',
      payload: { summary: '', coversTurns: ['t1', 't1'] as [string, string], degraded: true },
    })
    expect(again.toolOutputOmitted).toEqual({ seq: view.lastSeq + 2 })
  })

  it('sessionStatus 为 idle', () => {
    expect(sessionStatus(view)).toBe('idle')
  })
})

describe('reduceSession：幂等与乱序', () => {
  const events = happyPath()
  const view = reduceAll(events)

  it('重复归约全部事件结果不变且返回原对象', () => {
    expect(reduceSessionEvents(view, events)).toBe(view)
  })

  it('补发与实时重叠时不产生重复消息', () => {
    const half = reduceAll(events.slice(0, 8))
    const resumed = reduceSessionEvents(half, events.slice(4))
    expect(resumed).toEqual(view)
  })

  it('seq 不大于 lastSeq 的迟到事件被忽略', () => {
    const late = { ...events[2]!, seq: 1 } as EventEnvelope
    expect(reduceSession(view, late)).toBe(view)
  })

  it('其他会话的事件被忽略', () => {
    const other = stream()('session.archived', {}, { sessionId: 'other' })
    expect(reduceSession(createSessionView(SID), other)).toEqual(createSessionView(SID))
  })

  it('增量事件不推进 lastSeq', () => {
    const delta = events.find((e) => e.type === 'message.assistant.delta')!
    const before = reduceAll(events.slice(0, 6))
    expect(reduceSession(before, delta).lastSeq).toBe(before.lastSeq)
  })

  it('不认识的运行：事件只推进 lastSeq', () => {
    const ev = stream()
    const start = createSessionView(SID)
    const events2 = [
      ev('run.state.changed', { from: 'idle', to: 'thinking' }),
      ev('run.disposed', {}),
      ev('turn.started', {}, { turnId: 't1' }),
      ev('step.started', { model }, { turnId: 't1', stepId: 'st1' }),
      ev('usage.reported', { model, usage: { inputTokens: 1, outputTokens: 1 } }),
    ]
    const view2 = reduceSessionEvents(start, events2)
    expect(view2.runs).toEqual({})
    expect(view2.lastSeq).toBe(5)
    // 会话级用量仍然统计；没有 turnId 的用量不计入任何一轮。
    expect(view2.usage).toEqual({ inputTokens: 1, outputTokens: 1 })
    expect(view2.usageByTurn).toEqual({})
  })

  it('未处理的事件类型只推进 lastSeq', () => {
    const { view: v, ev } = midTurn()
    const next = reduceSession(
      v,
      ev(
        'approval.requested',
        { approvalId: 'a1', toolCallId: 'c1', matchedRuleIds: [], reasonCode: 'rule.ask' },
        { turnId: 't1' },
      ),
    )
    expect(next).toEqual({ ...v, lastSeq: v.lastSeq + 1 })
  })
})

describe('reduceSession：会话事件', () => {
  it('重命名、归档、重复创建', () => {
    const ev = stream()
    const created = {
      projectId: 'p',
      projectPath: '/a',
      workspacePath: '/a',
      title: '旧',
    }
    const binding = {
      teamId: 'user.team-1',
      name: { 'zh-CN': '日常协作' },
      version: 2,
      pattern: 'delegate' as const,
    }
    const view = reduceAll([
      ev('session.renamed', { title: '太早' }),
      ev('session.created', created),
      ev('session.created', { ...created, title: '重复' }),
      ev('session.renamed', { title: '新' }),
      ev('session.model.changed', { model: { providerId: 'p', modelId: 'm2' } }),
      ev('session.thinkingLevel.changed', { thinkingLevel: 'low' }),
      ev('session.team.changed', { team: binding }),
      ev('session.archived', {}),
    ])
    expect(view.info?.title).toBe('新')
    expect(view.info?.model).toEqual({ providerId: 'p', modelId: 'm2' })
    expect(view.info?.thinkingLevel).toBe('low')
    expect(view.info?.team).toMatchObject({ teamId: 'user.team-1', version: 2 })
    expect(view.teamChanges).toEqual([{ seq: 7, team: binding }])
    expect(view.info?.createdAt).toBe(20)
    expect(view.archived).toBe(true)
    expect(sessionStatus(view)).toBe('archived')
    const restored = reduceSession(view, ev('session.unarchived', {}))
    expect(restored.archived).toBe(false)
    expect(sessionStatus(restored)).not.toBe('archived')
    // 省略 team 表示改回普通 Agent；同样记一条变化，界面据此不再显示团队分隔。
    const cleared = reduceSession(view, ev('session.team.changed', {}))
    expect(cleared.info?.team).toBeUndefined()
    expect(cleared.teamChanges?.at(-1)).toEqual({ seq: 10, team: undefined })
    // 相同的绑定重复送达时不重复记录。
    const again = reduceSession(
      reduceSession(cleared, ev('session.team.changed', { team: binding })),
      ev('session.team.changed', { team: binding }),
    )
    expect(again.teamChanges).toHaveLength(3)
    const early = reduceAll([
      ev('session.model.changed', { model: { providerId: 'p', modelId: 'm' } }),
      ev('session.thinkingLevel.changed', { thinkingLevel: 'high' }),
      ev('session.team.changed', {}),
    ])
    expect(early.info).toBeUndefined()
    expect(early.teamChanges).toBeUndefined()
  })

  it('崩溃后显示 crashed，开始新一轮时清除', () => {
    const { view, ev } = midTurn()
    const crashed = reduceSession(view, ev('session.crashed', { error: { code: 'host.crashed' } }))
    expect(crashed.crash).toEqual({ code: 'host.crashed' })
    expect(sessionStatus(crashed)).toBe('crashed')
    const resumed = reduceSessionEvents(crashed, [
      ev('run.state.changed', { from: 'thinking', to: 'interrupted' }, { turnId: 't1' }),
      ev('turn.started', {}, { turnId: 't2' }),
    ])
    expect(resumed.crash).toBeUndefined()
    expect(resumed.runs[RUN]?.turn?.turnId).toBe('t2')
  })
})

describe('reduceSession：运行', () => {
  it('重复的 run.created 被忽略', () => {
    const { view, ev } = midTurn()
    const dup = ev('run.created', {
      agent: { id: 'b', version: 2 },
      model,
      mode: 'unattended',
      limits,
    })
    const next = reduceSession(view, dup)
    expect(next.runs).toBe(view.runs)
    expect(next.runOrder).toEqual([RUN])
  })

  it('非法状态转换被忽略', () => {
    const { view, ev } = midTurn()
    const next = reduceSession(view, ev('run.state.changed', { from: 'thinking', to: 'disposed' }))
    expect(next.runs[RUN]?.state).toBe('thinking')
  })

  it('run.disposed 使运行进入终态，重复时忽略', () => {
    const { view, ev } = midTurn()
    const disposed = reduceSession(view, ev('run.disposed', {}))
    expect(disposed.runs[RUN]?.state).toBe('disposed')
    const again = reduceSession(disposed, ev('run.disposed', {}))
    expect(again.runs).toBe(disposed.runs)
  })

  it('子运行记录 parentRunId，sessionStatus 以顶层运行为准', () => {
    const { view, ev } = midTurn()
    const next = reduceSessionEvents(view, [
      ev(
        'run.created',
        { agent: { id: 'x', version: 1 }, model, mode: 'unattended', limits },
        { runId: 'child', parentRunId: RUN },
      ),
      ev('turn.started', {}, { runId: 'child', turnId: 'ct' }),
      ev('run.state.changed', { from: 'idle', to: 'thinking' }, { runId: 'child', turnId: 'ct' }),
    ])
    expect(next.runOrder).toEqual([RUN, 'child'])
    expect(next.runs.child?.parentRunId).toBe(RUN)
    expect(rootRun(next)?.runId).toBe(RUN)
    expect(sessionStatus(next)).toBe('running')
  })

  it('委派记录来自 run.delegated，并用 run.child.completed 补齐结果', () => {
    const { view, ev } = midTurn()
    const delegated = reduceSession(
      view,
      ev(
        'run.delegated',
        {
          childRunId: 'child',
          agent: { id: 'builtin.reviewer', version: 2 },
          task: '检查登录流程',
          workspace: 'shared',
          budget: { maxStepsPerTurn: 8 },
        },
        { turnId: 't1' },
      ),
    )
    expect(delegated.delegations).toEqual([
      {
        childRunId: 'child',
        parentRunId: RUN,
        agent: { id: 'builtin.reviewer', version: 2 },
        task: '检查登录流程',
        workspace: 'shared',
        workspacePath: undefined,
        budget: { maxStepsPerTurn: 8 },
        turnId: 't1',
        createdAt: delegated.delegations[0]?.createdAt,
        completed: undefined,
      },
    ])
    const duplicate = reduceSession(
      delegated,
      ev(
        'run.delegated',
        {
          childRunId: 'child',
          agent: { id: 'builtin.reviewer', version: 2 },
          task: '重复',
        },
        { turnId: 't1' },
      ),
    )
    expect(duplicate.delegations).toBe(delegated.delegations)

    const completed = reduceSession(
      duplicate,
      ev(
        'run.child.completed',
        {
          childRunId: 'child',
          status: 'completed',
          summary: '没有发现阻塞问题',
          usage: { inputTokens: 12, outputTokens: 4 },
          changeSetId: 'cs1',
          issues: ['建议补测试'],
        },
        { turnId: 't1' },
      ),
    )
    expect(completed.delegations[0]?.completed).toEqual({
      status: 'completed',
      summary: '没有发现阻塞问题',
      usage: { inputTokens: 12, outputTokens: 4 },
      changeSetId: 'cs1',
      issues: ['建议补测试'],
    })
  })

  it('未知子运行的完成事件只推进 seq', () => {
    const { view, ev } = midTurn()
    const next = reduceSession(
      view,
      ev('run.child.completed', { childRunId: 'missing', status: 'failed' }),
    )
    expect(next.delegations).toBe(view.delegations)
    expect(next.lastSeq).toBe(view.lastSeq + 1)
  })

  it('子运行中止后没有完成事件时，委派补记为 aborted', () => {
    const { view, ev } = midTurn()
    const delegated = reduceSession(
      view,
      ev('run.delegated', {
        childRunId: 'child',
        agent: { id: 'builtin.reviewer', version: 2 },
        task: '检查登录流程',
      }),
    )
    const aborted = reduceSession(
      delegated,
      ev(
        'turn.aborted',
        { reason: 'shutdown' },
        { runId: 'child', parentRunId: RUN, turnId: 'ct' },
      ),
    )
    expect(aborted.delegations[0]?.completed).toEqual({
      status: 'aborted',
      summary: undefined,
      usage: undefined,
      changeSetId: undefined,
      issues: undefined,
    })
  })

  it('子运行被中断或释放时也补记委派为 aborted', () => {
    const { view, ev } = midTurn()
    const delegated = reduceSession(
      view,
      ev('run.delegated', {
        childRunId: 'child',
        agent: { id: 'builtin.reviewer', version: 2 },
        task: '检查登录流程',
      }),
    )
    const interrupted = reduceSession(
      delegated,
      ev(
        'run.state.changed',
        { from: 'thinking', to: 'interrupted', reason: 'host_lost' },
        { runId: 'child', parentRunId: RUN, turnId: 'ct' },
      ),
    )
    expect(interrupted.delegations[0]?.completed?.status).toBe('aborted')

    const disposed = reduceSession(
      delegated,
      ev('run.disposed', { reason: 'shutdown' }, { runId: 'child', parentRunId: RUN }),
    )
    expect(disposed.delegations[0]?.completed?.status).toBe('aborted')
  })

  it('子运行失败后没有完成事件时，委派按失败或限额收尾', () => {
    const { view, ev } = midTurn()
    const delegated = reduceSessionEvents(view, [
      ev('run.delegated', {
        childRunId: 'child',
        agent: { id: 'builtin.reviewer', version: 2 },
        task: '检查登录流程',
      }),
      ev(
        'run.created',
        { agent: { id: 'builtin.reviewer', version: 2 }, model, mode: 'interactive', limits },
        { runId: 'child', parentRunId: RUN },
      ),
      ev('turn.started', {}, { runId: 'child', parentRunId: RUN, turnId: 'ct' }),
      ev(
        'run.state.changed',
        { from: 'idle', to: 'thinking' },
        { runId: 'child', parentRunId: RUN, turnId: 'ct' },
      ),
    ])
    const failed = reduceSession(
      delegated,
      ev(
        'turn.failed',
        { error: { code: 'model.error' }, retryable: false },
        { runId: 'child', parentRunId: RUN, turnId: 'ct' },
      ),
    )
    expect(failed.delegations[0]?.completed?.status).toBe('failed')

    const limited = reduceSessionEvents(delegated, [
      ev(
        'turn.limit_reached',
        { limit: 'maxStepsPerTurn', value: 50 },
        { runId: 'child', parentRunId: RUN, turnId: 'ct' },
      ),
      ev(
        'turn.failed',
        { error: { code: 'run.limit_reached' }, retryable: true },
        { runId: 'child', parentRunId: RUN, turnId: 'ct' },
      ),
    ])
    expect(limited.delegations[0]?.completed?.status).toBe('limit_reached')
  })

  it('父运行中止时一并补记委派，迟到的完成事件仍以真实结果为准', () => {
    const { view, ev } = midTurn()
    const delegated = reduceSession(
      view,
      ev('run.delegated', {
        childRunId: 'child',
        agent: { id: 'builtin.reviewer', version: 2 },
        task: '检查登录流程',
      }),
    )
    const parentAborted = reduceSession(
      delegated,
      ev('turn.aborted', { reason: 'user' }, { turnId: 't1' }),
    )
    expect(parentAborted.delegations[0]?.completed?.status).toBe('aborted')

    const completed = reduceSession(
      parentAborted,
      ev('run.child.completed', { childRunId: 'child', status: 'completed' }),
    )
    const childAborted = reduceSession(
      completed,
      ev(
        'turn.aborted',
        { reason: 'shutdown' },
        { runId: 'child', parentRunId: RUN, turnId: 'ct' },
      ),
    )
    expect(childAborted.delegations[0]?.completed?.status).toBe('completed')
  })

  it.each([
    [['thinking'], 'running'],
    [['thinking', 'tooling'], 'running'],
    [['thinking', 'tooling', 'awaiting_children'], 'running'],
    [['thinking', 'aborting'], 'running'],
    [['thinking', 'tooling', 'awaiting_approval'], 'waiting_approval'],
    [['thinking', 'failed'], 'failed'],
    [['thinking', 'interrupted'], 'interrupted'],
    [['thinking', 'completed'], 'idle'],
    [['thinking', 'aborting', 'idle'], 'idle'],
    [['disposed'], 'idle'],
  ] as const)('sessionStatus：状态经过 %j 后为 %s', (path, expected) => {
    const ev = stream()
    let from: string = 'idle'
    const events: EventEnvelope[] = [
      ev('run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
    ]
    for (const to of path) {
      events.push(ev('run.state.changed', { from, to } as EventPayload<'run.state.changed'>))
      from = to
    }
    const view = reduceAll(events)
    expect(view.runs[RUN]?.state).toBe(path.at(-1))
    expect(sessionStatus(view)).toBe(expected)
  })

  it('没有运行时 sessionStatus 为 idle', () => {
    expect(rootRun(createSessionView(SID))).toBeUndefined()
    expect(sessionStatus(createSessionView(SID))).toBe('idle')
  })

  it('轮次进行中时即使运行状态晚一条事件也显示运行中', () => {
    const ev = stream()
    const t = { turnId: 't1' }
    const created = reduceAll([
      ev('run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
    ])
    expect(sessionStatus(created)).toBe('idle')
    // turn.started 先于 run.state.changed(→thinking) 到达：仍显示运行中
    const started = reduceSession(created, ev('turn.started', {}, t))
    expect(sessionStatus(started)).toBe('running')
    const thinking = reduceSession(
      started,
      ev('run.state.changed', { from: 'idle', to: 'thinking' }, t),
    )
    expect(sessionStatus(thinking)).toBe('running')
    // run.state.changed(→completed) 先于 turn.completed 到达：仍显示运行中
    const completedState = reduceSession(
      thinking,
      ev('run.state.changed', { from: 'thinking', to: 'completed' }, t),
    )
    expect(sessionStatus(completedState)).toBe('running')
    const completed = reduceSession(completedState, ev('turn.completed', { durationMs: 1 }, t))
    expect(sessionStatus(completed)).toBe('idle')
  })
})

describe('reduceSession：轮次', () => {
  it('缺少 turnId 的 turn.started 被忽略', () => {
    const { view, ev } = midTurn()
    const next = reduceSession(view, ev('turn.started', {}))
    expect(next.runs).toBe(view.runs)
  })

  it('记录本轮读到的 AGENTS.md，下一轮没读到就清掉', () => {
    const { view, ev } = midTurn()
    const agentsMd = { sha256: 'a'.repeat(64), bytes: 12, truncated: false, lines: 3 }
    const loaded = reduceSession(
      view,
      ev('turn.started', { context: { agentsMd } }, { turnId: 't2' }),
    )
    expect(loaded.agentsMd).toEqual({ lines: 3, truncated: false })
    const cleared = reduceSession(loaded, ev('turn.started', {}, { turnId: 't3' }))
    expect(cleared.agentsMd).toBeUndefined()
  })

  it('记下会话要点，下一轮不会清掉，也不改消息列表', () => {
    const { view, ev } = midTurn()
    const before = view.messages.length
    const noted = reduceSession(
      view,
      ev('session.brief.updated', { content: '目标：修复测试', editedBy: 'agent' }),
    )
    expect(noted.brief).toEqual({ content: '目标：修复测试', editedBy: 'agent' })
    expect(noted.messages).toHaveLength(before)
    const kept = reduceSession(noted, ev('turn.started', {}, { turnId: 't3' }))
    expect(kept.brief).toEqual(noted.brief)
    const edited = reduceSession(
      kept,
      ev('session.brief.updated', { content: '不要改 API', editedBy: 'user' }),
    )
    expect(edited.brief).toEqual({ content: '不要改 API', editedBy: 'user' })
    const same = reduceSession(
      edited,
      ev('session.brief.updated', { content: '不要改 API', editedBy: 'user' }),
    )
    expect(same.brief).toEqual(edited.brief)
    expect(same.messages).toBe(edited.messages)
    const cleared = reduceSession(
      edited,
      ev('session.brief.updated', { content: '  ', editedBy: 'user' }),
    )
    expect(cleared.brief).toBeUndefined()
  })

  it('重复的 turn.started 不会重置轮次', () => {
    const { view, ev } = midTurn()
    const withStep = reduceSession(
      view,
      ev('step.started', { model }, { turnId: 't1', stepId: 'a' }),
    )
    const next = reduceSession(withStep, ev('turn.started', {}, { turnId: 't1' }))
    expect(next.runs).toBe(withStep.runs)
    expect(next.runs[RUN]?.turn?.stepCount).toBe(1)
  })

  it('中止', () => {
    const { view, ev } = midTurn()
    const next = reduceSession(view, ev('turn.aborted', { reason: 'user' }, { turnId: 't1' }))
    expect(next.runs[RUN]?.turn).toMatchObject({
      status: 'aborted',
      abortReason: 'user',
      endedAt: 40,
    })
  })

  it('限额后失败', () => {
    const { view, ev } = midTurn()
    const err = { code: 'run.limit.steps' }
    const next = reduceSessionEvents(view, [
      ev('turn.limit_reached', { limit: 'maxStepsPerTurn', value: 50 }, { turnId: 't1' }),
      ev('turn.failed', { error: err, retryable: false }, { turnId: 't1' }),
    ])
    expect(next.runs[RUN]?.turn).toMatchObject({
      status: 'failed',
      error: err,
      retryable: false,
      limitReached: { limit: 'maxStepsPerTurn', value: 50 },
    })
  })

  it('等待重试：下一步开始或轮次结束时清除', () => {
    const { view, ev } = midTurn()
    const err = { code: 'model.rate_limited' }
    const waiting = reduceSession(
      view,
      ev('model.retry', { attempt: 1, maxRetries: 3, delayMs: 1000, error: err }, { turnId: 't1' }),
    )
    expect(waiting.runs[RUN]?.turn?.retry).toEqual({
      attempt: 1,
      maxRetries: 3,
      delayMs: 1000,
      error: err,
      at: expect.any(Number),
    })
    const resumed = reduceSession(
      waiting,
      ev('step.started', { model }, { turnId: 't1', stepId: 'st9' }),
    )
    expect(resumed.runs[RUN]?.turn?.retry).toBeUndefined()
    const failed = reduceSessionEvents(waiting, [
      ev('turn.failed', { error: err, retryable: true }, { turnId: 't1' }),
      ev('model.retry', { attempt: 2, maxRetries: 3, delayMs: 2000, error: err }, { turnId: 't1' }),
    ])
    expect(failed.runs[RUN]?.turn).toMatchObject({ status: 'failed', retry: undefined })
  })

  it('已结束的轮次不再接受结束、限额与步骤事件', () => {
    const { view, ev } = midTurn()
    const done = reduceSession(view, ev('turn.completed', { durationMs: 1 }, { turnId: 't1' }))
    const after = reduceSessionEvents(done, [
      ev('turn.failed', { error: { code: 'x' }, retryable: true }, { turnId: 't1' }),
      ev('turn.aborted', { reason: 'user' }, { turnId: 't1' }),
      ev('turn.limit_reached', { limit: 'maxStepsPerTurn', value: 1 }, { turnId: 't1' }),
      ev('step.started', { model }, { turnId: 't1', stepId: 'late' }),
    ])
    expect(after.runs).toBe(done.runs)
  })

  it('不属于当前轮次的事件被忽略', () => {
    const { view, ev } = midTurn()
    const next = reduceSessionEvents(view, [
      ev('turn.completed', { durationMs: 1 }, { turnId: 'old' }),
      ev('step.started', { model }, { turnId: 'old', stepId: 'x' }),
      ev('turn.aborted', { reason: 'user' }),
    ])
    expect(next.runs).toBe(view.runs)
  })

  it('还没有轮次时轮次事件被忽略', () => {
    const ev = stream()
    const view = reduceAll([
      ev('run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
    ])
    const next = reduceSession(view, ev('turn.completed', { durationMs: 1 }, { turnId: 't1' }))
    expect(next.runs).toBe(view.runs)
  })
})

describe('reduceSession：步骤', () => {
  it('多个步骤计数，当前步骤为最后一个', () => {
    const { view, ev } = midTurn()
    const s1 = { turnId: 't1', stepId: 'a' }
    const s2 = { turnId: 't1', stepId: 'b' }
    const next = reduceSessionEvents(view, [
      ev('step.started', { model }, s1),
      ev('step.completed', { model, finishReason: 'tool_calls', durationMs: 3 }, s1),
      ev('step.started', { model }, s2),
    ])
    expect(next.runs[RUN]?.turn?.stepCount).toBe(2)
    expect(next.runs[RUN]?.turn?.step).toMatchObject({ stepId: 'b', status: 'running' })
  })

  it('无效的步骤事件被忽略', () => {
    const { view, ev } = midTurn()
    const s1 = { turnId: 't1', stepId: 'a' }
    const started = reduceSession(view, ev('step.started', { model }, s1))
    const done = reduceSession(
      started,
      ev('step.completed', { model, finishReason: 'stop', durationMs: 1 }, s1),
    )
    const ignored = reduceSessionEvents(done, [
      // 缺少 stepId
      ev('step.started', { model }, { turnId: 't1' }),
      // 重复开始同一步骤
      ev('step.started', { model }, s1),
      // 重复完成
      ev('step.completed', { model, finishReason: 'stop', durationMs: 1 }, s1),
      // 不是当前步骤
      ev(
        'step.completed',
        { model, finishReason: 'stop', durationMs: 1 },
        { turnId: 't1', stepId: 'z' },
      ),
    ])
    expect(ignored.runs).toBe(done.runs)
    const noStep = reduceSession(
      view,
      ev('step.completed', { model, finishReason: 'stop', durationMs: 1 }, s1),
    )
    expect(noStep.runs).toBe(view.runs)
  })
})

describe('reduceSession：消息', () => {
  it('把先落库、尚无 turnId 的用户消息关联到随后开始的轮次', () => {
    const ev = stream()
    const view = reduceAll([
      ev('run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
      ev('message.user', { messageId: 'm1', content: text('你好') }),
      ev('turn.started', {}, { turnId: 't1' }),
    ])
    expect(view.messages[0]).toMatchObject({ messageId: 'm1', turnId: 't1' })
  })

  it('轮次已经开始时，后到的用户消息直接归入该轮', () => {
    const { view, ev } = midTurn()
    const next = reduceSession(view, ev('message.user', { messageId: 'm1', content: text('补充') }))
    expect(next.messages[0]).toMatchObject({ messageId: 'm1', turnId: 't1' })
  })

  it('同一 messageId 原位替换，保留推理与工具调用', () => {
    const { view, ev } = midTurn()
    const s = { turnId: 't1', stepId: 'a' }
    const call = { id: 'c1', name: 'read', input: { path: 'a.ts' } }
    const next = reduceSessionEvents(view, [
      ev('message.assistant.completed', { messageId: 'm2', content: text('旧'), model }, s),
      ev('message.user', { messageId: 'm3', content: text('后') }, s),
      ev(
        'message.assistant.completed',
        {
          messageId: 'm2',
          content: text('新'),
          model,
          reasoning: { text: '想', providerId: 'fake' },
          toolCalls: [call],
        },
        s,
      ),
    ])
    expect(next.messages.map((m) => m.messageId)).toEqual(['m2', 'm3'])
    expect(next.messages[0]).toMatchObject({
      role: 'assistant',
      content: text('新'),
      reasoning: { text: '想', providerId: 'fake' },
      toolCalls: [call],
      seq: 6,
    })
  })
})

describe('用量累加', () => {
  const usageOf = (...items: TokenUsage[]) => {
    const ev = stream()
    return reduceAll([
      ev('run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
      ...items.map((usage) => ev('usage.reported', { model, usage })),
    ]).usage
  }

  it('可选字段只在出现过时累加', () => {
    expect(
      usageOf({ inputTokens: 1, outputTokens: 2 }, { inputTokens: 3, outputTokens: 4 }),
    ).toEqual({
      inputTokens: 4,
      outputTokens: 6,
    })
    expect(
      usageOf(
        { inputTokens: 1, outputTokens: 1, cacheReadTokens: 5 },
        { inputTokens: 1, outputTokens: 1, reasoningTokens: 7 },
        { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1 },
      ),
    ).toEqual({ inputTokens: 3, outputTokens: 3, cacheReadTokens: 6, reasoningTokens: 7 })
  })
})

describe('reduceSession：工具调用（M1-05c）', () => {
  const t = { turnId: 't1' }
  const out = (
    ev: ReturnType<typeof stream>,
    toolCallId: string,
    txt: string,
    channel: 'stdout' | 'stderr' = 'stdout',
  ) => ev('tool.output.delta', { toolCallId, stream: channel, text: txt }, t)

  it('请求 → 开始 → 输出 → 完成：实时输出合并同一输出流，完成后丢弃', () => {
    const { view: v0, ev } = midTurn()
    let v = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c1', name: 'run_command', input: { cmd: 'ls' } }, t),
      ev('tool.started', { toolCallId: 'c1' }, t),
      out(ev, 'c1', 'a'),
      out(ev, 'c1', 'b'),
      out(ev, 'c1', 'oops', 'stderr'),
    ])
    expect(v.tools['c1']).toMatchObject({ status: 'running', name: 'run_command', turnId: 't1' })
    expect(v.liveToolOutput['c1']).toMatchObject({
      runId: RUN,
      chunks: [
        { stream: 'stdout', text: 'ab' },
        { stream: 'stderr', text: 'oops' },
      ],
      omittedChars: 0,
    })
    const completed = ev(
      'tool.completed',
      { toolCallId: 'c1', output: text('ab'), truncated: true, durationMs: 3 },
      t,
    )
    v = reduceSession(v, completed)
    expect(v.tools['c1']).toMatchObject({
      status: 'completed',
      output: text('ab'),
      display: undefined,
      truncated: true,
      durationMs: 3,
    })
    expect(v.liveToolOutput).toEqual({})
    expect(v.lastSeq).toBe(completed.seq)
  })

  it('tool.completed 的 display 进入工具视图（M2-06）', () => {
    const { view: v0, ev } = midTurn()
    const display = {
      kind: 'terminal' as const,
      exitCode: 1,
      timedOut: false,
      aborted: false,
      durationMs: 3,
      shell: 'bash',
      cwd: '/w',
      chunks: [{ stream: 'stderr' as const, text: '\x1b[31mfail\x1b[0m' }],
      omittedChars: 0,
    }
    const v = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c1', name: 'run_command', input: {} }, t),
      ev('tool.completed', { toolCallId: 'c1', output: text('x'), durationMs: 3, display }, t),
    ])
    expect(v.tools['c1']?.display).toEqual(display)
  })

  it('tool.started 的沙箱进入视图，完成时优先采用 display 的沙箱（M5-05）', () => {
    const started = {
      profile: 'workspace-write' as const,
      network: 'none' as const,
      mechanism: 'restricted-token' as const,
      enforced: true,
      networkIsolated: false,
    }
    const completed = { ...started, profile: 'read-only' as const }
    const display = {
      kind: 'terminal' as const,
      exitCode: 0,
      timedOut: false,
      aborted: false,
      durationMs: 3,
      shell: 'bash',
      cwd: '/w',
      chunks: [],
      omittedChars: 0,
      sandbox: completed,
    }
    const { view: v0, ev } = midTurn()
    const running = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c1', name: 'run_command', input: {} }, t),
      ev('tool.started', { toolCallId: 'c1', sandbox: started }, t),
    ])
    expect(running.tools['c1']?.sandbox).toEqual(started)

    const done = reduceSession(
      running,
      ev('tool.completed', { toolCallId: 'c1', output: text('x'), durationMs: 3, display }, t),
    )
    expect(done.tools['c1']?.sandbox).toEqual(completed)

    const { sandbox: _sandbox, ...fallbackDisplay } = display
    const noDisplaySandbox = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c2', name: 'run_command', input: {} }, t),
      ev('tool.started', { toolCallId: 'c2', sandbox: started }, t),
      ev(
        'tool.completed',
        { toolCallId: 'c2', output: text('x'), durationMs: 3, display: fallbackDisplay },
        t,
      ),
    ])
    expect(noDisplaySandbox.tools['c2']?.sandbox).toEqual(started)
  })

  it('只用持久化事件与加上增量归约，结果相同', () => {
    const { view: v0, ev } = midTurn()
    const events = [
      ev('tool.requested', { toolCallId: 'c1', name: 'x', input: {} }, t),
      ev('tool.started', { toolCallId: 'c1' }, t),
      out(ev, 'c1', 'a'),
      ev('tool.completed', { toolCallId: 'c1', output: [], durationMs: 1 }, t),
    ]
    const withLive = reduceSessionEvents(v0, events)
    const persisted = reduceSessionEvents(
      v0,
      events.filter((e) => e.type !== 'tool.output.delta'),
    )
    expect(withLive).toEqual(persisted)

    // run.disposed 清理该 run 的 liveToolOutput
    const disposed = reduceSession(withLive, ev('run.disposed', {}))
    expect(disposed.liveToolOutput).toEqual({})
  })

  it('失败与取消；结束后的事件与增量被忽略', () => {
    const { view: v0, ev } = midTurn()
    const v = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c1', name: 'x', input: {} }, t),
      ev('tool.requested', { toolCallId: 'c2', name: 'x', input: {} }, t),
      ev('tool.failed', { toolCallId: 'c1', error: { code: 'tool.denied' } }, t),
      ev('tool.cancelled', { toolCallId: 'c2', reason: 'user' }, t),
    ])
    expect(v.tools['c1']).toMatchObject({ status: 'failed', error: { code: 'tool.denied' } })
    expect(v.tools['c2']).toMatchObject({ status: 'cancelled', cancelReason: 'user' })

    // 后台命令输出增量被忽略
    const ignoredCmd = reduceSession(
      v,
      ev('command.output.delta', { commandId: 'cmd1', stream: 'stdout', text: 'hi' }, t),
    )
    expect(ignoredCmd).toBe(v)
    expect(v.tools['c2']).toMatchObject({ status: 'cancelled', cancelReason: 'user' })
    const after = [
      ev('tool.started', { toolCallId: 'c1' }, t),
      ev('tool.completed', { toolCallId: 'c2', output: [], durationMs: 1 }, t),
      ev('tool.requested', { toolCallId: 'c1', name: 'y', input: {} }, t),
    ]
    const next = reduceSessionEvents(v, after)
    expect(next.tools).toBe(v.tools)
    expect(reduceSession(next, out(ev, 'c1', 'late'))).toBe(next)
  })

  it('开始事件重复时不变；未知调用的增量、重复与空增量被忽略', () => {
    const { view: v0, ev } = midTurn()
    const v = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c1', name: 'x', input: {} }, t),
      ev('tool.started', { toolCallId: 'c1' }, t),
    ])
    const again = reduceSession(v, ev('tool.started', { toolCallId: 'c1' }, t))
    expect(again.tools).toBe(v.tools)
    expect(reduceSession(again, out(ev, 'nope', 'x'))).toBe(again)
    expect(reduceSession(again, out(ev, 'c1', ''))).toBe(again)
    const delta = out(ev, 'c1', 'x')
    const once = reduceSession(again, delta)
    expect(reduceSession(once, { ...delta, seq: delta.seq } as EventEnvelope)).toBe(once)
  })

  it('实时输出超过上限时从开头丢弃', () => {
    const { view: v0, ev } = midTurn()
    const half = MAX_LIVE_TOOL_OUTPUT_CHARS / 2
    const v = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c1', name: 'x', input: {} }, t),
      out(ev, 'c1', 'a'.repeat(half)),
      out(ev, 'c1', 'b'.repeat(half), 'stderr'),
      out(ev, 'c1', 'c'.repeat(half + 10)),
    ])
    const live = v.liveToolOutput['c1']!
    expect(live.omittedChars).toBe(half + 10)
    expect(live.chunks.map((c) => [c.stream, c.text.length])).toEqual([
      ['stderr', half - 10],
      ['stdout', half + 10],
    ])
  })

  it('轮次结束、运行释放与宿主崩溃时丢弃实时输出', () => {
    const { view: v0, ev } = midTurn()
    const v = reduceSessionEvents(v0, [
      ev('tool.requested', { toolCallId: 'c1', name: 'x', input: {} }, t),
      out(ev, 'c1', 'x'),
    ])
    const two = reduceSessionEvents(v, [
      ev('tool.requested', { toolCallId: 'c2', name: 'x', input: {} }, t),
      out(ev, 'c2', 'y'),
      ev('tool.cancelled', { toolCallId: 'c1', reason: 'user' }, t),
    ])
    expect(Object.keys(two.liveToolOutput)).toEqual(['c2'])
    const unrelated = reduceSession(v, ev('session.renamed', { title: 'x' }))
    expect(unrelated.liveToolOutput).toBe(v.liveToolOutput)
    const otherRun = reduceSession(v, ev('run.disposed', {}, { runId: 'r2' }))
    expect(otherRun.liveToolOutput).toBe(v.liveToolOutput)
    expect(reduceSession(v, ev('turn.aborted', { reason: 'user' }, t)).liveToolOutput).toEqual({})
    expect(reduceSession(v, ev('turn.completed', { durationMs: 5 }, t)).liveToolOutput).toEqual({})
    expect(reduceSession(v, ev('run.disposed', {})).liveToolOutput).toEqual({})
    expect(
      reduceSession(v, ev('session.crashed', { error: { code: 'host.crashed' } })).liveToolOutput,
    ).toEqual({})
  })
})

describe('reduceSession：计划（M3-05）', () => {
  const doc = {
    goal: '读代码',
    files: ['src/a.ts'],
    steps: [
      { id: 'read', title: '读 src/a.ts' },
      { id: 'test', title: '跑测试' },
    ],
    risks: '',
    verification: '单测通过',
    markdown: '1. 读代码',
  }

  it('提出、改标题批准、更新进度，并忽略越界的更新', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }, { turnId: 't1' }),
      ev('plan.proposed', { planId: 'pl1', content: doc }, { turnId: 't1' }),
      ev('plan.step.updated', { planId: 'pl1', stepIndex: 0, status: 'done' }),
      ev('plan.approved', {
        planId: 'pl1',
        content: {
          ...doc,
          steps: [
            { id: 'read', title: '先读测试' },
            { id: 'test', title: '跑测试' },
          ],
        },
      }),
      ev('plan.step.updated', { planId: 'pl1', stepIndex: 0, status: 'done', note: '改了测试' }),
      ev('plan.step.updated', { planId: 'pl1', stepIndex: 9, status: 'done' }),
    ])
    expect(view.plans).toHaveLength(1)
    expect(view.plans[0]).toMatchObject({
      status: 'approved',
      turnId: 't1',
      steps: [
        { id: 'read', title: '先读测试', status: 'done', note: '改了测试' },
        { id: 'test', title: '跑测试', status: 'pending' },
      ],
    })
    expect(activeExecutionPlan(view)?.planId).toBe('pl1')
  })

  it('执行中修订步骤：保留同 id 的进度，新增步骤从 pending 开始，删除的步骤消失', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.step.updated', { planId: 'pl1', stepId: 'read', stepIndex: 0, status: 'done' }),
      ev('plan.steps.revised', {
        planId: 'pl1',
        steps: [
          { id: 'read', title: '读 src/a.ts' },
          { id: 'write', title: '写实现' },
        ],
      }),
      // 修订后按 id 定位，即使 index 与原来不同也能更新到正确步骤。
      ev('plan.step.updated', {
        planId: 'pl1',
        stepId: 'write',
        stepIndex: 1,
        status: 'in_progress',
      }),
    ])
    expect(view.plans[0]?.steps).toEqual([
      { id: 'read', title: '读 src/a.ts', status: 'done' },
      { id: 'write', title: '写实现', status: 'in_progress' },
    ])
    expect(activeExecutionPlan(view)?.steps).toHaveLength(2)
  })

  it('待批准的计划不会被修订或更新步骤改动', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.steps.revised', { planId: 'pl1', steps: [{ id: 'x', title: '新步骤' }] }),
      ev('plan.step.updated', { planId: 'pl1', stepId: 'nope', stepIndex: 0, status: 'done' }),
    ])
    expect(view.plans[0]?.status).toBe('proposed')
    expect(view.plans[0]?.steps.map((step) => step.title)).toEqual(
      doc.steps.map((step) => step.title),
    )
    expect(view.plans[0]?.steps.every((step) => step.status === 'pending')).toBe(true)
  })

  it('不带说明的更新保留步骤已有说明', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.step.updated', {
        planId: 'pl1',
        stepIndex: 0,
        status: 'in_progress',
        note: '先看测试',
      }),
      ev('plan.step.updated', { planId: 'pl1', stepIndex: 0, status: 'done' }),
      ev('plan.step.updated', { planId: 'pl1', stepIndex: 1, status: 'done' }),
    ])
    expect(view.plans[0]?.steps[0]).toMatchObject({ status: 'done', note: '先看测试' })
    expect(view.plans[0]?.steps[1]).not.toHaveProperty('note')
  })

  it('忽略重复与未知计划的计划事件', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'nope' }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.approved', { planId: 'pl1' }),
    ])
    expect(view.plans).toHaveLength(1)
    expect(view.plans[0]?.status).toBe('approved')
    expect(proposedPlan(view)).toBeUndefined()
    expect(proposedPlan(createSessionView(SID))).toBeUndefined()
  })

  it('proposedPlan 返回最近一份仍待审的计划', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.proposed', { planId: 'pl2', content: doc }),
    ])
    expect(proposedPlan(view)?.planId).toBe('pl2')
  })

  it('plansForMessageStream 只保留最新待审计划，隐藏已被取代的旧稿', () => {
    const proposed1 = {
      planId: 'pl1',
      content: doc,
      steps: [],
      status: 'proposed' as const,
      seq: 1,
      runId: 'r1',
    }
    const rejected = {
      ...proposed1,
      planId: 'pl1',
      status: 'rejected' as const,
      feedback: '跨平台也要考虑进去哦。',
    }
    const proposed2 = { ...proposed1, planId: 'pl2', seq: 2 }
    const approved = {
      ...proposed1,
      planId: 'pl0',
      status: 'approved' as const,
    }
    expect(plansForMessageStream([proposed1, proposed2])).toEqual([proposed2])
    expect(plansForMessageStream([rejected, proposed2])).toEqual([proposed2])
    expect(plansForMessageStream([approved, rejected, proposed2])).toEqual([approved, proposed2])
  })

  it('resolvePlanPanelPlan 在重规划后跟到新的待审计划', () => {
    const rejected = {
      planId: 'pl1',
      content: doc,
      steps: [],
      status: 'rejected' as const,
      seq: 2,
      runId: 'r1',
      feedback: '跨平台也要考虑进去哦。',
    }
    const proposed2 = {
      planId: 'pl2',
      content: doc,
      steps: [],
      status: 'proposed' as const,
      seq: 3,
      runId: 'r1',
    }
    expect(resolvePlanPanelPlan([rejected, proposed2], 'pl1')?.planId).toBe('pl2')
    expect(resolvePlanPanelPlan([rejected, proposed2], 'pl2')?.planId).toBe('pl2')
  })

  it('修订保留同 id 步骤的说明', () => {
    const ev = stream()
    const first = doc.steps[0]!
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.step.updated', { planId: 'pl1', stepIndex: 0, status: 'done', note: '注意' }),
      ev('plan.steps.revised', { planId: 'pl1', steps: [{ id: first.id, title: '改标题' }] }),
    ])
    expect(view.plans[0]?.steps[0]).toMatchObject({ title: '改标题', status: 'done', note: '注意' })
  })

  it('拒绝待审计划，已批准的计划还留着', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.proposed', { planId: 'pl2', content: doc }),
      ev('plan.rejected', { planId: 'pl2', feedback: '太复杂' }),
      ev('plan.proposed', { planId: 'pl3', content: doc }),
      ev('plan.rejected', { planId: 'pl3' }),
      ev('plan.rejected', { planId: 'pl1' }),
    ])
    expect(view.plans.map((plan) => plan.status)).toEqual(['approved', 'rejected', 'rejected'])
    expect(view.plans[1]?.feedback).toBe('太复杂')
    expect(view.plans[2]).not.toHaveProperty('feedback')
    expect(activeExecutionPlan(view)?.planId).toBe('pl1')
  })

  it('清空要点事件在本来就没有要点时只推进 seq', () => {
    const ev = stream()
    const view = reduceAll([
      ev('run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
    ])
    const next = reduceSession(
      view,
      ev('session.brief.updated', { content: '  ', editedBy: 'user' }),
    )
    expect(next.brief).toBeUndefined()
    expect(next.lastSeq).toBe(view.lastSeq + 1)
  })
})

describe('reduceSession：待办列表（ADR-0038）', () => {
  const doc = {
    goal: '做点事',
    files: [],
    steps: [
      { id: 'a', title: '第一步' },
      { id: 'b', title: '第二步' },
    ],
    risks: '',
    verification: '',
    markdown: '',
  }

  it('归约创建、更新、整体修订与关闭', () => {
    const ev = stream()
    const view = reduceAll([
      ev('tasklist.created', {
        listId: 'tl1',
        title: '修测试',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '甲' },
          { itemId: 'b', title: '乙' },
        ],
      }),
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'in_progress' }),
      ev('tasklist.items.revised', {
        listId: 'tl1',
        items: [
          { itemId: 'a', title: '甲（改名）' },
          { itemId: 'c', title: '丙' },
        ],
      }),
    ])
    const list = view.taskLists[0]!
    expect(list).toMatchObject({ listId: 'tl1', source: 'ad_hoc', closed: false })
    expect(list.items).toEqual([
      { itemId: 'a', title: '甲（改名）', status: 'in_progress' },
      { itemId: 'c', title: '丙', status: 'pending' },
    ])
    expect(taskListInProgress(list)).toBe(true)

    const closed = reduceSession(view, ev('tasklist.closed', { listId: 'tl1' }))
    expect(closed.taskLists[0]?.closed).toBe(true)
    expect(activeTaskLists(closed)).toEqual([])
    // 重复关闭忽略，不产生新的列表对象。
    expect(reduceSession(closed, ev('tasklist.closed', { listId: 'tl1' })).taskLists[0]).toBe(
      closed.taskLists[0],
    )
    // 关闭后更新被忽略，只推进 seq。
    const ignored = reduceSession(
      closed,
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'done' }),
    )
    expect(ignored.taskLists[0]).toBe(closed.taskLists[0])
  })

  it('重复创建与未知列表只推进 seq', () => {
    const ev = stream()
    const view = reduceAll([
      ev(
        'tasklist.created',
        {
          listId: 'tl1',
          title: '甲',
          source: 'ad_hoc',
          items: [{ itemId: 'a', title: '一' }],
        },
        { turnId: 't1' },
      ),
      ev('tasklist.created', {
        listId: 'tl1',
        title: '乙',
        source: 'ad_hoc',
        items: [{ itemId: 'b', title: '二' }],
      }),
      ev('tasklist.item.updated', { listId: 'nope', itemId: 'a', status: 'done' }),
    ])
    expect(view.taskLists).toHaveLength(1)
    expect(view.taskLists[0]?.title).toBe('甲')
    expect(view.taskLists[0]?.turnId).toBe('t1')
    expect(view.lastSeq).toBe(3)
  })

  it('旧会话没有列表事件时按计划快照合成进度', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.step.updated', { planId: 'pl1', stepId: 'a', stepIndex: 0, status: 'done' }),
    ])
    const plan = activeExecutionPlan(view)!
    expect(planProgressSteps(view, plan).map((step) => step.status)).toEqual(['done', 'pending'])
    expect(taskListForPlan(view, 'pl1')).toBeUndefined()
    const list = progressTaskList(view)!
    expect(list).toMatchObject({ listId: 'plan-pl1', source: 'plan', planId: 'pl1' })
    expect(list.items[0]).toMatchObject({ itemId: 'a', status: 'done' })
  })

  it('浮动进度卡优先计划列表，其次最近的临时列表', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('tasklist.created', {
        listId: 'plan-pl1',
        title: '做点事',
        source: 'plan',
        planId: 'pl1',
        items: [
          { itemId: 'a', title: '第一步' },
          { itemId: 'b', title: '第二步' },
        ],
      }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('tasklist.created', {
        listId: 'tl2',
        title: '临时清单',
        source: 'ad_hoc',
        items: [{ itemId: 'x', title: '临时项' }],
      }),
    ])
    expect(progressTaskList(view)?.listId).toBe('plan-pl1')
    expect(taskListForPlan(view, 'pl1')?.listId).toBe('plan-pl1')
    expect(planProgressSteps(view, activeExecutionPlan(view)!).map((step) => step.status)).toEqual([
      'pending',
      'pending',
    ])

    const finished = reduceSessionEvents(view, [
      ev('tasklist.item.updated', { listId: 'plan-pl1', itemId: 'a', status: 'done' }),
      ev('tasklist.item.updated', { listId: 'plan-pl1', itemId: 'b', status: 'skipped' }),
    ])
    // 计划做完了：不再显示；临时列表仍有未完成项时回退到它。
    expect(progressTaskList(finished)?.listId).toBe('tl2')
  })

  it('每一项的开始与完成都单独反映在进度卡上，顺序不变', () => {
    const ev = stream()
    let view = reduceAll([
      ev('tasklist.created', {
        listId: 'tl1',
        title: '做点事',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '一' },
          { itemId: 'b', title: '二' },
          { itemId: 'c', title: '三' },
        ],
      }),
    ])
    const stages = [
      ['a', 'in_progress'],
      ['a', 'done'],
      ['b', 'in_progress'],
      ['b', 'done'],
      ['c', 'in_progress'],
    ] as const
    const seen: string[][] = []
    for (const [itemId, status] of stages) {
      view = reduceSession(view, ev('tasklist.item.updated', { listId: 'tl1', itemId, status }))
      seen.push(progressTaskList(view)!.items.map((item) => `${item.itemId}:${item.status}`))
    }
    expect(seen).toEqual([
      ['a:in_progress', 'b:pending', 'c:pending'],
      ['a:done', 'b:pending', 'c:pending'],
      ['a:done', 'b:in_progress', 'c:pending'],
      ['a:done', 'b:done', 'c:pending'],
      ['a:done', 'b:done', 'c:in_progress'],
    ])
    view = reduceSession(
      view,
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'c', status: 'done' }),
    )
    expect(progressTaskList(view)).toBeUndefined()
  })

  it('忽略重复条目、未知列表与已关闭列表的修订', () => {
    const ev = stream()
    const view = reduceAll([
      ev('tasklist.created', {
        listId: 'tl1',
        title: '甲',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '一' },
          { itemId: 'b', title: '二' },
        ],
      }),
      // 同一列表里条目 id 重复：整条事件忽略。
      ev('tasklist.created', {
        listId: 'tl2',
        title: '乙',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '一' },
          { itemId: 'a', title: '二' },
        ],
      }),
      // 修订同样拒绝重复 id，未知列表只推进 seq。
      ev('tasklist.items.revised', {
        listId: 'tl1',
        items: [
          { itemId: 'b', title: '一' },
          { itemId: 'b', title: '二' },
        ],
      }),
      ev('tasklist.items.revised', { listId: 'none', items: [{ itemId: 'b', title: '二' }] }),
      // 未知条目忽略，状态与说明按事件更新。
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'none', status: 'done' }),
      ev('tasklist.item.updated', {
        listId: 'tl1',
        itemId: 'a',
        status: 'in_progress',
        note: ' 偏离 ',
      }),
      // 不带说明的更新保留已有说明与新状态。
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'done' }),
      // 本来就没有说明的条目，不带说明更新后仍然没有说明。
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'b', status: 'skipped' }),
    ])
    expect(view.taskLists.map((list) => list.listId)).toEqual(['tl1'])
    expect(view.taskLists[0]?.items).toEqual([
      { itemId: 'a', title: '一', status: 'done', note: '偏离' },
      { itemId: 'b', title: '二', status: 'skipped' },
    ])
  })

  it('修订时保留已有说明，关闭后的修订被忽略', () => {
    const ev = stream()
    const view = reduceAll([
      ev('tasklist.created', {
        listId: 'tl1',
        title: '甲',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '一' },
          { itemId: 'b', title: '二' },
        ],
      }),
      ev('tasklist.item.updated', {
        listId: 'tl1',
        itemId: 'a',
        status: 'done',
        note: '先做了',
      }),
      ev('tasklist.items.revised', {
        listId: 'tl1',
        items: [
          { itemId: 'a', title: '一（改名）' },
          { itemId: 'c', title: '三' },
        ],
      }),
    ])
    expect(view.taskLists[0]?.items).toEqual([
      { itemId: 'a', title: '一（改名）', status: 'done', note: '先做了' },
      { itemId: 'c', title: '三', status: 'pending' },
    ])
    const closed = reduceSession(view, ev('tasklist.closed', { listId: 'tl1' }))
    const revised = reduceSession(
      closed,
      ev('tasklist.items.revised', { listId: 'tl1', items: [{ itemId: 'd', title: '四' }] }),
    )
    expect(revised.taskLists[0]).toBe(closed.taskLists[0])
    const updated = reduceSession(
      closed,
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'in_progress' }),
    )
    expect(updated.taskLists[0]).toBe(closed.taskLists[0])
  })

  it('合成的计划列表保留步骤说明与轮次', () => {
    const ev = stream()
    const view = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }, { turnId: 't1' }),
      ev('plan.approved', { planId: 'pl1' }, { turnId: 't1' }),
      ev(
        'plan.step.updated',
        { planId: 'pl1', stepId: 'a', stepIndex: 0, status: 'in_progress', note: '换了个入口' },
        { turnId: 't1' },
      ),
    ])
    const plan = activeExecutionPlan(view)!
    expect(planProgressSteps(view, plan)[0]).toMatchObject({
      itemId: 'a',
      status: 'in_progress',
      note: '换了个入口',
    })
    const list = progressTaskList(view)!
    expect(list).toMatchObject({ listId: 'plan-pl1', turnId: 't1' })
    expect(list.items[0]).toMatchObject({ itemId: 'a', status: 'in_progress', note: '换了个入口' })
  })

  it('临时列表全部完成时进度卡消失', () => {
    const ev = stream()
    const done = reduceAll([
      ev('tasklist.created', {
        listId: 'tl1',
        title: '甲',
        source: 'ad_hoc',
        items: [{ itemId: 'a', title: '一' }],
      }),
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'done' }),
    ])
    expect(progressTaskList(done)).toBeUndefined()
    expect(activeTaskLists(done)).toHaveLength(1)
  })

  it('liveProgressTaskList hides unfinished lists while the session is idle', () => {
    const ev = stream()
    const view = reduceAll([
      ev('tasklist.created', {
        listId: 'tl1',
        title: '甲',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '一' },
          { itemId: 'b', title: '二' },
        ],
      }),
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'done' }),
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'b', status: 'in_progress' }),
    ])
    expect(progressTaskList(view)?.listId).toBe('tl1')
    expect(liveProgressTaskList(view)).toBeUndefined()
  })

  it('liveProgressTaskList follows an active root run and awaitingTurn', () => {
    const ev = stream()
    const view = reduceAll([
      ev('run.created', {
        agent: { id: 'a', version: 1 },
        model: { providerId: 'p', modelId: 'm' },
        mode: 'interactive',
        limits: {},
      }),
      ev('turn.started', {}),
      ev('run.state.changed', { from: 'idle', to: 'thinking' }),
      ev('tasklist.created', {
        listId: 'tl1',
        title: '甲',
        source: 'ad_hoc',
        items: [{ itemId: 'a', title: '一' }],
      }),
    ])
    expect(liveProgressTaskList(view)).toMatchObject({ listId: 'tl1' })
    expect(
      liveProgressTaskList(view, {
        awaitingTurn: true,
      }),
    ).toMatchObject({ listId: 'tl1' })
    const idle = reduceSession(view, ev('run.state.changed', { from: 'thinking', to: 'completed' }))
    expect(liveProgressTaskList(idle)).toBeUndefined()
    expect(
      liveProgressTaskList(idle, {
        awaitingTurn: true,
      }),
    ).toMatchObject({ listId: 'tl1' })
  })

  it('chatSessionStatus mirrors chat panel running gates', () => {
    expect(
      chatSessionStatus({
        awaitingTurn: true,
        viewStatus: 'idle',
        pendingQuestions: 1,
      }),
    ).toBe('waiting_input')
    expect(
      chatSessionStatus({
        awaitingTurn: true,
        viewStatus: 'waiting_approval',
      }),
    ).toBe('waiting_approval')
    expect(chatSessionStatus({ awaitingTurn: true, viewStatus: 'idle' })).toBe('running')
    expect(chatSessionStatus({ viewStatus: 'interrupted' })).toBe('interrupted')
  })

  it('切到新的 in_progress 项时把同一列表或旧计划里遗留的 in_progress 收回 pending', () => {
    const ev = stream()
    const listView = reduceAll([
      ev('tasklist.created', {
        listId: 'tl1',
        title: '三步',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '一' },
          { itemId: 'b', title: '二' },
          { itemId: 'c', title: '三' },
        ],
      }),
      ev('tasklist.item.updated', {
        listId: 'tl1',
        itemId: 'a',
        status: 'in_progress',
        note: '先看',
      }),
      ev('tasklist.item.updated', { listId: 'tl1', itemId: 'c', status: 'in_progress' }),
    ])
    expect(listView.taskLists[0]?.items).toEqual([
      { itemId: 'a', title: '一', status: 'pending', note: '先看' },
      { itemId: 'b', title: '二', status: 'pending' },
      { itemId: 'c', title: '三', status: 'in_progress' },
    ])

    const planView = reduceAll([
      ev('plan.proposed', { planId: 'pl1', content: doc }),
      ev('plan.approved', { planId: 'pl1' }),
      ev('plan.step.updated', { planId: 'pl1', stepId: 'a', stepIndex: 0, status: 'in_progress' }),
      ev('plan.step.updated', { planId: 'pl1', stepId: 'b', stepIndex: 1, status: 'in_progress' }),
    ])
    expect(planView.plans[0]?.steps.map((s) => s.status)).toEqual(['pending', 'in_progress'])
  })
})

describe('reduceSession：审查循环（M7-07）', () => {
  const round = (ev: ReturnType<typeof stream>, reviewId: string, round: number) =>
    ev(
      'team.review.round',
      {
        reviewId,
        round,
        makerRunId: `maker-${round}`,
        checkerRunId: `checker-${round}`,
        verdict: round === 2 ? ('pass' as const) : ('revise' as const),
        ...(round === 2 ? {} : { feedback: `意见 ${round}` }),
      },
      { turnId: 't1' },
    )

  it('按轮次累积，重复轮次只记一次，完成事件补上结局', () => {
    const ev = stream()
    const view = reduceAll([
      round(ev, 'rv1', 1),
      round(ev, 'rv1', 1),
      round(ev, 'rv1', 2),
      ev('team.review.completed', {
        reviewId: 'rv1',
        status: 'passed',
        rounds: 2,
        summary: '可以了',
      }),
    ])
    expect(view.reviewLoops).toEqual([
      {
        reviewId: 'rv1',
        runId: RUN,
        turnId: 't1',
        seq: 1,
        rounds: [
          {
            round: 1,
            makerRunId: 'maker-1',
            checkerRunId: 'checker-1',
            verdict: 'revise',
            feedback: '意见 1',
          },
          { round: 2, makerRunId: 'maker-2', checkerRunId: 'checker-2', verdict: 'pass' },
        ],
        status: 'passed',
        summary: '可以了',
      },
    ])
  })

  it('同一轮里的两段循环互不影响', () => {
    const ev = stream()
    const view = reduceAll([
      round(ev, 'rv1', 1),
      round(ev, 'rv3', 1),
      round(ev, 'rv1', 2),
      ev('team.review.completed', {
        reviewId: 'rv3',
        status: 'exhausted',
        rounds: 1,
        summary: '放弃',
      }),
      ev('team.review.completed', { reviewId: 'rv4', status: 'passed', rounds: 0 }),
    ])
    expect(view.reviewLoops.map((loop) => [loop.reviewId, loop.rounds.length])).toEqual([
      ['rv1', 2],
      ['rv3', 1],
      ['rv4', 0],
    ])
    expect(view.reviewLoops[1]?.status).toBe('exhausted')
    expect(view.reviewLoops[2]?.summary).toBeUndefined()
  })

  it('第一轮就失败时完成事件仍留下这段循环', () => {
    const ev = stream()
    const view = reduceAll([
      ev(
        'team.review.completed',
        { reviewId: 'rv2', status: 'failed', rounds: 0, summary: 'maker 失败' },
        { turnId: 't1' },
      ),
    ])
    expect(view.reviewLoops).toEqual([
      {
        reviewId: 'rv2',
        runId: RUN,
        turnId: 't1',
        seq: 1,
        rounds: [],
        status: 'failed',
        summary: 'maker 失败',
      },
    ])
  })
})

describe('reduceSession：流水线（M7-08）', () => {
  const stage = (
    ev: ReturnType<typeof stream>,
    pipelineId: string,
    name: string,
    status = 'completed',
  ) =>
    ev(
      'team.pipeline.stage',
      {
        pipelineId,
        stage: name,
        agentRunId: `run-${name}`,
        status: status as 'completed',
        summary: `${name} 完成`,
      },
      { turnId: 't1' },
    )

  it('按完成顺序累积阶段，重复阶段只记一次，完成事件补上结局与跳过项', () => {
    const ev = stream()
    const view = reduceAll([
      stage(ev, 'pl1', 'build'),
      stage(ev, 'pl1', 'build'),
      stage(ev, 'pl1', 'test'),
      ev(
        'team.pipeline.completed',
        { pipelineId: 'pl1', status: 'failed', stages: 2, skipped: ['docs'], summary: 'test 失败' },
        { turnId: 't1' },
      ),
    ])
    expect(view.pipelineRuns).toEqual([
      {
        pipelineId: 'pl1',
        runId: RUN,
        turnId: 't1',
        seq: 1,
        stages: [
          { stage: 'build', agentRunId: 'run-build', status: 'completed', summary: 'build 完成' },
          { stage: 'test', agentRunId: 'run-test', status: 'completed', summary: 'test 完成' },
        ],
        status: 'failed',
        skipped: ['docs'],
        summary: 'test 失败',
      },
    ])
  })

  it('并行的两条流水线互不影响，没有摘要时不写 summary', () => {
    const ev = stream()
    const bare = (pipelineId: string, name: string) =>
      ev(
        'team.pipeline.stage',
        { pipelineId, stage: name, agentRunId: `run-${name}`, status: 'completed' },
        { turnId: 't1' },
      )
    const view = reduceAll([
      bare('pl3', 'a'),
      bare('pl4', 'b'),
      bare('pl4', 'c'),
      ev(
        'team.pipeline.completed',
        { pipelineId: 'pl3', status: 'completed', stages: 1, skipped: [] },
        { turnId: 't1' },
      ),
    ])
    expect(view.pipelineRuns.map((run) => [run.pipelineId, run.stages, run.summary])).toEqual([
      ['pl3', [{ stage: 'a', agentRunId: 'run-a', status: 'completed' }], undefined],
      [
        'pl4',
        [
          { stage: 'b', agentRunId: 'run-b', status: 'completed' },
          { stage: 'c', agentRunId: 'run-c', status: 'completed' },
        ],
        undefined,
      ],
    ])
  })

  it('一个阶段都没跑时完成事件仍留下这条流水线', () => {
    const ev = stream()
    const view = reduceAll([
      ev(
        'team.pipeline.completed',
        { pipelineId: 'pl2', status: 'failed', stages: 0, skipped: ['a'], summary: '阶段非法' },
        { turnId: 't1' },
      ),
    ])
    expect(view.pipelineRuns).toEqual([
      {
        pipelineId: 'pl2',
        runId: RUN,
        turnId: 't1',
        seq: 1,
        stages: [],
        status: 'failed',
        skipped: ['a'],
        summary: '阶段非法',
      },
    ])
  })
})

describe('reduceSession：记忆提议（M7-03）', () => {
  const proposed = (ev: ReturnType<typeof stream>, memoryId: string, scope = 'project') =>
    ev(
      'memory.proposed',
      { memoryId, scope: scope as 'project', content: '提交信息用中文', sourceAgentId: 'a' },
      { turnId: 't1' },
    )

  it('按顺序记录提议与来源，重复 id 只记一次', () => {
    const ev = stream()
    const view = reduceAll([
      proposed(ev, 'm1'),
      proposed(ev, 'm2', 'session' as never),
      proposed(ev, 'm1'),
    ])
    expect(view.memoryProposals).toEqual([
      {
        memoryId: 'm1',
        scope: 'project',
        content: '提交信息用中文',
        sourceAgentId: 'a',
        runId: RUN,
        createdAt: 10,
      },
      {
        memoryId: 'm2',
        scope: 'session',
        content: '提交信息用中文',
        sourceAgentId: 'a',
        runId: RUN,
        createdAt: 20,
      },
    ])
  })

  it('确认、忽略与删除都会移除对应的提议，其余保留', () => {
    const ev = stream()
    const base = [proposed(ev, 'm1'), proposed(ev, 'm2'), proposed(ev, 'm3'), proposed(ev, 'm4')]
    const accepted = reduceAll([
      ...base,
      ev('memory.accepted', {
        memoryId: 'm1',
        scope: 'project',
        content: '提交信息用中文',
        origin: 'propose',
      }),
    ])
    expect(accepted.memoryProposals.map((item) => item.memoryId)).toEqual(['m2', 'm3', 'm4'])
    const rejected = reduceAll([...base, ev('memory.rejected', { memoryId: 'm2' })])
    expect(rejected.memoryProposals.map((item) => item.memoryId)).toEqual(['m1', 'm3', 'm4'])
    const deleted = reduceAll([...base, ev('memory.deleted', { memoryId: 'm3' })])
    expect(deleted.memoryProposals.map((item) => item.memoryId)).toEqual(['m1', 'm2', 'm4'])
  })

  it('没有对应提议的确认或删除不改动视图', () => {
    const ev = stream()
    const view = reduceAll([
      proposed(ev, 'm1'),
      ev('memory.deleted', { memoryId: 'other' }),
      ev('memory.accepted', {
        memoryId: 'other',
        scope: 'project',
        content: 'x',
        origin: 'auto',
      }),
    ])
    expect(view.memoryProposals).toHaveLength(1)
  })
})

describe('conversation.rewound', () => {
  /** 两轮完整对话，返回事件与第二轮用户消息的 seq（回退点）。 */
  function twoTurns() {
    const ev = stream()
    const t1 = { turnId: 't1' }
    const t2 = { turnId: 't2' }
    const events: EventEnvelope[] = [
      ev('run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev('message.user', { messageId: 'u1', content: text('第一轮') }, t1),
      ev('turn.started', {}, t1),
      ev('checkpoint.created', { checkpointId: 'c1', reason: 'turn_start' }, t1),
      ev('message.assistant.completed', { messageId: 'a1', content: text('回复一'), model }, t1),
      ev('usage.reported', { model, usage: { inputTokens: 10, outputTokens: 5 } }, t1),
      ev('turn.completed', { durationMs: 10 }, t1),
      ev('message.user', { messageId: 'u2', content: text('第二轮') }, t2),
      ev('turn.started', {}, t2),
      ev('checkpoint.created', { checkpointId: 'c2', reason: 'turn_start' }, t2),
      ev('message.assistant.completed', { messageId: 'a2', content: text('回复二'), model }, t2),
      ev('tool.requested', { toolCallId: 'tool2', name: 'read_file', input: {} }, t2),
      ev('usage.reported', { model, usage: { inputTokens: 7, outputTokens: 3 } }, t2),
      ev('turn.completed', { durationMs: 20 }, t2),
    ]
    return { ev, events, fromSeq: 8 }
  }

  it('丢弃回退点及之后的轮次、检查点、工具与用量', () => {
    const { ev, events, fromSeq } = twoTurns()
    const before = reduceAll(events)
    expect(before.messages.map((message) => message.messageId)).toEqual(['u1', 'a1', 'u2', 'a2'])
    expect(before.usage).toEqual({ inputTokens: 17, outputTokens: 8 })

    const rewound = reduceSession(before, ev('conversation.rewound', { fromSeq, reason: 'edit' }))
    expect(rewound.messages.map((message) => message.messageId)).toEqual(['u1', 'a1'])
    expect(rewound.checkpoints.map((checkpoint) => checkpoint.checkpointId)).toEqual(['c1'])
    expect(rewound.tools).toEqual({})
    expect(rewound.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
    expect(Object.keys(rewound.usageByTurn)).toEqual(['t1'])
    expect(sessionStatus(rewound)).toBe('idle')
    expect(rootRun(rewound)?.turn).toBeUndefined()
  })

  it('keeps title until a later session.renamed updates the projection after rewind', () => {
    const ev = stream()
    const t1 = { turnId: 't1' }
    const t2 = { turnId: 't2' }
    const events: EventEnvelope[] = [
      ev('session.created', {
        projectId: 'p1',
        projectPath: '/code/demo',
        workspacePath: '/code/demo',
        title: '',
      }),
      ev('run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev('message.user', { messageId: 'u1', content: text('第一轮') }, t1),
      ev('turn.started', {}, t1),
      ev('message.assistant.completed', { messageId: 'a1', content: text('回复一'), model }, t1),
      ev('turn.completed', { durationMs: 10 }, t1),
      ev('message.user', { messageId: 'u2', content: text('第二轮') }, t2),
      ev('turn.started', {}, t2),
      ev('message.assistant.completed', { messageId: 'a2', content: text('回复二'), model }, t2),
      ev('turn.completed', { durationMs: 20 }, t2),
    ]
    const autoTitled = reduceSession(
      reduceAll(events),
      ev('session.renamed', { title: '旧标题', source: 'auto' }),
    )
    const fromSeq = autoTitled.messages.find((message) => message.messageId === 'u2')!.seq
    const rewound = reduceSession(
      autoTitled,
      ev('conversation.rewound', { fromSeq, reason: 'edit' }),
    )
    expect(rewound.info?.title).toBe('旧标题')
    const retitled = reduceSession(
      rewound,
      ev('session.renamed', { title: '临时标题', source: 'auto' }),
    )
    expect(retitled.info?.title).toBe('临时标题')
  })

  it('回退时丢掉回退点及之后的团队变化记录', () => {
    const ev = stream()
    const view = reduceAll([
      ev('session.created', {
        projectId: 'p1',
        projectPath: '/code/demo',
        workspacePath: '/code/demo',
        title: '新会话',
      }),
      ev('session.team.changed', {
        team: {
          teamId: 'user.team-1',
          name: { 'zh-CN': '日常协作' },
          version: 1,
          pattern: 'delegate',
        },
      }),
      ev('message.user', { messageId: 'u1', content: text('继续') }, { turnId: 't1' }),
    ])
    expect(view.teamChanges).toHaveLength(1)
    // 回退到切换团队之前：分隔提示一并消失。
    expect(
      reduceSession(view, ev('conversation.rewound', { fromSeq: 2, reason: 'edit' })).teamChanges,
    ).toBeUndefined()
    // 回退点仍在切换之后：保留分隔提示。
    expect(
      reduceSession(view, ev('conversation.rewound', { fromSeq: 3, reason: 'edit' })).teamChanges,
    ).toHaveLength(1)
  })

  it('回退之后的输入进入视图，旧轮次不会回来', () => {
    const { ev, events, fromSeq } = twoTurns()
    const rewound = reduceSession(
      reduceAll(events),
      ev('conversation.rewound', { fromSeq, reason: 'regenerate' }),
    )
    const next = reduceAll([
      ...events,
      ev('conversation.rewound', { fromSeq, reason: 'regenerate' }),
      ev('message.user', { messageId: 'u3', content: text('重新问') }, { turnId: 't3' }),
      ev('turn.started', {}, { turnId: 't3' }),
      ev(
        'message.assistant.completed',
        { messageId: 'a3', content: text('新回复'), model },
        { turnId: 't3' },
      ),
      ev('turn.completed', { durationMs: 5 }, { turnId: 't3' }),
    ])
    expect(next.messages.map((message) => message.messageId)).toEqual(['u1', 'a1', 'u3', 'a3'])
    expect(rewound.lastSeq).toBeLessThan(next.lastSeq)
  })

  it('保留回退点之前创建的运行，丢弃之后创建的运行', () => {
    const ev = stream()
    const view = reduceAll([
      ev('run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev('message.user', { messageId: 'u1', content: text('旧') }, { turnId: 't1' }),
      ev('turn.started', {}, { turnId: 't1' }),
      ev(
        'run.created',
        {
          agent: { id: 'user.reviewer', version: 1 },
          model,
          mode: 'interactive',
          limits,
        },
        { runId: 'r2', parentRunId: RUN },
      ),
      ev('message.user', { messageId: 'u2', content: text('子') }, { turnId: 't2', runId: 'r2' }),
      ev(
        'message.assistant.completed',
        { messageId: 'a2', content: text('子回复'), model },
        { turnId: 't2', runId: 'r2' },
      ),
    ])
    // 第二个运行（r2）在 seq 4 创建，回退点选在它之前。
    const rewound = reduceSession(view, ev('conversation.rewound', { fromSeq: 4, reason: 'edit' }))
    expect(rewound.runOrder).toEqual([RUN])
    expect(rewound.runs.r2).toBeUndefined()
    expect(rewound.messages.map((message) => message.messageId)).toEqual(['u1'])
  })
})

describe('reduceSession：目标（ADR-0047）', () => {
  const goalLimits = { maxTurns: 20, maxDurationMs: 7_200_000 }

  /** 目标 + 一轮完成：目标活动，轮次 t1 已结束，等待判定。 */
  function begin() {
    const ev = stream()
    const events: EventEnvelope[] = [
      ev('run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev('goal.created', { goalId: 'g1', condition: '测试通过', limits: goalLimits }),
      ev('message.user', { messageId: 'u1', content: text('做到测试通过') }, { turnId: 't1' }),
      ev('turn.started', {}, { turnId: 't1' }),
      ev('run.state.changed', { from: 'idle', to: 'thinking' }, { turnId: 't1' }),
      ev(
        'message.assistant.completed',
        { messageId: 'a1', content: text('好'), model },
        { turnId: 't1' },
      ),
      ev('run.state.changed', { from: 'thinking', to: 'completed' }, { turnId: 't1' }),
      ev('turn.completed', { durationMs: 70 }, { turnId: 't1' }),
    ]
    return { ev, events, view: reduceAll(events) }
  }

  it('统计目标轮次的累计用量，包含辅助判定，不包含目标外的轮次', () => {
    const { ev, events } = begin()
    const view = reduceAll([
      ...events,
      ev(
        'usage.reported',
        { model, usage: { inputTokens: 10, outputTokens: 4 } },
        { turnId: 't1' },
      ),
      ev(
        'usage.reported',
        { model, usage: { inputTokens: 2, outputTokens: 1 }, auxiliary: true },
        { turnId: 't1' },
      ),
      ev(
        'usage.reported',
        { model, usage: { inputTokens: 100, outputTokens: 100 } },
        { turnId: 't2' },
      ),
    ])
    expect(goalUsage(view, openGoal(view)!)).toEqual({ inputTokens: 12, outputTokens: 5 })
  })

  it('把目标轮次发起的委派子运行用量计入目标，不含目标外的轮次', () => {
    const { ev, events } = begin()
    const agent = { id: 'builtin.coder', version: 1 }
    const view = reduceAll([
      ...events,
      ev(
        'usage.reported',
        { model, usage: { inputTokens: 10, outputTokens: 4 } },
        { turnId: 't1' },
      ),
      ev('run.delegated', { childRunId: 'c1', agent, task: '子任务' }, { turnId: 't1' }),
      ev(
        'run.child.completed',
        { childRunId: 'c1', status: 'completed', usage: { inputTokens: 40, outputTokens: 10 } },
        { turnId: 't1' },
      ),
      // 子运行自己再委派：沿 parentRunId 计入
      ev(
        'run.delegated',
        { childRunId: 'c2', agent, task: '孙任务' },
        { runId: 'c1', turnId: 'ct1' },
      ),
      ev(
        'run.child.completed',
        { childRunId: 'c2', status: 'completed', usage: { inputTokens: 5, outputTokens: 5 } },
        { runId: 'c1', turnId: 'ct1' },
      ),
      // 目标之外的轮次发起的委派不计入
      ev('run.delegated', { childRunId: 'c3', agent, task: '别的任务' }, { turnId: 't2' }),
      ev(
        'run.child.completed',
        {
          childRunId: 'c3',
          status: 'completed',
          usage: { inputTokens: 100, outputTokens: 100 },
        },
        { turnId: 't2' },
      ),
    ])
    expect(goalUsage(view, openGoal(view)!)).toEqual({ inputTokens: 55, outputTokens: 19 })
  })

  it('创建目标、锚定首条消息并统计根运行轮次', () => {
    const { view } = begin()
    expect(openGoal(view)).toMatchObject({
      goalId: 'g1',
      condition: '测试通过',
      limits: goalLimits,
      status: 'active',
      seq: 2,
      createdAt: 20,
      initialMessageSeq: 3,
      activeSince: 20,
      activeMs: 0,
      turnIds: ['t1'],
      pauseReason: undefined,
      endReason: undefined,
    })
    expect(view.latestGoalId).toBe('g1')
    expect(view.openGoalId).toBe('g1')
    expect(isAwaitingGoalEvaluation(view)).toBe(true)
  })

  it('运行仍在进行时不算判定中', () => {
    const ev = stream()
    const view = reduceAll([
      ev('run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev('goal.created', { goalId: 'g1', condition: '测试通过', limits: goalLimits }),
      ev('message.user', { messageId: 'u1', content: text('开始') }, { turnId: 't1' }),
      ev('turn.started', {}, { turnId: 't1' }),
      ev('run.state.changed', { from: 'idle', to: 'thinking' }, { turnId: 't1' }),
      ev('turn.completed', { durationMs: 10 }, { turnId: 't1' }),
    ])
    expect(view.goals.g1!.turnIds).toEqual(['t1'])
    expect(isAwaitingGoalEvaluation(view)).toBe(false)
  })

  it('目标自动续轮与子运行的轮次不锚定首条消息，稍后的用户消息才锚定', () => {
    const { ev, events } = begin()
    const view = reduceAll([
      ...events,
      ev(
        'message.user',
        { messageId: 'm-goal', content: text('继续'), origin: 'goal', goalId: 'g1' },
        { turnId: 't2' },
      ),
    ])
    expect(view.goals.g1!.initialMessageSeq).toBe(3)
    expect(view.messages.at(-1)).toMatchObject({ origin: 'goal', goalId: 'g1' })
  })

  it('自动续轮不算首条消息', () => {
    const ev = stream()
    const view = reduceAll([
      ev('run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev('goal.created', { goalId: 'g1', condition: '测试通过', limits: goalLimits }),
      ev('message.user', {
        messageId: 'm-goal',
        content: text('继续'),
        origin: 'goal',
        goalId: 'g1',
      }),
    ])
    expect(view.goals.g1!.initialMessageSeq).toBeUndefined()
  })

  it('计划批准后的执行轮消息带上 origin=plan 且不锚定目标首条消息', () => {
    const { ev, events } = begin()
    const view = reduceAll([
      ...events,
      ev(
        'message.user',
        {
          messageId: 'm-plan',
          content: text('已批准此计划，请立即开始执行。'),
          origin: 'plan',
        },
        { turnId: 't2' },
      ),
    ])
    expect(view.messages.at(-1)).toMatchObject({ origin: 'plan' })
    expect(view.goals.g1!.initialMessageSeq).toBe(3)
  })

  it('同轮判定只记一次，判定后不再处于判定中', () => {
    const { ev, events } = begin()
    const view = reduceAll([
      ...events,
      ev(
        'goal.evaluated',
        { goalId: 'g1', verdict: 'met', reason: '测试通过', model },
        { turnId: 't1' },
      ),
      ev(
        'goal.evaluated',
        { goalId: 'g1', verdict: 'not_met', reason: '重复', model },
        { turnId: 't1' },
      ),
    ])
    expect(view.goals.g1!.evaluations).toEqual([
      { turnId: 't1', verdict: 'met', reason: '测试通过', evidence: [], model, seq: 9, at: 90 },
    ])
    expect(isAwaitingGoalEvaluation(view)).toBe(false)
  })

  it('暂停累计活动时长，恢复重新计时', () => {
    const paused = begin()
    const afterPause = reduceAll([
      ...paused.events,
      paused.ev('goal.paused', { goalId: 'g1', reason: 'user', detail: '等一下' }),
    ])
    expect(afterPause.goals.g1).toMatchObject({
      status: 'paused',
      activeMs: 70,
      activeSince: undefined,
      pauseReason: 'user',
      pauseDetail: '等一下',
    })
    expect(openGoal(afterPause)?.goalId).toBe('g1')
    expect(isAwaitingGoalEvaluation(afterPause)).toBe(false)

    const resumed = begin()
    const afterResume = reduceAll([
      ...resumed.events,
      resumed.ev('goal.paused', { goalId: 'g1', reason: 'user' }),
      resumed.ev('goal.resumed', { goalId: 'g1' }),
    ])
    expect(afterResume.goals.g1).toMatchObject({
      status: 'active',
      activeMs: 70,
      activeSince: 100,
      pauseReason: undefined,
      pauseDetail: undefined,
    })
  })

  it('结束后目标关闭，结束卡挂在结束事件的轮次上', () => {
    const { ev, events } = begin()
    const ended = reduceAll([
      ...events,
      ev('goal.paused', { goalId: 'g1', reason: 'user' }),
      ev('goal.resumed', { goalId: 'g1' }),
      ev(
        'goal.ended',
        { goalId: 'g1', reason: 'met', turns: 1, durationMs: 5_000 },
        { turnId: 't1' },
      ),
    ])
    expect(ended.goals.g1).toMatchObject({
      status: 'ended',
      activeMs: 5_000,
      activeSince: undefined,
      endReason: 'met',
      endedAt: 110,
      endedTurnId: 't1',
    })
    expect(openGoal(ended)).toBeUndefined()
    expect(ended.latestGoalId).toBe('g1')
    expect(ended.openGoalId).toBeUndefined()
  })

  it('暂停期间的轮次与子运行的轮次不计数，重复的 turn.started 不重复计', () => {
    const child = begin()
    const withChild = reduceAll([
      ...child.events,
      child.ev('turn.started', {}, { turnId: 't2', runId: 'r2', parentRunId: RUN }),
    ])
    expect(withChild.goals.g1!.turnIds).toEqual(['t1'])

    const pausedTurn = begin()
    const afterTurns = reduceAll([
      ...pausedTurn.events,
      pausedTurn.ev('goal.paused', { goalId: 'g1', reason: 'user' }),
      pausedTurn.ev('turn.started', {}, { turnId: 't2' }),
      pausedTurn.ev('goal.resumed', { goalId: 'g1' }),
      pausedTurn.ev('turn.started', {}, { turnId: 't3' }),
      pausedTurn.ev('turn.started', {}, { turnId: 't3' }),
      pausedTurn.ev('turn.started', {}, { turnId: 't4' }),
    ])
    expect(afterTurns.goals.g1!.turnIds).toEqual(['t1', 't3', 't4'])
    expect(pausedTurn.view.goals.g1!.turnIds).toEqual(['t1'])
  })

  it('已有未结束目标时忽略新目标，重复暂停与结束不重复生效', () => {
    const { ev, events } = begin()
    const view = reduceAll([
      ...events,
      ev('goal.created', { goalId: 'g2', condition: '另一个', limits: goalLimits }),
      ev('goal.paused', { goalId: 'g1', reason: 'user' }),
      ev('goal.paused', { goalId: 'g1', reason: 'restart' }),
      ev('goal.ended', { goalId: 'g1', reason: 'user', turns: 1, durationMs: 100 }),
      ev('goal.ended', { goalId: 'g1', reason: 'met', turns: 1, durationMs: 200 }),
    ])
    expect(view.goals.g2).toBeUndefined()
    expect(view.goalOrder).toEqual(['g1'])
    expect(view.goals.g1).toMatchObject({
      status: 'ended',
      pauseReason: 'user',
      endReason: 'user',
      activeMs: 100,
    })
  })

  it('最多保留 20 个目标，只淘汰最早的已结束目标', () => {
    const ev = stream()
    const events: EventEnvelope[] = []
    for (let index = 1; index <= 21; index += 1) {
      events.push(
        ev('goal.created', { goalId: `g${index}`, condition: `条件${index}`, limits: goalLimits }),
      )
      if (index < 21) {
        events.push(
          ev('goal.ended', { goalId: `g${index}`, reason: 'user', turns: 1, durationMs: 1 }),
        )
      }
    }
    const view = reduceAll(events)
    expect(view.goalOrder).toHaveLength(20)
    expect(view.goalOrder[0]).toBe('g2')
    expect(view.goals.g1).toBeUndefined()
    expect(openGoal(view)?.goalId).toBe('g21')
    expect(view.latestGoalId).toBe('g21')
  })

  describe('回退', () => {
    /** 目标 + 两轮：第一轮有判定，第二轮开始后暂停再恢复。 */
    function goalTurns() {
      const ev = stream()
      const events: EventEnvelope[] = [
        ev('run.created', {
          agent: { id: 'builtin.coder', version: 1 },
          model,
          mode: 'interactive',
          limits,
        }),
        ev('goal.created', { goalId: 'g1', condition: '测试通过', limits: goalLimits }),
        ev('message.user', { messageId: 'u1', content: text('开始') }, { turnId: 't1' }),
        ev('turn.started', {}, { turnId: 't1' }),
        ev('turn.completed', { durationMs: 10 }, { turnId: 't1' }),
        ev(
          'goal.evaluated',
          { goalId: 'g1', verdict: 'not_met', reason: '还差点', model },
          { turnId: 't1' },
        ),
        ev('message.user', { messageId: 'u2', content: text('继续') }, { turnId: 't2' }),
        ev('turn.started', {}, { turnId: 't2' }),
        ev('goal.paused', { goalId: 'g1', reason: 'user' }),
        ev('goal.resumed', { goalId: 'g1' }),
      ]
      return { ev, events, view: reduceAll(events) }
    }

    it('保留目标，按 seq 过滤生命周期与判定，按轮次过滤计数', () => {
      const { ev, view } = goalTurns()
      const rewound = reduceSession(
        view,
        ev('conversation.rewound', { fromSeq: 7, reason: 'regenerate' }),
      )
      const goal = rewound.goals.g1!
      expect(goal.status).toBe('active')
      expect(goal.activeMs).toBe(0)
      expect(goal.activeSince).toBe(20)
      expect(goal.pauseReason).toBeUndefined()
      expect(goal.initialMessageSeq).toBe(3)
      expect(goal.turnIds).toEqual(['t1'])
      expect(goal.evaluations.map((evaluation) => evaluation.turnId)).toEqual(['t1'])
      expect(goal.lifecycle.map((entry) => entry.kind)).toEqual(['created'])
      expect(openGoal(rewound)?.goalId).toBe('g1')
    })

    it('保留的暂停与恢复按 seq 重放', () => {
      const ev = stream()
      const view = reduceAll([
        ev('run.created', {
          agent: { id: 'builtin.coder', version: 1 },
          model,
          mode: 'interactive',
          limits,
        }),
        ev('goal.created', { goalId: 'g1', condition: '测试通过', limits: goalLimits }),
        ev('goal.paused', { goalId: 'g1', reason: 'user' }),
        ev('goal.resumed', { goalId: 'g1' }),
        ev('goal.paused', { goalId: 'g1', reason: 'interrupted' }),
        ev('message.user', { messageId: 'u1', content: text('开始') }, { turnId: 't1' }),
      ])
      const rewound = reduceSession(
        view,
        ev('conversation.rewound', { fromSeq: 5, reason: 'regenerate' }),
      )
      expect(rewound.goals.g1).toMatchObject({
        status: 'active',
        activeMs: 10,
        activeSince: 40,
        pauseReason: undefined,
        initialMessageSeq: undefined,
      })
      expect(rewound.goals.g1!.lifecycle.map((entry) => entry.kind)).toEqual([
        'created',
        'paused',
        'resumed',
      ])
    })

    it('目标创建于回退区间时移除', () => {
      const { ev, view } = goalTurns()
      const rewound = reduceSession(
        view,
        ev('conversation.rewound', { fromSeq: 2, reason: 'regenerate' }),
      )
      expect(rewound.goals).toEqual({})
      expect(rewound.goalOrder).toEqual([])
      expect(rewound.latestGoalId).toBeUndefined()
      expect(rewound.openGoalId).toBeUndefined()
    })

    it('编辑到目标首条消息时移除目标', () => {
      const { ev, view } = goalTurns()
      const rewound = reduceSession(
        view,
        ev('conversation.rewound', { fromSeq: 3, reason: 'edit' }),
      )
      expect(rewound.goals).toEqual({})
      expect(openGoal(rewound)).toBeUndefined()
    })

    it('已结束的目标不因回退复活，结束卡挂载的轮次被回退时清空', () => {
      const ev = stream()
      const view = reduceAll([
        ev('run.created', {
          agent: { id: 'builtin.coder', version: 1 },
          model,
          mode: 'interactive',
          limits,
        }),
        ev('goal.created', { goalId: 'g1', condition: '测试通过', limits: goalLimits }),
        ev('message.user', { messageId: 'u1', content: text('开始') }, { turnId: 't1' }),
        ev('turn.started', {}, { turnId: 't1' }),
        ev('turn.completed', { durationMs: 10 }, { turnId: 't1' }),
        ev(
          'goal.ended',
          { goalId: 'g1', reason: 'met', turns: 1, durationMs: 1_000, tokens: 1_234 },
          { turnId: 't1' },
        ),
      ])
      const rewound = reduceSession(
        view,
        ev('conversation.rewound', { fromSeq: 3, reason: 'regenerate' }),
      )
      expect(rewound.goals.g1).toMatchObject({
        status: 'ended',
        endReason: 'met',
        endedTurnId: undefined,
        turnIds: [],
        initialMessageSeq: undefined,
      })
      // 结束时的 token 总数跟着结束事件保留，不随轮次用量一起被回退清掉。
      expect(rewound.goals.g1!.lifecycle.findLast((entry) => entry.kind === 'ended')).toMatchObject(
        { tokens: 1_234 },
      )
      expect(openGoal(rewound)).toBeUndefined()
      expect(rewound.latestGoalId).toBe('g1')
    })

    it('暂停后重新生成首条消息，重发会重新锚定', () => {
      const ev = stream()
      const view = reduceAll([
        ev('run.created', {
          agent: { id: 'builtin.coder', version: 1 },
          model,
          mode: 'interactive',
          limits,
        }),
        ev('goal.created', { goalId: 'g1', condition: '测试通过', limits: goalLimits }),
        ev('goal.paused', { goalId: 'g1', reason: 'user' }),
        ev('message.user', { messageId: 'u1', content: text('开始') }, { turnId: 't1' }),
      ])
      const rewound = reduceSession(
        view,
        ev('conversation.rewound', { fromSeq: 4, reason: 'regenerate' }),
      )
      expect(rewound.goals.g1!.status).toBe('paused')
      expect(rewound.goals.g1!.initialMessageSeq).toBeUndefined()

      const next = reduceSession(
        rewound,
        ev('message.user', { messageId: 'u2', content: text('重新问') }, { turnId: 't2' }),
      )
      expect(next.goals.g1!.initialMessageSeq).toBe(6)
    })

    it('更新条件并在回退时还原', () => {
      const { ev, events, view } = begin()
      const updated = reduceSession(
        view,
        ev('goal.condition_updated', { goalId: 'g1', condition: '新条件' }),
      )
      expect(updated.goals.g1!.condition).toBe('新条件')
      expect(updated.goals.g1!.lifecycle).toHaveLength(1)
      expect(updated.goals.g1!.conditionUpdates).toHaveLength(2)

      const same = reduceSession(
        updated,
        ev('goal.condition_updated', { goalId: 'g1', condition: '新条件' }),
      )
      expect(same.goals.g1!.conditionUpdates).toHaveLength(2)

      const paused = reduceSession(updated, ev('goal.paused', { goalId: 'g1', reason: 'user' }))
      const pausedUpdated = reduceSession(
        paused,
        ev('goal.condition_updated', { goalId: 'g1', condition: '暂停后改' }),
      )
      expect(pausedUpdated.goals.g1!.condition).toBe('暂停后改')

      const ended = reduceSession(
        updated,
        ev('goal.ended', { goalId: 'g1', reason: 'user', turns: 1, durationMs: 10 }),
      )
      const afterEnd = reduceSession(
        ended,
        ev('goal.condition_updated', { goalId: 'g1', condition: '结束后改' }),
      )
      expect(afterEnd.goals.g1!.condition).toBe('新条件')

      const withMsg = reduceAll([
        ...events,
        ev('goal.condition_updated', { goalId: 'g1', condition: '新条件' }),
        ev('message.user', { messageId: 'u2', content: text('旁路') }, { turnId: 't2' }),
      ])
      const rewound = reduceSession(
        withMsg,
        ev('conversation.rewound', {
          fromSeq: withMsg.goals.g1!.conditionUpdates[1]!.seq,
          reason: 'edit',
        }),
      )
      expect(rewound.goals.g1!.condition).toBe('测试通过')
      expect(rewound.goals.g1!.conditionUpdates).toHaveLength(1)
    })
  })
})

describe('artifact.written（ADR-0059）', () => {
  it('projects artifact metadata and keeps the latest write per path', () => {
    const sha = (c: string) => c.repeat(64)
    const ev = stream()
    const view = reduceAll([
      ev(
        'artifact.written',
        { path: 'notes.md', size: 3, mimeType: 'text/markdown', sha256: sha('a'), source: 'tool' },
        { turnId: 't1' },
      ),
      ev('artifact.written', {
        path: 'plan.md',
        size: 10,
        mimeType: 'text/markdown',
        sha256: sha('b'),
        source: 'plan',
        toolCallId: 'tc1',
      }),
      ev(
        'artifact.written',
        {
          path: 'notes.md',
          size: 5,
          mimeType: 'text/markdown',
          sha256: sha('c'),
          source: 'tool',
          toolCallId: 'tc2',
        },
        { turnId: 't2' },
      ),
    ])
    expect(view.artifacts).toEqual([
      {
        path: 'plan.md',
        size: 10,
        mimeType: 'text/markdown',
        sha256: sha('b'),
        source: 'plan',
        runId: RUN,
        updatedAt: 20,
        seq: 2,
        toolCallId: 'tc1',
      },
      {
        path: 'notes.md',
        size: 5,
        mimeType: 'text/markdown',
        sha256: sha('c'),
        source: 'tool',
        runId: RUN,
        updatedAt: 30,
        seq: 3,
        turnId: 't2',
        toolCallId: 'tc2',
      },
    ])
  })
})

describe('session view snapshots (ADR-0064)', () => {
  it('round-trips the full view for every prefix of a real session', () => {
    const events = happyPath()
    const full = reduceAll(events)
    for (let cut = 0; cut <= events.length; cut += 1) {
      const prefix = reduceAll(events.slice(0, cut))
      const payload = encodeSessionView(prefix)
      const decoded = decodeSessionViewSnapshot({
        sessionId: SID,
        seq: prefix.lastSeq,
        version: 1,
        payload,
      })
      expect(decoded).toEqual(prefix)
      expect(reduceSessionEvents(decoded!, events.slice(cut))).toEqual(full)
    }
  })

  it('rejects version, session, seq and payload mismatches', () => {
    const view = reduceAll(happyPath())
    const payload = encodeSessionView(view)
    const valid = { sessionId: SID, seq: view.lastSeq, version: 1, payload }
    expect(decodeSessionViewSnapshot(valid)).toEqual(view)
    expect(decodeSessionViewSnapshot({ ...valid, version: 2 })).toBeUndefined()
    expect(decodeSessionViewSnapshot({ ...valid, sessionId: 'other' })).toBeUndefined()
    expect(decodeSessionViewSnapshot({ ...valid, seq: view.lastSeq - 1 })).toBeUndefined()
    expect(decodeSessionViewSnapshot({ ...valid, payload: '{' })).toBeUndefined()
    expect(decodeSessionViewSnapshot({ ...valid, payload: '{}' })).toBeUndefined()
  })

  it('matches full reduction for 50 randomized sessions', () => {
    const random = (() => {
      let state = 42
      return () => {
        state = (state * 1_664_525 + 1_013_904_223) >>> 0
        return state / 2 ** 32
      }
    })()

    for (let session = 0; session < 50; session += 1) {
      const ev = stream()
      const events: EventEnvelope[] = [
        ev('session.created', {
          projectId: 'p1',
          projectPath: '/code/demo',
          workspacePath: '/code/demo',
          title: `会话 ${session}`,
        }),
        ev('run.created', {
          agent: { id: 'builtin.coder', version: 1 },
          model,
          mode: 'interactive',
          limits,
        }),
      ]
      const turns = 1 + Math.floor(random() * 5)
      for (let turn = 0; turn < turns; turn += 1) {
        const turnId = `t${turn}`
        const stepId = `st${turn}`
        const question = `问题 ${turn}`
        events.push(
          ev('message.user', { messageId: `u${turn}`, content: text(question) }, { turnId }),
          ev('turn.started', {}, { turnId }),
          ev('run.state.changed', { from: 'idle', to: 'thinking' }, { turnId }),
          ev('step.started', { model }, { turnId, stepId }),
          ev(
            'message.assistant.delta',
            { messageId: `a${turn}`, text: question.slice(0, 1) },
            { turnId, stepId },
          ),
          ev(
            'message.assistant.completed',
            { messageId: `a${turn}`, content: text(`回答 ${turn}`), model },
            { turnId, stepId },
          ),
          ev(
            'step.completed',
            {
              model,
              finishReason: 'stop',
              durationMs: 5,
              usage: { inputTokens: 2, outputTokens: 1 },
            },
            { turnId, stepId },
          ),
          ev('usage.reported', { model, usage: { inputTokens: 5, outputTokens: 2 } }, { turnId }),
          ev('run.state.changed', { from: 'thinking', to: 'completed' }, { turnId }),
          ev('turn.completed', { durationMs: 9 }, { turnId }),
        )
      }
      const full = reduceAll(events)
      const cut = Math.floor(random() * (events.length + 1))
      const prefix = reduceAll(events.slice(0, cut))
      const decoded = decodeSessionViewSnapshot({
        sessionId: SID,
        seq: prefix.lastSeq,
        version: 1,
        payload: encodeSessionView(prefix),
      })
      expect(decoded).toEqual(prefix)
      expect(reduceSessionEvents(decoded!, events.slice(cut))).toEqual(full)
    }
  })
})
