import type { DelegateInput, DelegationPolicy, RunLimits } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  createRunSupervisor,
  DELEGATE_RESULT_INSTRUCTION,
  DelegationSession,
  FakeRuntime,
  TASK_BRIEF_TOTAL_MAX_CHARS,
  briefPrompt,
  delegateInputSchema,
  delegateToolSpec,
  encodeDelegateSummaryForUi,
  parseDelegateReply,
  resolveDelegationPolicy,
  resolveDelegationWorkspace,
  runDelegation,
  summarizeChildTurn,
  taskBriefSize,
  validateDelegation,
  type RunContext,
  type RunEvent,
  type WorkspaceInfo,
} from './index.js'
import type { ResolvedModel } from './runtime.js'

const model: ResolvedModel = {
  ref: { providerId: 'fake', modelId: 'fake-1' },
  providerKind: 'anthropic',
  baseUrl: 'http://localhost:0',
  profile: {
    contextWindow: 8192,
    maxOutputTokens: 1024,
    supportsTools: true,
    supportsParallelToolCalls: false,
    supportsReasoning: false,
    pricing: { inputPerMillion: 3, outputPerMillion: 15 },
  },
}

const policy = (patch: Partial<DelegationPolicy> = {}): DelegationPolicy => ({
  enabled: true,
  allowedAgents: ['builtin.reviewer'],
  maxDepth: 2,
  maxChildrenPerTurn: 6,
  maxParallel: 3,
  childBudgetShare: 0.5,
  defaultWorkspace: 'shared',
  mergeReview: 'user',
  ...patch,
})

const delegate = (patch: Partial<DelegateInput> = {}): DelegateInput => ({
  agent: 'builtin.reviewer',
  task: 'review the diff',
  brief: { goal: 'Review the change', deliverable: 'A list of findings' },
  ...patch,
})

const baseValidation = {
  policy: policy(),
  input: delegate(),
  chain: { agentIds: ['builtin.coder'], depth: 0 },
  childrenThisTurn: 0,
  runningChildren: 0,
  duplicateCount: 0,
}

describe('resolveDelegationPolicy', () => {
  it('merges partial overrides with defaults', () => {
    expect(
      resolveDelegationPolicy({
        enabled: true,
        allowedAgents: ['builtin.reviewer'],
        defaultWorkspace: 'shared',
      }),
    ).toMatchObject({
      enabled: true,
      allowedAgents: ['builtin.reviewer'],
      defaultWorkspace: 'shared',
      maxParallel: 3,
    })
  })

  it('省略时全部取默认值，委派未启用', () => {
    expect(resolveDelegationPolicy(undefined)).toEqual({
      enabled: false,
      allowedAgents: [],
      maxDepth: 1,
      maxChildrenPerTurn: 6,
      maxParallel: 3,
      childBudgetShare: 0.5,
      defaultWorkspace: 'auto',
      mergeReview: 'user',
    })
  })

  it('钳到全局硬上限并把非法数字换成默认值', () => {
    expect(
      resolveDelegationPolicy({
        enabled: true,
        maxDepth: 99,
        maxChildrenPerTurn: 0,
        maxParallel: 99,
        childBudgetShare: 4,
      }),
    ).toMatchObject({
      maxDepth: 3,
      maxChildrenPerTurn: 1,
      maxParallel: 8,
      childBudgetShare: 1,
    })
    expect(
      resolveDelegationPolicy({
        maxDepth: Number.NaN,
        maxParallel: Number.POSITIVE_INFINITY,
        childBudgetShare: Number.NaN,
      }),
    ).toMatchObject({ maxDepth: 1, maxParallel: 3, childBudgetShare: 0.5 })
    expect(resolveDelegationPolicy({ childBudgetShare: -1 })).toMatchObject({
      childBudgetShare: 0,
    })
    expect(resolveDelegationPolicy({ maxDepth: -2, maxChildrenPerTurn: -1 })).toMatchObject({
      maxDepth: 0,
      maxChildrenPerTurn: 1,
    })
  })
})

