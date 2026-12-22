import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  EVENT_SCHEMA_VERSION,
  EVENT_TYPES,
  LIVE_EVENT_TYPES,
  isLiveEventType,
  isPersistedEvent,
  parseEvent,
  parseUnsequencedEvent,
  payloadSchemaOf,
  type EventEnvelope,
  type EventPayload,
  type EventType,
  type PersistedEvent,
} from './index.js'

const model = { providerId: 'deepseek', modelId: 'deepseek-chat' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const err = { code: 'model.rate_limited', params: { retryAfterMs: 1000 } }
const text = [{ type: 'text' as const, text: '你好' }]

/** 每种事件一个合法 payload 样例。新增事件类型时必须在这里补充。 */
const validPayloads: { [K in EventType]: EventPayload<K> } = {
  'session.created': {
    projectId: 'p1',
    projectPath: 'C:\\code\\demo',
    workspacePath: 'C:\\code\\demo',
    title: '新会话',
  },
  'session.forked': {
    sourceSessionId: 's-parent',
    upToSeq: 4,
    worktree: true,
  },
  'session.renamed': { title: '重命名' },
  'session.model.changed': { model },
  'session.team.changed': {
    team: {
      teamId: 'user.team-1',
      name: { 'zh-CN': '日常协作' },
      version: 1,
      pattern: 'delegate',
    },
  },
  'session.thinkingLevel.changed': { thinkingLevel: 'high' },
  'session.crashed': { error: { code: 'host.crashed' } },
  'session.archived': {},
  'session.unarchived': {},
  'session.brief.updated': { content: '目标：修复测试', editedBy: 'agent' },
  'session.message.sent': {
    messageId: 'msg1',
    toSessionId: 's2',
    kind: 'request',
    replyToMessageId: 'msg0',
    title: '帮我修一下',
    content: '请修复 src/a.ts 的测试。',
  },
  'session.message.received': {
    messageId: 'msg1',
    fromSessionId: 's1',
    kind: 'request',
    title: '帮我修一下',
    content: '请修复 src/a.ts 的测试。',
  },
  'session.message.read': { messageId: 'msg1' },
  'run.created': {
    agent: { id: 'builtin.coder', version: 1 },
    model,
    mode: 'interactive',
    limits,
  },
  'run.state.changed': { from: 'idle', to: 'thinking' },
  'run.disposed': {},
  'run.delegated': {
    childRunId: 'r2',
    agent: { id: 'builtin.explorer', version: 1 },
    task: 't',
    workspace: 'isolated',
    workspacePath: 'C:\\code\\demo\\.cairn\\worktrees\\r2',
  },
  'run.child.completed': {
    childRunId: 'r2',
    status: 'completed',
    summary: 'done',
    usage: { inputTokens: 100, outputTokens: 20 },
    changeSetId: 'cs1',
    issues: ['i1'],
  },
  'step.started': { model },
  'step.completed': {
    model,
    finishReason: 'stop',
    durationMs: 1200,
    usage: { inputTokens: 100, outputTokens: 20 },
  },
  'turn.started': {},
  'turn.completed': { durationMs: 3000 },
  'turn.aborted': { reason: 'user' },
  'turn.failed': { error: err, retryable: true },
  'turn.limit_reached': { limit: 'maxStepsPerTurn', value: 50 },
  'message.user': { messageId: 'm1', content: text },
  'message.assistant.delta': { messageId: 'm2', text: '你' },
  'message.reasoning.delta': { messageId: 'm2', text: '思考' },
  'message.assistant.completed': {
    messageId: 'm2',
    content: text,
    reasoning: { text: '思考', providerId: 'deepseek' },
    toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.ts' } }],
    model,
  },
  'conversation.rewound': { fromSeq: 3, reason: 'edit' },
  'tool.requested': { toolCallId: 'c1', name: 'read_file', input: { path: 'a.ts' } },
  'tool.started': { toolCallId: 'c1' },
  'tool.output.delta': { toolCallId: 'c1', stream: 'stdout', text: 'ok\n' },
  'command.started': { commandId: 'cmd1', command: 'echo ok', cwd: '/work' },
  'command.output.delta': { commandId: 'cmd1', stream: 'stdout', text: 'ok\n' },
  'command.exited': { commandId: 'cmd1', status: 'exited', exitCode: 0 },
  'command.stopped': { commandId: 'cmd1' },
  'tool.completed': {
    toolCallId: 'c1',
    output: text,
    durationMs: 5,
    display: {
      kind: 'terminal',
      exitCode: null,
      signal: 'SIGTERM',
      timedOut: true,
      aborted: false,
      durationMs: 5,
      shell: 'PowerShell 7.5.0',
      cwd: 'C:\\code\\demo',
      chunks: [{ stream: 'stdout', text: '\u001b[32mok\u001b[0m\n' }],
      omittedChars: 10,
      omittedAt: 1,
    },
  },
  'tool.failed': { toolCallId: 'c1', error: { code: 'tool.file_not_found' } },
  'tool.cancelled': { toolCallId: 'c1', reason: 'user' },
  'approval.requested': {
    approvalId: 'a1',
    toolCallId: 'c1',
    matchedRuleIds: [],
    reasonCode: 'permission.default_ask',
  },
  'approval.resolved': { approvalId: 'a1', decision: 'allow_once', decidedBy: 'user' },
  'approval.classified': {
    approvalId: 'a1',
    toolName: 'run_command',
    verdict: 'allow',
    riskLevel: 'low',
    reason: 'Safe unit test command',
    model,
    latencyMs: 120,
  },
  'sandbox.network.blocked': {
    host: 'evil.example.com',
    port: 443,
    method: 'CONNECT',
    reason: 'domain_not_allowed',
  },
  'file.changed': { changeId: 'ch1', path: 'src/a.ts', kind: 'modify' },
  'checkpoint.created': { checkpointId: 'cp1', reason: 'turn_start' },
  'checkpoint.restored': { checkpointId: 'cp1', truncateConversation: false },
  'artifact.written': {
    path: 'report.md',
    size: 128,
    mimeType: 'text/markdown',
    sha256: 'a'.repeat(64),
    source: 'tool',
    toolCallId: 'c1',
  },
  'changeset.created': {
    changeSetId: 'cs1',
    childRunId: 'run-child',
    files: 2,
    added: 3,
    removed: 1,
  },
  'changeset.applied': {
    changeSetId: 'cs1',
    paths: ['src/a.ts'],
    checkpointCommit: 'a'.repeat(40),
  },
  'changeset.rejected': { changeSetId: 'cs1' },
  'changeset.conflict': { changeSetId: 'cs1', path: 'src/a.ts', resolution: 'pending' },
  'usage.reported': { model, usage: { inputTokens: 1, outputTokens: 1 } },
  'context.compacted': { summary: '摘要', coversTurns: ['t1', 't3'] },
  'model.fallback': { from: model, to: { providerId: 'ollama', modelId: 'qwen' }, error: err },
  'model.retry': { attempt: 1, maxRetries: 3, delayMs: 1000, error: err },
  'plan.proposed': {
    planId: 'pl1',
    content: {
      goal: '读代码',
      files: ['src/a.ts'],
      steps: [{ id: 'read', title: '读 src/a.ts' }],
      risks: '',
      verification: '单测通过',
      markdown: '1. 读代码',
    },
  },
  'plan.approved': { planId: 'pl1' },
  'plan.rejected': { planId: 'pl1', feedback: '太复杂' },
  'plan.steps.revised': { planId: 'pl1', steps: [{ id: 'read', title: '先读测试' }] },
  'plan.step.updated': { planId: 'pl1', stepIndex: 0, status: 'done', note: '改了测试' },
  'tasklist.created': {
    listId: 'tl1',
    title: '修复测试',
    source: 'ad_hoc',
    items: [{ itemId: 'read', title: '读失败用例' }],
  },
  'tasklist.items.revised': {
    listId: 'tl1',
    items: [{ itemId: 'read', title: '先读失败用例' }],
  },
  'tasklist.item.updated': { listId: 'tl1', itemId: 'read', status: 'done', note: '已修复' },
  'tasklist.closed': { listId: 'tl1' },
  'goal.created': {
    goalId: 'g1',
    condition: '测试通过',
  },
  'goal.paused': { goalId: 'g1', reason: 'user' },
  'goal.resumed': { goalId: 'g1' },
  'goal.condition_updated': { goalId: 'g1', condition: '改成新条件' },
  'goal.evaluated': {
    goalId: 'g1',
    verdict: 'met',
    reason: '测试通过',
    evidence: [{ kind: 'tool', ref: 'tool:c1', note: 'pnpm test' }],
    model,
  },
  'goal.ended': { goalId: 'g1', reason: 'met', turns: 2, durationMs: 1_000 },
  'memory.proposed': {
    memoryId: 'm1',
    scope: 'session',
    content: '用 pnpm',
    sourceAgentId: 'builtin.coder',
  },
  'memory.accepted': { memoryId: 'm1', scope: 'session', content: '用 pnpm', origin: 'propose' },
  'memory.rejected': { memoryId: 'm1' },
  'memory.deleted': { memoryId: 'm1', scope: 'project' },
  'memory.merged': { memoryId: 'm1', mergedInto: 'm2' },
  'team.review.round': {
    reviewId: 'r1',
    round: 1,
    makerRunId: 'run-maker',
    checkerRunId: 'run-checker',
    verdict: 'revise',
    feedback: '补测试',
  },
  'team.review.completed': { reviewId: 'r1', status: 'passed', rounds: 2, summary: '可以了' },
  'team.pipeline.stage': {
    pipelineId: 'p1',
    stage: 'build',
    agentRunId: 'run-build',
    status: 'completed',
    summary: '测试通过',
  },
  'team.pipeline.completed': {
    pipelineId: 'p1',
    status: 'failed',
    stages: 2,
    skipped: ['docs'],
    summary: 'check 失败',
  },
  'hook.started': {
    hookExecutionId: 'he1',
    hookId: 'protect-migrations',
    eventName: 'beforeToolCall',
    scope: 'project',
    toolCallId: 'c1',
    toolName: 'edit_file',
  },
  'hook.finished': {
    hookExecutionId: 'he1',
    hookId: 'protect-migrations',
    eventName: 'beforeToolCall',
    scope: 'project',
    decision: 'block',
    durationMs: 42,
    exitCode: 2,
    reasonSummary: 'migrations locked',
    toolCallId: 'c1',
    toolName: 'edit_file',
  },
}

function envelope(type: string, payload: unknown, extra: Record<string, unknown> = {}) {
  return {
    v: 1,
    sessionId: 's1',
    runId: 'r1',
    seq: 7,
    ts: 1_700_000_000_000,
    type,
    payload,
    ...extra,
  }
}

describe('事件类型登记', () => {
  it('每种事件类型都有合法样例', () => {
    expect(Object.keys(validPayloads).sort()).toEqual([...EVENT_TYPES].sort())
  })

  it('事件类型名不重复', () => {
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length)
  })

  it('增量事件都是 .delta 结尾，且 .delta 事件都被标为增量', () => {
    for (const type of EVENT_TYPES) {
      expect(isLiveEventType(type)).toBe(type.endsWith('.delta'))
    }
    expect(LIVE_EVENT_TYPES).toHaveLength(4)
    // 清单在 event-kinds.ts（没有 zod），这里确认每一条都真的登记了 schema。
    for (const type of LIVE_EVENT_TYPES) expect(EVENT_TYPES).toContain(type)
  })
})

