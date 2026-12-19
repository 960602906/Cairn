/**
 * 团队编排工具（review_loop / run_pipeline）：从委派模块拆出，减少单文件体积。
 *
 * 所需状态由 `TeamToolsContext` 注入；工具只在对应团队模板里登记。
 */
import type { DelegationSession } from '@cairn/core'
import {
  DelegationErrorCode,
  encodeDelegateSummaryForUi,
  REVIEW_LOOP_DEFAULT_MAX_ROUNDS,
  ReviewLoopInput,
  RunPipelineInput,
  REVIEW_VERDICT_SCHEMA,
  runReviewLoop,
  runTeamPipeline,
  ToolError,
  ToolErrorCode,
  validatePipelineStages,
  type AgentRunHandle,
  type JsonSchema,
  type ToolRegistry,
} from '@cairn/core'
import type { DelegateInput } from '@cairn/protocol'
import {
  type DelegateStatus,
  type DelegateChanges,
  DELEGATE_SUMMARY_MAX_CHARS,
  DELEGATE_TASK_MAX_CHARS,
  TASK_BRIEF_CONTEXT_MAX_CHARS,
  EventTypes,
} from '@cairn/protocol'
import type { DelegatedTarget } from './host-delegation-tools.js'

export interface DelegatedChildResult {
  readonly status: DelegateStatus
  readonly summary: string
  readonly childRunId: string
  readonly output?: unknown
  readonly changes?: DelegateChanges | undefined
}

export interface TeamToolsContext {
  readonly target: ToolRegistry
  readonly loopSpec: { name: string; description: string; inputSchema: unknown } | undefined
  readonly pipelineSpec: { name: string; description: string; inputSchema: unknown } | undefined
  readonly policy: {
    readonly allowedAgents: readonly string[]
    readonly maxChildrenPerTurn: number
    readonly maxParallel: number
    readonly mergeReview?: string
  }
  readonly handleRef: { current?: AgentRunHandle }
  readonly delegationSession: (parent: AgentRunHandle) => DelegationSession
  readonly resolveDelegationTarget: (agentId: string) => Promise<DelegatedTarget>
  readonly runDelegatedChild: (
    parent: AgentRunHandle,
    owner: DelegationSession,
    input: DelegateInput,
    resolvedTarget?: DelegatedTarget,
  ) => Promise<DelegatedChildResult>
  readonly createId: () => string
}