describe('validateDelegation', () => {
  it('合法委派没有 error', () => {
    expect(validateDelegation(baseValidation)).toEqual({ ok: true, issues: [] })
  })

  it('未启用、目标不在 allowedAgents、未发布', () => {
    expect(
      validateDelegation({ ...baseValidation, policy: policy({ enabled: false }) }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'delegation.disabled' }))
    expect(
      validateDelegation({ ...baseValidation, input: delegate({ agent: 'other' }) }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'delegation.agent_not_allowed' }))
    expect(validateDelegation({ ...baseValidation, targetPublished: false }).issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.agent_not_published' }),
    )
  })

  it('深度 1/2/3 与链路沿用上限', () => {
    const depth = (n: number, patch: Partial<DelegationPolicy> = {}) =>
      validateDelegation({
        ...baseValidation,
        policy: policy(patch),
        chain: { agentIds: ['builtin.coder'], depth: n },
      })
    expect(depth(0, { maxDepth: 1 }).ok).toBe(true)
    expect(depth(1, { maxDepth: 1 }).issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.depth_exceeded' }),
    )
    expect(depth(1, { maxDepth: 2 }).ok).toBe(true)
    expect(depth(2, { maxDepth: 2 }).issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.depth_exceeded' }),
    )
    expect(
      validateDelegation({
        ...baseValidation,
        policy: policy({ maxDepth: 3 }),
        chain: { agentIds: ['builtin.coder'], depth: 1, maxDepth: 1 },
      }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'delegation.depth_exceeded' }))
  })

  it('循环委派与重复任务：第二次警告，第三次拒绝', () => {
    expect(
      validateDelegation({
        ...baseValidation,
        chain: { agentIds: ['builtin.reviewer'], depth: 1 },
      }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'delegation.cycle_detected' }))
    const second = validateDelegation({ ...baseValidation, duplicateCount: 2 })
    expect(second.ok).toBe(true)
    expect(second.issues).toEqual([
      expect.objectContaining({ code: 'delegation.duplicate_task', severity: 'warning' }),
    ])
    expect(validateDelegation({ ...baseValidation, duplicateCount: 3 }).ok).toBe(false)
  })

  it('每轮子运行数与并行数上限', () => {
    expect(
      validateDelegation({
        ...baseValidation,
        policy: policy({ maxChildrenPerTurn: 2 }),
        childrenThisTurn: 2,
      }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'delegation.children_per_turn_exceeded' }))
    expect(
      validateDelegation({
        ...baseValidation,
        policy: policy({ maxParallel: 2 }),
        runningChildren: 2,
      }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'delegation.parallel_exceeded' }))
  })

  it('任务书大小上限按字符数计算', () => {
    const big = delegate({
      brief: {
        goal: 'g'.repeat(TASK_BRIEF_TOTAL_MAX_CHARS),
        deliverable: 'd',
      },
    })
    expect(taskBriefSize(big.brief)).toBe(TASK_BRIEF_TOTAL_MAX_CHARS + 1)
    expect(
      taskBriefSize({ goal: 'g', deliverable: 'd', files: ['a.ts'], constraints: ['x'] }),
    ).toBe(7)
    expect(validateDelegation({ ...baseValidation, input: big }).issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.brief_too_large' }),
    )
  })

  it('任务书预算不能超过父运行剩余额度', () => {
    const remaining: Partial<RunLimits> = { maxStepsPerTurn: 3, maxTokensPerTurn: 100 }
    expect(
      validateDelegation({
        ...baseValidation,
        input: delegate({ brief: { goal: 'g', deliverable: 'd', budget: { maxStepsPerTurn: 4 } } }),
        parentRemaining: remaining,
      }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'delegation.budget_exceeded' }))
    expect(
      validateDelegation({
        ...baseValidation,
        input: delegate({ brief: { goal: 'g', deliverable: 'd', budget: { maxStepsPerTurn: 3 } } }),
        parentRemaining: remaining,
      }).ok,
    ).toBe(true)
    for (const [key, value] of [
      ['maxTokensPerTurn', 101],
      ['maxCostPerTurn', 1],
      ['maxTurnDurationMs', 4],
    ] as const) {
      expect(
        validateDelegation({
          ...baseValidation,
          input: delegate({ brief: { goal: 'g', deliverable: 'd', budget: { [key]: value } } }),
          parentRemaining: { ...remaining, maxCostPerTurn: 0.5, maxTurnDurationMs: 3 },
        }).issues,
      ).toContainEqual(expect.objectContaining({ code: 'delegation.budget_exceeded' }))
    }
  })

  it('父运行任一剩余额度为 0 时不能继续分派（M4-03）', () => {
    for (const key of [
      'maxStepsPerTurn',
      'maxTokensPerTurn',
      'maxCostPerTurn',
      'maxTurnDurationMs',
    ] as const) {
      const result = validateDelegation({
        ...baseValidation,
        parentRemaining: { [key]: 0 },
      })
      expect(result.ok).toBe(false)
      expect(result.issues).toContainEqual(
        expect.objectContaining({ code: 'delegation.budget_exceeded', severity: 'error' }),
      )
    }
  })

  it('隔离工作区在 M4-08 后允许委派', () => {
    expect(
      validateDelegation({ ...baseValidation, input: delegate({ workspace: 'isolated' }) }).ok,
    ).toBe(true)
    expect(resolveDelegationWorkspace(policy({ defaultWorkspace: 'isolated' }), delegate())).toBe(
      'isolated',
    )
    expect(resolveDelegationWorkspace(policy(), delegate())).toBe('shared')
    // P1-9：模型显式 shared 不能弱化策略解析出的隔离，钳制为 isolated。
    expect(
      resolveDelegationWorkspace(
        policy({ defaultWorkspace: 'isolated' }),
        delegate({ workspace: 'shared' }),
      ),
    ).toBe('isolated')
    expect(
      resolveDelegationWorkspace(
        policy({ defaultWorkspace: 'auto' }),
        delegate({ workspace: 'shared' }),
        'ask',
      ),
    ).toBe('isolated')
  })

  it('auto 工作区按目标 Agent 权限选择共享或隔离', () => {
    const auto = policy({ defaultWorkspace: 'auto' })
    expect(resolveDelegationWorkspace(auto, delegate(), 'read-only')).toBe('shared')
    expect(resolveDelegationWorkspace(auto, delegate(), 'ask')).toBe('isolated')
    expect(resolveDelegationWorkspace(auto, delegate(), 'auto')).toBe('isolated')
    // 策略本身解析为共享时，显式 shared 才生效；显式 isolated 总是生效。
    expect(resolveDelegationWorkspace(auto, delegate({ workspace: 'shared' }), 'read-only')).toBe(
      'shared',
    )
    expect(resolveDelegationWorkspace(policy(), delegate({ workspace: 'shared' }), 'ask')).toBe(
      'shared',
    )
    expect(resolveDelegationWorkspace(auto, delegate({ workspace: 'isolated' }), 'read-only')).toBe(
      'isolated',
    )
  })
})