describe('parseEvent', () => {
  it.each(Object.entries(validPayloads))('接受合法的 %s', (type, payload) => {
    const result = parseEvent(envelope(type, payload))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.type).toBe(type)
  })

  it('保留目标续轮消息的来源字段', () => {
    const result = parseEvent(
      envelope('message.user', {
        messageId: 'm1',
        content: text,
        origin: 'goal',
        goalId: 'g1',
      }),
    )
    expect(result.ok && result.value.payload).toMatchObject({ origin: 'goal', goalId: 'g1' })
  })

  it('保留计划批准执行轮的消息来源字段', () => {
    const result = parseEvent(
      envelope('message.user', {
        messageId: 'm1',
        content: text,
        origin: 'plan',
      }),
    )
    expect(result.ok && result.value.payload).toMatchObject({ origin: 'plan' })
  })

  it('解析 goal.created 时忽略旧版预算字段', () => {
    const schema = payloadSchemaOf('goal.created')
    expect(
      schema.safeParse({
        goalId: 'g1',
        condition: '测试通过',
        limits: { maxTurns: 20, maxDurationMs: 7_200_000 },
      }).success,
    ).toBe(true)
    expect(schema.safeParse({ goalId: 'g1' }).success).toBe(false)
  })

  it('保留可选的信封字段', () => {
    const result = parseEvent(
      envelope('turn.started', {}, { parentRunId: 'r0', turnId: 't1', stepId: 'st1' }),
    )
    expect(result.ok && result.value).toMatchObject({
      parentRunId: 'r0',
      turnId: 't1',
      stepId: 'st1',
    })
  })

  it.each([
    ['未知事件类型', envelope('session.exploded', {})],
    ['不支持的 schema 版本', { ...envelope('turn.started', {}), v: 2 }],
    ['缺少 seq', (({ seq: _seq, ...rest }) => rest)(envelope('turn.started', {}))],
    ['负数 seq', envelope('turn.started', {}, { seq: -1 })],
    ['小数 ts', envelope('turn.started', {}, { ts: 1.5 })],
    ['空 sessionId', envelope('turn.started', {}, { sessionId: '' })],
    ['payload 缺少必填字段', envelope('message.user', { messageId: 'm1' })],
    ['payload 字段类型错误', envelope('turn.completed', { durationMs: '3s' })],
    ['非法的运行状态', envelope('run.state.changed', { from: 'idle', to: 'sleeping' })],
    ['非法的内容片段', envelope('message.user', { messageId: 'm', content: [{ type: 'video' }] })],
    ['不存在的限额名', envelope('turn.limit_reached', { limit: 'maxFoo', value: 1 })],
    ['非对象输入', 'turn.started'],
  ])('拒绝：%s', (_name, input) => {
    expect(parseEvent(input).ok).toBe(false)
  })

  it('忽略 payload 中的未知字段（向前兼容：旧版本读取新版本追加的字段）', () => {
    const result = parseEvent(envelope('turn.completed', { durationMs: 1, newField: 'x' }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.payload).toEqual({ durationMs: 1 })
  })
})