export function registerTeamTools(ctx: TeamToolsContext): void {
  const {
    target,
    loopSpec,
    pipelineSpec,
    policy,
    handleRef,
    delegationSession,
    resolveDelegationTarget,
    runDelegatedChild,
    createId,
  } = ctx

  const invalidInput = (
    label: string,
    error: { issues: { path: PropertyKey[]; message: string }[] },
  ) =>
    new ToolError(
      ToolErrorCode.InvalidInput,
      `Invalid ${label} input: ${error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
    )

  if (loopSpec) {
    target.register({
      name: loopSpec.name,
      description: loopSpec.description,
      inputSchema: loopSpec.inputSchema as JsonSchema,
      category: 'delegate',
      source: { kind: 'builtin' },
      trust: 'builtin',
      // 每轮串行执行，父运行在等子运行时不会再并发发起下一轮。
      parallel: false,
      async execute(raw) {
        const parsed = ReviewLoopInput.safeParse(raw)
        if (!parsed.success) throw invalidInput('review_loop', parsed.error)
        const input = parsed.data
        const parent = handleRef.current
        if (!parent) {
          throw new ToolError(ToolErrorCode.ExecutionFailed, 'Delegation is not ready yet.')
        }
        if (input.maker === input.checker) {
          throw new ToolError(
            'review.same_agent',
            'The maker and checker must be different agents.',
          )
        }
        for (const agentId of [input.maker, input.checker]) {
          if (!policy.allowedAgents.includes(agentId)) {
            throw new ToolError(DelegationErrorCode.AgentNotAllowed, agentId, {
              agent: agentId,
            })
          }
        }
        const makerTarget = await resolveDelegationTarget(input.maker)
        const checkerTarget = await resolveDelegationTarget(input.checker)
        for (const [role, resolved] of [
          ['maker', makerTarget],
          ['checker', checkerTarget],
        ] as const) {
          if (resolved.definition.permissions !== 'read-only') {
            throw new ToolError(
              'review.read_only_required',
              `The ${role} agent must be read-only: ${resolved.definition.id}`,
              { agent: resolved.definition.id, role },
            )
          }
        }

        const owner = delegationSession(parent)
        // 每轮两个子运行；按本轮剩余名额收缩轮次，避免中途被每轮上限截断。
        const roundsLeft = Math.floor((policy.maxChildrenPerTurn - owner.childrenThisTurn) / 2)
        if (roundsLeft < 1) {
          throw new ToolError(
            DelegationErrorCode.ChildrenPerTurnExceeded,
            DelegationErrorCode.ChildrenPerTurnExceeded,
            {
              children: owner.childrenThisTurn,
              maxChildrenPerTurn: policy.maxChildrenPerTurn,
            },
          )
        }
        const maxRounds = Math.min(input.maxRounds ?? REVIEW_LOOP_DEFAULT_MAX_ROUNDS, roundsLeft)

        const contextWith = (...parts: (string | undefined)[]): string | undefined => {
          const text = parts.filter((part): part is string => !!part).join('\n\n')
          return text === '' ? undefined : text.slice(0, TASK_BRIEF_CONTEXT_MAX_CHARS)
        }
        const reviewId = createId()
        let emittedRounds = 0
        const result = await (async () => {
          try {
            return await runReviewLoop({
              maxRounds,
              runMaker: async ({ round, feedback }) => {
                const briefContext = contextWith(
                  input.context,
                  feedback === undefined
                    ? undefined
                    : `Reviewer feedback from the previous round:\n${feedback}`,
                )
                const child = await runDelegatedChild(
                  parent,
                  owner,
                  {
                    agent: input.maker,
                    task: `Round ${round} draft: ${input.goal}`.slice(0, DELEGATE_TASK_MAX_CHARS),
                    brief: {
                      goal: input.goal,
                      deliverable:
                        input.deliverable ?? 'A complete result that satisfies the goal.',
                      ...(briefContext === undefined ? {} : { context: briefContext }),
                      ...(input.files === undefined ? {} : { files: [...input.files] }),
                    },
                  },
                  makerTarget,
                )
                return {
                  status: child.status,
                  summary: child.summary,
                  runId: child.childRunId,
                }
              },
              runChecker: async ({ round, makerSummary }) => {
                const briefContext = contextWith(
                  input.context,
                  `Maker result for round ${round}:\n${makerSummary}`,
                )
                const child = await runDelegatedChild(
                  parent,
                  owner,
                  {
                    agent: input.checker,
                    task: `Round ${round} review: ${input.goal}`.slice(0, DELEGATE_TASK_MAX_CHARS),
                    brief: {
                      goal: `Review whether the maker result satisfies this goal:\n${input.goal}`,
                      deliverable:
                        'A verdict in "output" that matches the output schema below: "pass" only if the result fully satisfies the goal, otherwise "revise" with concrete feedback.',
                      outputSchema: { ...REVIEW_VERDICT_SCHEMA },
                      ...(briefContext === undefined ? {} : { context: briefContext }),
                      ...(input.files === undefined ? {} : { files: [...input.files] }),
                    },
                  },
                  checkerTarget,
                )
                const output = child.output as
                  { readonly verdict?: unknown; readonly feedback?: unknown } | undefined
                const feedback =
                  typeof output?.feedback === 'string'
                    ? output.feedback.slice(0, DELEGATE_SUMMARY_MAX_CHARS)
                    : undefined
                return {
                  status: child.status,
                  summary: child.summary,
                  runId: child.childRunId,
                  verdict: output?.verdict === 'pass' ? ('pass' as const) : ('revise' as const),
                  ...(feedback === undefined ? {} : { feedback }),
                }
              },
              onRound: (roundResult) => {
                emittedRounds += 1
                parent.emitEvent(EventTypes.TEAM_REVIEW_ROUND, {
                  reviewId,
                  round: roundResult.round,
                  makerRunId: roundResult.makerRunId,
                  checkerRunId: roundResult.checkerRunId,
                  verdict: roundResult.verdict,
                  ...(roundResult.feedback === undefined ? {} : { feedback: roundResult.feedback }),
                })
              },
            })
          } catch (error) {
            // 循环被硬错误打断（校验、预算、主进程失败）：留下可展示的结局再抛给模型。
            parent.emitEvent(EventTypes.TEAM_REVIEW_COMPLETED, {
              reviewId,
              status: 'failed',
              rounds: emittedRounds,
              summary:
                error instanceof Error ? error.message.slice(0, 4_000) : 'Review loop failed.',
            })
            throw error
          }
        })()

        parent.emitEvent(EventTypes.TEAM_REVIEW_COMPLETED, {
          reviewId,
          status: result.outcome,
          rounds: result.rounds.length,
          ...(result.summary === ''
            ? {}
            : { summary: result.summary.slice(0, DELEGATE_SUMMARY_MAX_CHARS) }),
        })
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                status: result.outcome,
                rounds: result.rounds.length,
                summary: result.summary,
              }),
            },
          ],
        }
      },
    })
  }

  if (!pipelineSpec) return
  target.register({
    name: pipelineSpec.name,
    description: pipelineSpec.description,
    inputSchema: pipelineSpec.inputSchema as JsonSchema,
    category: 'delegate',
    source: { kind: 'builtin' },
    trust: 'builtin',
    // 阶段之间按依赖分波并发，工具本身不能被模型并行重复调用。
    parallel: false,
    async execute(raw) {
      const parsed = RunPipelineInput.safeParse(raw)
      if (!parsed.success) throw invalidInput('run_pipeline', parsed.error)
      const input = parsed.data
      const parent = handleRef.current
      if (!parent) {
        throw new ToolError(ToolErrorCode.ExecutionFailed, 'Delegation is not ready yet.')
      }
      const problem = validatePipelineStages(input.stages)
      if (problem !== undefined) throw new ToolError(ToolErrorCode.InvalidInput, problem)
      const agentIds = [...new Set(input.stages.map((stage) => stage.agent))]
      for (const agentId of agentIds) {
        if (!policy.allowedAgents.includes(agentId)) {
          throw new ToolError(DelegationErrorCode.AgentNotAllowed, agentId, { agent: agentId })
        }
      }
      const resolvedAgents = new Map<string, DelegatedTarget>()
      for (const agentId of agentIds) {
        resolvedAgents.set(agentId, await resolveDelegationTarget(agentId))
      }
      for (const resolved of resolvedAgents.values()) {
        if (resolved.definition.permissions !== 'read-only') {
          throw new ToolError(
            'review.read_only_required',
            `The pipeline agent must be read-only: ${resolved.definition.id}`,
            { agent: resolved.definition.id, role: 'pipeline' },
          )
        }
      }
      const owner = delegationSession(parent)
      const slots = policy.maxChildrenPerTurn - owner.childrenThisTurn
      if (slots < input.stages.length) {
        throw new ToolError(
          DelegationErrorCode.ChildrenPerTurnExceeded,
          DelegationErrorCode.ChildrenPerTurnExceeded,
          {
            children: owner.childrenThisTurn + input.stages.length,
            maxChildrenPerTurn: policy.maxChildrenPerTurn,
          },
        )
      }

      const pipelineId = createId()
      const emitted: string[] = []
      const stageContext = (...parts: (string | undefined)[]): string | undefined => {
        const text = parts.filter((part): part is string => !!part).join('\n\n')
        return text === '' ? undefined : text.slice(0, TASK_BRIEF_CONTEXT_MAX_CHARS)
      }
      let result
      try {
        result = await runTeamPipeline({
          stages: input.stages.map((stage) => ({
            stage: stage.stage,
            agent: stage.agent,
            ...(stage.dependsOn === undefined ? {} : { dependsOn: [...stage.dependsOn] }),
          })),
          maxParallel: Math.min(
            input.maxParallel ?? policy.maxParallel,
            policy.maxParallel,
            input.stages.length,
          ),
          runStage: async ({ stage, upstream }) => {
            const definition = input.stages.find((item) => item.stage === stage.stage)!
            const goal = definition.goal ?? input.goal
            const briefContext = stageContext(
              `Stage ${stage.stage}`,
              input.context,
              ...upstream.map((item) => `Stage ${item.stage} result:\n${item.summary}`),
            )
            const child = await runDelegatedChild(
              parent,
              owner,
              {
                agent: stage.agent,
                task: `Stage ${stage.stage}: ${goal}`.slice(0, DELEGATE_TASK_MAX_CHARS),
                brief: {
                  goal,
                  deliverable:
                    definition.deliverable ?? 'A complete result for this pipeline stage.',
                  ...(briefContext === undefined ? {} : { context: briefContext }),
                  ...(input.files === undefined ? {} : { files: [...input.files] }),
                },
              },
              resolvedAgents.get(stage.agent),
            )
            return {
              stage: stage.stage,
              runId: child.childRunId,
              status: child.status,
              // 有 output 时写成可解析信封，PipelineCard 才能出「在侧栏查看」。
              summary: encodeDelegateSummaryForUi(child),
            }
          },
          onStage: (outcome) => {
            emitted.push(outcome.stage)
            parent.emitEvent(EventTypes.TEAM_PIPELINE_STAGE, {
              pipelineId,
              stage: outcome.stage,
              agentRunId: outcome.runId,
              status: outcome.status,
              summary: outcome.summary.slice(0, 4_000),
            })
          },
          stopped: () =>
            parent.state === 'aborting' ||
            parent.state === 'failed' ||
            parent.state === 'interrupted' ||
            parent.state === 'disposed',
        })
      } catch (error) {
        // 阶段被硬错误打断（校验、预算、主进程失败）：留下可展示的结局再抛给模型。
        parent.emitEvent(EventTypes.TEAM_PIPELINE_COMPLETED, {
          pipelineId,
          status: 'failed',
          stages: emitted.length,
          skipped: [],
          summary: error instanceof Error ? error.message.slice(0, 4_000) : 'Pipeline failed.',
        })
        throw error
      }

      parent.emitEvent(EventTypes.TEAM_PIPELINE_COMPLETED, {
        pipelineId,
        status: result.status,
        stages: result.stages.length,
        skipped: [...result.skipped],
        summary: result.summary.slice(0, 4_000),
      })
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: result.status,
              stages: result.stages.map((item) => ({
                stage: item.stage,
                status: item.status,
                summary: item.summary,
              })),
              skipped: result.skipped,
              summary: result.summary,
            }),
          },
        ],
      }
    },
  })
}