describe('delegate 工具说明', () => {
  it('没有目标时没有工具', () => {
    expect(delegateToolSpec([])).toBeUndefined()
  })

  it('列出目标名称与描述，并把参数标为可并行', () => {
    const spec = delegateToolSpec([
      { id: 'builtin.reviewer', name: 'Reviewer', description: 'Reviews diffs' },
    ])
    expect(spec).toMatchObject({ name: 'delegate', parallel: true })
    expect(spec?.description).toContain('builtin.reviewer: Reviewer — Reviews diffs')
    expect(spec?.description).toContain('roughly half of suitable tasks')
    expect(spec?.description).toContain('do not paste the sub-agent transcript')
    const schema = delegateInputSchema() as {
      properties: { agent: { type: string } }
      required: string[]
    }
    expect(schema.properties.agent.type).toBe('string')
    expect(schema.required).toEqual(['agent', 'task', 'brief'])
    expect(delegateInputSchema()).toMatchObject({ type: 'object' })
  })
})

describe('DelegationSession', () => {
  async function sessionOf(patch: Partial<DelegationPolicy> = {}) {
    const supervisor = createRunSupervisor({
      runtime: new FakeRuntime({ turns: [] }),
      model,
      signal: new AbortController().signal,
    })
    const parent = await supervisor.createRun({
      sessionId: 's1',
      agent: { id: 'builtin.coder', version: 1 },
      workspace: { path: '/w' },
      mode: 'interactive',
    })
    const session = new DelegationSession({
      policy: policy(patch),
      parent,
      chain: { agentIds: ['builtin.coder'], depth: 0 },
    })
    return { parent, session }
  }

  it('按轮清空计数与重复记录', async () => {
    const { parent, session } = await sessionOf()
    expect(session.reserve(delegate()).ok).toBe(true)
    expect(session.childrenThisTurn).toBe(1)
    expect(session.runningChildren).toBe(1)
    expect(session.reserve(delegate()).ok).toBe(true)
    // 同一任务第二次重复出现：先提醒（warning），不拒绝
    const repeat = session.reserve(delegate())
    expect(repeat.ok).toBe(true)
    expect(repeat.issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.duplicate_task', severity: 'warning' }),
    )
    // 第三次重复才拒绝；校验不通过时不占位
    const third = session.reserve(delegate())
    expect(third.ok).toBe(false)
    expect(third.issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.duplicate_task', severity: 'error' }),
    )
    expect(session.childrenThisTurn).toBe(3)
    session.leave()
    session.leave()
    session.leave()
    await parent.send({ messageId: 'm1', content: [{ type: 'text', text: 'hi' }] })
    expect(session.childrenThisTurn).toBe(0)
    expect(session.runningChildren).toBe(0)
    expect(session.validate(delegate()).ok).toBe(true)
    expect(
      session.validate(delegate(), {
        targetPublished: true,
        parentRemaining: { maxStepsPerTurn: 5 },
      }).ok,
    ).toBe(true)
  })

  it('reserve 同步占位：并行委派不能都以计数 0 通过名额检查（P1-8）', async () => {
    const { session } = await sessionOf({ maxChildrenPerTurn: 1, maxParallel: 1 })
    const first = session.reserve(delegate())
    expect(first.ok).toBe(true)
    // 同一模型步里的第二个并行委派：同步看到第一个的占位，每轮与并行名额都已用完。
    const second = session.reserve(delegate({ task: 'another task' }))
    expect(second.ok).toBe(false)
    expect(second.issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.children_per_turn_exceeded' }),
    )
    expect(second.issues).toContainEqual(
      expect.objectContaining({ code: 'delegation.parallel_exceeded' }),
    )
    // 拒绝的占位没有留下计数
    expect(session.childrenThisTurn).toBe(1)
    expect(session.runningChildren).toBe(1)
  })

  it('cancelReservation 回滚占位：子运行没有创建时不消耗名额（P1-8）', async () => {
    const { session } = await sessionOf({ maxChildrenPerTurn: 1, maxParallel: 1 })
    expect(session.reserve(delegate()).ok).toBe(true)
    session.cancelReservation(delegate())
    expect(session.childrenThisTurn).toBe(0)
    expect(session.runningChildren).toBe(0)
    // 名额与重复任务记录都已撤销
    const again = session.reserve(delegate())
    expect(again.ok).toBe(true)
    expect(again.issues.some((entry) => entry.code === 'delegation.duplicate_task')).toBe(false)
  })

  it('cancelReservation 对从未占位的任务是无操作', async () => {
    const { session } = await sessionOf({ maxChildrenPerTurn: 1, maxParallel: 1 })
    session.cancelReservation(delegate({ task: 'never reserved' }))
    expect(session.childrenThisTurn).toBe(0)
    expect(session.runningChildren).toBe(0)
  })

  it('cancelReservation 在重复占位时逐次递减派发计数', async () => {
    const { session } = await sessionOf({ maxChildrenPerTurn: 3, maxParallel: 3 })
    const input = delegate()
    expect(session.reserve(input).ok).toBe(true)
    expect(session.reserve(input).ok).toBe(true)
    // count=2 → 走递减分支而不是 delete
    session.cancelReservation(input)
    session.cancelReservation(input)
    // 两次回滚后重复记录清空
    const fresh = session.reserve(input)
    expect(fresh.ok).toBe(true)
    expect(fresh.issues.some((entry) => entry.code === 'delegation.duplicate_task')).toBe(false)
  })
})