describe('parseUnsequencedEvent', () => {
  it('接受宿主发出的无 seq 事件', () => {
    const { seq: _seq, ...hostEvent } = envelope('turn.started', {})
    expect(parseUnsequencedEvent(hostEvent).ok).toBe(true)
  })
})

describe('持久化事件与增量事件', () => {
  it('isPersistedEvent 区分两者', () => {
    const delta = parseEvent(envelope('message.assistant.delta', { messageId: 'm', text: 'a' }))
    const done = parseEvent(envelope('turn.completed', { durationMs: 1 }))
    expect(delta.ok && isPersistedEvent(delta.value)).toBe(false)
    expect(done.ok && isPersistedEvent(done.value)).toBe(true)
  })

  it('类型层面：增量事件不能传给持久化接口', () => {
    const persist = (_e: PersistedEvent) => undefined
    const delta = {
      v: EVENT_SCHEMA_VERSION,
      sessionId: 's',
      runId: 'r',
      seq: 1,
      ts: 1,
      type: 'message.assistant.delta',
      payload: { messageId: 'm', text: 'a' },
    } as const satisfies EventEnvelope
    // @ts-expect-error 增量事件不能赋值给 PersistedEvent
    persist(delta)
    expectTypeOf<EventEnvelope<'message.assistant.delta'>>().not.toExtend<PersistedEvent>()
    expectTypeOf<EventEnvelope<'turn.completed'>>().toExtend<PersistedEvent>()
  })

  it('类型层面：type 收窄后 payload 类型随之确定', () => {
    const narrow = (e: EventEnvelope) => (e.type === 'message.user' ? e.payload.content : undefined)
    expectTypeOf(narrow).returns.toEqualTypeOf<
      EventPayload<'message.user'>['content'] | undefined
    >()
  })
})

describe('其他导出', () => {
  it('parseUnsequencedEvent 拒绝非法事件', () => {
    const result = parseUnsequencedEvent({ v: 1, sessionId: 's', runId: 'r', ts: 1, type: 'nope' })
    expect(result.ok).toBe(false)
  })

  it('payloadSchemaOf 返回对应的 payload schema', () => {
    expect(payloadSchemaOf('turn.completed').safeParse({ durationMs: 1 }).success).toBe(true)
    expect(payloadSchemaOf('turn.completed').safeParse({}).success).toBe(false)
  })
})