describe('parseDelegateReply', () => {
  const outputSchema = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  }

  it('解析 JSON 信封与 Markdown 围栏', () => {
    expect(parseDelegateReply('{"summary":"done","output":{"answer":"42"}}', outputSchema)).toEqual(
      { status: 'completed', summary: 'done', output: { answer: '42' } },
    )
    expect(
      parseDelegateReply(
        '```json\n{"status":"needs_input","summary":"?","question":"Which?"}\n```',
      ),
    ).toEqual({ status: 'needs_input', summary: '?', question: 'Which?' })
    expect(parseDelegateReply('```\n{"summary":"plain fence"}\n```')).toEqual({
      status: 'completed',
      summary: 'plain fence',
    })
    // 前置说明 + 围栏 / 裸对象：仍抽出可读信封，避免把整段 dump 给父运行。
    expect(
      parseDelegateReply(
        '分析完成。\n```json\n{"status":"completed","summary":"探索摘要","output":{"files":["a.ts"]}}\n```',
      ),
    ).toEqual({
      status: 'completed',
      summary: '探索摘要',
      output: { files: ['a.ts'] },
    })
    expect(
      parseDelegateReply(
        '审查完毕。以下是完整发现清单。\n{"status":"completed","summary":"有问题","output":{"verdict":"revise"}}',
      ),
    ).toEqual({
      status: 'completed',
      summary: '有问题',
      output: { verdict: 'revise' },
    })
    expect(
      parseDelegateReply(
        '{"status":"completed","summary":"测试已运行","output":{"command":"export PATH="/opt/bin"","failedSuites":[',
      ),
    ).toEqual({
      status: 'completed',
      summary: '测试已运行',
      output: '{"command":"export PATH="/opt/bin"","failedSuites":[',
    })
    expect(
      parseDelegateReply(
        '{"status":"needs_input","summary":"需要确认","question":"哪个?","extra":{',
      ),
    ).toEqual({
      status: 'needs_input',
      summary: '需要确认',
      question: '哪个?',
    })
    // 抢救出的信封同时带 output 与 question 时都要保留。
    expect(
      parseDelegateReply(
        '{"status":"needs_input","summary":"需要确认","output":{"a":1},"question":"继续吗？"',
      ),
    ).toEqual({
      status: 'needs_input',
      summary: '需要确认',
      output: { a: 1 },
      question: '继续吗？',
    })
    // 抢救结果没有 output/question 时也返回可读摘要。
    expect(parseDelegateReply('{"status":"completed","summary":"仅摘要"')).toEqual({
      status: 'completed',
      summary: '仅摘要',
    })
  })

  it('拒绝空摘要与非法 JSON；多余顶层字段与不合规 output 仍保留可读 summary', () => {
    expect(parseDelegateReply('not json')).toBeUndefined()
    expect(parseDelegateReply('{"summary":""}')).toBeUndefined()
    // 模型常夹带 reads_only 等字段：忽略多余键，抽出 summary，避免界面dump整封 JSON。
    expect(parseDelegateReply('{"summary":"ok","extra":1,"reads_only":true}')).toEqual({
      status: 'completed',
      summary: 'ok',
    })
    expect(parseDelegateReply('{"summary":"ok","output":{"answer":1}}', outputSchema)).toEqual({
      status: 'completed',
      summary: 'ok',
      output: { answer: 1 },
    })
    expect(
      parseDelegateReply(
        '{"summary":"ok","output":{"answer":"42"}}',
        // 不受支持的 schema 不做结构校验，仍返回结果
        { type: 'object', properties: { answer: { type: 'unknown-type' } } },
      ),
    ).toEqual({ status: 'completed', summary: 'ok', output: { answer: '42' } })
  })

  it('容忍 question/status 为 null，并保留 explore output', () => {
    expect(
      parseDelegateReply(
        JSON.stringify({
          status: 'completed',
          summary: '结构探索完成',
          output: { structureMap: [{ path: 'src' }], importGraph: { 'a.ts': ['b.ts'] } },
          question: null,
        }),
      ),
    ).toEqual({
      status: 'completed',
      summary: '结构探索完成',
      output: { structureMap: [{ path: 'src' }], importGraph: { 'a.ts': ['b.ts'] } },
    })
  })

  it('还原字符串化的 output，避免审查第 2 轮整封回退成原文', () => {
    const nested = {
      verdict: 'partially_satisfies',
      issues: [{ severity: 'high', problem: '缺边界' }],
    }
    expect(
      parseDelegateReply(
        JSON.stringify({
          status: 'completed',
          summary: '仍有关键缺口',
          output: JSON.stringify(nested),
          question: null,
        }),
      ),
    ).toEqual({
      status: 'completed',
      summary: '仍有关键缺口',
      output: nested,
    })
  })

  it('非法 status 等导致 Zod 失败时仍软抽出 summary/output/question', () => {
    expect(
      parseDelegateReply(
        JSON.stringify({
          status: 'weird',
          summary: '软回退摘要',
          output: { keep: true },
          question: '还要什么？',
        }),
      ),
    ).toEqual({
      status: 'completed',
      summary: '软回退摘要',
      output: { keep: true },
      question: '还要什么？',
    })
    expect(
      parseDelegateReply(JSON.stringify({ status: 1, summary: '仅摘要', output: null })),
    ).toEqual({
      status: 'completed',
      summary: '仅摘要',
    })
    expect(parseDelegateReply('[1,2,3]')).toBeUndefined()
    expect(parseDelegateReply(JSON.stringify({ summary: '   ' }))).toBeUndefined()
  })
})

describe('encodeDelegateSummaryForUi', () => {
  it('无 output 时返回短摘要；有 output 且不超长时写成可解析信封', () => {
    expect(encodeDelegateSummaryForUi({ status: 'completed', summary: '只读完成' })).toBe(
      '只读完成',
    )
    const encoded = encodeDelegateSummaryForUi({
      status: 'completed',
      summary: '结构探索完成',
      output: { structureMap: ['src'] },
    })
    expect(JSON.parse(encoded)).toEqual({
      status: 'completed',
      summary: '结构探索完成',
      output: { structureMap: ['src'] },
    })
  })

  it('超长 output 或循环引用时退回短摘要；needs_input 写入 status', () => {
    const huge = encodeDelegateSummaryForUi({
      status: 'completed',
      summary: '短',
      output: { blob: 'x'.repeat(5_000) },
    })
    expect(huge).toBe('短')
    const circular: Record<string, unknown> = { a: 1 }
    circular['self'] = circular
    expect(
      encodeDelegateSummaryForUi({ status: 'needs_input', summary: '提问', output: circular }),
    ).toBe('提问')
    expect(
      JSON.parse(
        encodeDelegateSummaryForUi({
          status: 'needs_input',
          summary: '需要输入',
          output: { ok: true },
        }),
      ),
    ).toMatchObject({ status: 'needs_input', summary: '需要输入' })
  })
})

describe('summarizeChildTurn', () => {
  it('汇总回复、用量、步数与耗时（取事件信封时间）', () => {
    expect(
      summarizeChildTurn([
        { type: 'turn.started', payload: {}, ts: 10 },
        { type: 'step.started', payload: {}, ts: 11 },
        {
          type: 'message.assistant.completed',
          payload: {
            content: [
              { type: 'text', text: 'hello ' },
              { type: 'text', text: 'world' },
            ],
          },
          ts: 12,
        },
        {
          type: 'usage.reported',
          payload: { usage: { inputTokens: 3, outputTokens: 2 } },
          ts: 13,
        },
        {
          type: 'usage.reported',
          payload: { usage: { inputTokens: 1, outputTokens: 1 } },
          ts: 14,
        },
        { type: 'turn.completed', payload: { durationMs: 1 }, ts: 25 },
      ]),
    ).toEqual({
      reply: 'hello world',
      usage: { inputTokens: 4, outputTokens: 3 },
      steps: 1,
      durationMs: 15,
    })
    expect(
      summarizeChildTurn([
        {
          type: 'message.assistant.completed',
          payload: { content: [{ type: 'text' }, { type: 'image' }] },
          ts: 2,
        },
      ]).reply,
    ).toBe('')
  })

  it('忽略没有内容数组的回复与没有用量的上报', () => {
    expect(
      summarizeChildTurn([
        { type: 'message.assistant.completed', payload: { content: 'text' }, ts: 2 },
        { type: 'usage.reported', payload: {}, ts: 3 },
      ]),
    ).toEqual({
      reply: undefined,
      usage: { inputTokens: 0, outputTokens: 0 },
      steps: 0,
      durationMs: 0,
    })
  })

  it('没有起止事件时耗时为 0', () => {
    expect(summarizeChildTurn([])).toEqual({
      reply: undefined,
      usage: { inputTokens: 0, outputTokens: 0 },
      steps: 0,
      durationMs: 0,
    })
  })
})

describe('briefPrompt', () => {
  it('包含目标、交付物、上下文、文件与约束', () => {
    const prompt = briefPrompt(
      delegate({
        brief: {
          goal: 'Goal',
          deliverable: 'Deliverable',
          context: 'Context',
          files: ['a.ts'],
          constraints: ['no writes'],
        },
      }),
    )
    expect(prompt).toContain('# Task\nGoal')
    expect(prompt).toContain('## Deliverable\nDeliverable')
    expect(prompt).toContain('## Context\nContext')
    expect(prompt).toContain('- a.ts')
    expect(prompt).toContain('- no writes')
  })
})

describe('DELEGATE_RESULT_INSTRUCTION', () => {
  it('明确子运行不要调用编排工具，并以工作区路径为准', () => {
    expect(DELEGATE_RESULT_INSTRUCTION).toContain('delegate, review_loop, run_pipeline')
    expect(DELEGATE_RESULT_INSTRUCTION).toContain('Workspace path')
    expect(DELEGATE_RESULT_INSTRUCTION).toContain('"status"')
  })
})

describe('runDelegation', () => {
  const workspace: WorkspaceInfo = { path: '/w' }

  async function parentRun(runtime: FakeRuntime, limits: Partial<RunLimits> = {}) {
    const supervisor = createRunSupervisor({
      runtime,
      model,
      limits: { maxStepsPerTurn: 10, maxTurnDurationMs: 60_000 },
      signal: new AbortController().signal,
    })
    const events: RunEvent[] = []
    supervisor.onEvent((event) => events.push(event))
    const parent = await supervisor.createRun({
      sessionId: 's1',
      runId: 'parent',
      agent: { id: 'builtin.coder', version: 1 },
      workspace,
      mode: 'interactive',
      limitsOverride: limits,
    })
    const session = new DelegationSession({
      policy: policy(),
      parent,
      chain: { agentIds: ['builtin.coder'], depth: 0 },
    })
    return { supervisor, parent, events, session }
  }

  const childContext = (runtime: FakeRuntime, extra: Partial<RunContext> = {}): RunContext => ({
    runtime,
    model,
    systemPrompt: 'child prompt',
    tools: [{ name: 'lookup', description: 'lookup', inputSchema: { type: 'object' } }],
    executeTool: async () => ({ status: 'ok', content: [{ type: 'text', text: 'found' }] }),
    ...extra,
  })

  it('创建子运行、等待结果并回填父运行', async () => {
    const child = new FakeRuntime({
      turns: [
        {
          steps: [
            {
              kind: 'reply',
              text: '{"status":"completed","summary":"all good","output":{"answer":"ok"}}',
              usage: { inputTokens: 10, outputTokens: 5 },
            },
          ],
        },
      ],
    })
    const { supervisor, parent, events, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: { definition: definition(), context: childContext(child), workspace },
      input: delegate({ workspace: 'shared' }),
      parentRemaining: { maxStepsPerTurn: 8, maxTokensPerTurn: 1000 },
      systemPrompt: 'child prompt',
      now: () => 100,
    })
    expect(result).toMatchObject({
      status: 'completed',
      summary: 'all good',
      output: { answer: 'ok' },
      usage: { tokens: 15, steps: 1, durationMs: 0, cost: 0.000105 },
      childRunId: 'run-1',
    })
    expect(supervisor.listChildren('parent')).toHaveLength(1)
    const delegated = events.find((event) => event.type === 'run.delegated')
    expect(delegated).toMatchObject({
      runId: 'parent',
      payload: {
        childRunId: 'run-1',
        agent: { id: 'builtin.reviewer', version: 1 },
        task: 'review the diff',
        workspace: 'shared',
        workspacePath: '/w',
        budget: { maxStepsPerTurn: 4, maxTokensPerTurn: 500 },
      },
    })
    expect(events.find((event) => event.type === 'run.child.completed')).toMatchObject({
      runId: 'parent',
      payload: { childRunId: 'run-1', status: 'completed', summary: 'all good' },
    })
  })

  it('结构不合规时让子运行修正一次', async () => {
    const child = new FakeRuntime({
      turns: [
        { steps: [{ kind: 'reply', text: 'not json' }] },
        { steps: [{ kind: 'reply', text: '{"summary":"fixed"}' }] },
      ],
    })
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: {
        definition: definition(),
        context: childContext(child),
        workspace,
      },
      input: delegate({ brief: { goal: 'g', deliverable: 'd', outputSchema: { type: 'object' } } }),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result.summary).toBe('fixed')
    expect(result.status).toBe('completed')
  })

  it('子运行失败时状态为 failed，并把原文作为摘要', async () => {
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const failing = childContext(new FakeRuntime({ turns: [] }), {
      runtime: new FakeRuntime({
        turns: [{ steps: [{ kind: 'fail', error: { code: 'model.error' }, retryable: false }] }],
      }),
    })
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: { definition: definition(), context: failing, workspace },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result.status).toBe('failed')
    expect(result.summary).toBe('Sub-agent did not finish.')
  })

  it('子运行达到限额时状态为 limit_reached', async () => {
    const child = new FakeRuntime({
      turns: [
        {
          steps: [
            { kind: 'tool', name: 'lookup', input: {} },
            { kind: 'reply', text: '{"summary":"late"}' },
          ],
        },
      ],
    })
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: {
        definition: { ...definition(), limits: { maxStepsPerTurn: 1 } },
        context: childContext(child),
        workspace,
      },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result.status).toBe('limit_reached')
  })

  it('子运行被中止时状态为 aborted，父运行继续', async () => {
    const child = new FakeRuntime({
      turns: [
        {
          steps: [
            {
              kind: 'reply',
              text: '{"summary":"never"}',
              usage: { inputTokens: 1, outputTokens: 1 },
            },
          ],
        },
      ],
      delayMs: 5,
    })
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    let created: { abort(reason?: 'user' | 'shutdown'): Promise<void> } | undefined
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: {
        definition: definition(),
        context: childContext(child),
        workspace,
      },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
      onChildCreated: (handle) => {
        created = handle
        setTimeout(() => void handle.abort('user'), 0)
      },
    })
    expect(created).toBeDefined()
    expect(result.status).toBe('aborted')
    expect(parent.state).not.toBe('failed')
  })

  it('父运行没有剩余预算时状态为 limit_reached 并停止其他子运行（M4-03）', async () => {
    const { supervisor, parent, events, session } = await parentRun(
      new FakeRuntime({ turns: [] }),
      { maxTokensPerTurn: 0 },
    )
    const sibling = await supervisor.createRun({
      sessionId: 's1',
      runId: 'sibling',
      parentRunId: 'parent',
      agent: { id: 'builtin.reviewer', version: 1 },
      workspace,
      mode: 'interactive',
      context: childContext(
        new FakeRuntime({
          delayMs: 30,
          turns: [{ steps: [{ kind: 'reply', text: 'slow' }] }],
        }),
      ),
    })
    const siblingDone = sibling.send({ messageId: 'm2', content: [{ type: 'text', text: 'go' }] })
    const child = new FakeRuntime({
      turns: [
        {
          steps: [
            {
              kind: 'reply',
              text: '{"summary":"done"}',
              usage: { inputTokens: 1, outputTokens: 1 },
            },
          ],
        },
      ],
    })
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: { definition: definition(), context: childContext(child), workspace },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    await siblingDone
    expect(result.status).toBe('limit_reached')
    expect(
      events.filter((event) => event.runId === 'sibling').map((event) => event.type),
    ).toContain('turn.aborted')
    expect(events.find((event) => event.type === 'run.child.completed')).toMatchObject({
      payload: { status: 'limit_reached' },
    })
  })

  it('needs_input 透传问题', async () => {
    const child = new FakeRuntime({
      turns: [
        {
          steps: [
            {
              kind: 'reply',
              text: '{"status":"needs_input","summary":"need info","question":"Which file?"}',
            },
          ],
        },
      ],
    })
    const { supervisor, parent, events, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: { definition: definition(), context: childContext(child), workspace },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
      childRunId: 'child-explicit',
    })
    expect(result).toMatchObject({
      status: 'needs_input',
      question: 'Which file?',
      summary: 'need info',
      childRunId: 'child-explicit',
    })
    expect(events.find((event) => event.type === 'run.child.completed')).toMatchObject({
      payload: { issues: ['Which file?'] },
    })
  })

  it('没有回复时给出说明性摘要', async () => {
    const child = new FakeRuntime({ turns: [{ steps: [{ kind: 'reply', text: '' }] }] })
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: { definition: definition(), context: childContext(child), workspace },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result.summary).toBe('Sub-agent finished without a textual answer.')
  })

  it('纯文本回复时把原文作为摘要', async () => {
    const child = new FakeRuntime({
      turns: [{ steps: [{ kind: 'reply', text: 'plain answer' }] }],
    })
    const { supervisor, parent, events, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: { definition: definition(), context: childContext(child), workspace },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result).toMatchObject({ status: 'completed', summary: 'plain answer' })
    expect(events.find((event) => event.type === 'run.child.completed')).toMatchObject({
      payload: { summary: 'plain answer' },
    })
  })

  it('父运行没有剩余限额信息时不做限额判断', async () => {
    const child = new FakeRuntime({
      turns: [{ steps: [{ kind: 'reply', text: '{"summary":"done"}' }] }],
    })
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const withoutLimits = new Proxy(parent, {
      get: (target, property) => {
        if (property === 'remainingLimits') return undefined
        const value: unknown = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    }) as typeof parent
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent: withoutLimits,
      session,
      target: { definition: definition(), context: childContext(child), workspace },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result.status).toBe('completed')
  })

  it('回填的改动集不合规时按执行失败报错', async () => {
    const child = new FakeRuntime({
      turns: [{ steps: [{ kind: 'reply', text: '{"summary":"done"}' }] }],
    })
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    await expect(
      runDelegation({
        sessionId: 's1',
        supervisor,
        parent,
        session,
        target: { definition: definition(), context: childContext(child), workspace },
        input: delegate(),
        parentRemaining: {},
        systemPrompt: 'child prompt',
        collectChanges: async () => ({
          changeSetId: '',
          files: [],
          merge: 'pending_review',
        }),
      }),
    ).rejects.toMatchObject({
      name: 'ToolError',
      code: 'tool.execution_failed',
      message: 'Delegation produced an invalid result.',
    })
    expect(session.runningChildren).toBe(0)
    expect(supervisor.listChildren('parent')).toHaveLength(1)
  })

  it('子运行创建失败时回滚占位名额（P1-8）', async () => {
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    // 调用方（宿主）在第一次 await 之前已占位
    expect(session.reserve(delegate()).ok).toBe(true)
    expect(session.childrenThisTurn).toBe(1)
    expect(session.runningChildren).toBe(1)
    vi.spyOn(supervisor, 'createRun').mockRejectedValueOnce(new Error('create failed'))
    await expect(
      runDelegation({
        sessionId: 's1',
        supervisor,
        parent,
        session,
        target: {
          definition: definition(),
          context: childContext(new FakeRuntime({ turns: [] })),
          workspace,
        },
        input: delegate(),
        parentRemaining: {},
        systemPrompt: 'child prompt',
      }),
    ).rejects.toThrow('create failed')
    // 失败的尝试不消耗本轮名额，后续委派可以照常占位
    expect(session.childrenThisTurn).toBe(0)
    expect(session.runningChildren).toBe(0)
    expect(session.reserve(delegate()).ok).toBe(true)
  })

  it('占位后正常结束：并行名额在结束时释放（P1-8）', async () => {
    const child = new FakeRuntime({
      turns: [{ steps: [{ kind: 'reply', text: '{"summary":"done"}' }] }],
    })
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    expect(session.reserve(delegate()).ok).toBe(true)
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: { definition: definition(), context: childContext(child), workspace },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result.status).toBe('completed')
    expect(session.runningChildren).toBe(0)
    expect(session.childrenThisTurn).toBe(1)
  })

  it('子运行没有模型单价时不估算费用', async () => {
    const child = new FakeRuntime({
      turns: [{ steps: [{ kind: 'reply', text: '{"summary":"ok"}' }] }],
    })
    const { pricing: _pricing, ...profile } = model.profile
    const { supervisor, parent, session } = await parentRun(new FakeRuntime({ turns: [] }))
    const result = await runDelegation({
      sessionId: 's1',
      supervisor,
      parent,
      session,
      target: {
        definition: definition(),
        context: childContext(child, { model: { ...model, profile } }),
        workspace,
      },
      input: delegate(),
      parentRemaining: {},
      systemPrompt: 'child prompt',
    })
    expect(result.usage.cost).toBeUndefined()
  })
})

function definition() {
  return {
    id: 'builtin.reviewer',
    version: 1,
    source: 'builtin' as const,
    status: 'published' as const,
    name: { 'en-US': 'Reviewer' },
    description: { 'en-US': 'Reviews' },
    instructions: 'Review carefully.',
    model: { mode: 'inherit' as const },
    tools: { allow: ['*'] },
    skills: { allow: [] },
    permissions: 'read-only' as const,
    limits: { maxStepsPerTurn: 5, maxTurnDurationMs: 30_000, maxConsecutiveToolErrors: 3 },
    context: { includeProjectInstructions: true, compaction: 'auto' as const },
    memory: { scopes: [], write: 'never' as const },
    createdAt: 0,
    updatedAt: 0,
    schemaVersion: 1 as const,
  }
}
