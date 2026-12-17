/**
 * 团队模板校验（M7-06，多 Agent 协作 §15）。
 *
 * 与 `validateAgentDefinition` 一样，校验只依赖传入的上下文，不读存储、不连 MCP：
 * - 主控必须存在且启用了委派；
 * - 成员去重、不能包含主控自身，未知 Agent 直接报错；
 * - `review-loop` 的 maker / checker 必须在模板引用的 Agent 里、不能是同一个，且都是只读 Agent；
 * - `pipeline` 的阶段 id 唯一、阶段 Agent 都是只读，`dependsOn` 必须引用同一模板里的阶段并构成 DAG。
 *
 * 问题的 `path` 指向字段，`code` 由界面翻译；已存在的 Agent 但未被主控允许委派只给警告，
 * 因为运行时仍会按主控的实际策略再收敛一次。
 */
import type {
  AgentDefinition,
  AgentTeam,
  TeamDraftFields,
  TeamPipelineStage,
  TeamValidationIssue,
  TeamValidationResult,
} from '@cairn/protocol'
import {
  BUILTIN_CODER_ID,
  BUILTIN_EXPLORER_ID,
  BUILTIN_REVIEWER_ID,
  BUILTIN_TESTER_ID,
} from './agents.js'
import {
  BUILTIN_ACCESSIBILITY_EXPERT_ID,
  BUILTIN_ARCHITECTURE_EXPERT_ID,
  BUILTIN_COMPATIBILITY_EXPERT_ID,
  BUILTIN_EXPERT_IDS,
  BUILTIN_PERFORMANCE_EXPERT_ID,
  BUILTIN_SECURITY_EXPERT_ID,
  BUILTIN_TESTING_EXPERT_ID,
} from './experts.js'
import { resolveDelegationPolicy } from './delegation.js'

/** 校验需要的上下文：按 id 取最新的已发布定义（含内置 Agent）。 */
export interface TeamValidationContext {
  readonly agent: (agentId: string) => AgentDefinition | undefined
}

const hasText = (value: {
  readonly 'zh-CN'?: string | undefined
  readonly 'en-US'?: string | undefined
}): boolean => (value['zh-CN'] ?? '').trim() !== '' || (value['en-US'] ?? '').trim() !== ''

const issue = (
  path: string,
  code: string,
  params?: Record<string, string | number | boolean>,
): TeamValidationIssue => ({ path, code, ...(params === undefined ? {} : { params }) })

/**
 * pipeline 阶段的拓扑顺序（依赖在前）。未知依赖或环返回 `undefined`，
 * 由校验把具体问题记到对应阶段上。
 */
export function teamPipelineOrder(
  stages: readonly TeamPipelineStage[],
): TeamPipelineStage[] | undefined {
  const byId = new Map(stages.map((stage) => [stage.stage, stage]))
  const remaining = new Map(stages.map((stage) => [stage.stage, (stage.dependsOn ?? []).length]))
  const dependents = new Map<string, string[]>()
  for (const stage of stages) {
    for (const dependency of stage.dependsOn ?? []) {
      dependents.set(dependency, [...(dependents.get(dependency) ?? []), stage.stage])
    }
  }
  /* v8 ignore next -- remaining 用同一组 stages 的 id 初始化，get 一定有值 */
  const ready = stages.filter((stage) => (remaining.get(stage.stage) ?? 0) === 0)
  const ordered: TeamPipelineStage[] = []
  while (ready.length > 0) {
    const stage = ready.shift()!
    ordered.push(stage)
    for (const next of dependents.get(stage.stage) ?? []) {
      /* v8 ignore next -- next 是同一组 stages 里的依赖方，remaining 一定有它的计数 */
      const left = (remaining.get(next) ?? 0) - 1
      remaining.set(next, left)
      if (left === 0) {
        const resolved = byId.get(next)
        /* v8 ignore next -- next 一定来自同一组 stages，byId 必能取到 */
        if (resolved) ready.push(resolved)
      }
    }
  }
  return ordered.length === stages.length ? ordered : undefined
}

/** 校验一份团队模板草稿。 */
export function validateAgentTeam(
  team: TeamDraftFields,
  context: TeamValidationContext,
): TeamValidationResult {
  const errors: TeamValidationIssue[] = []
  const warnings: TeamValidationIssue[] = []

  if (!hasText(team.name)) errors.push(issue('name', 'team.name_required'))
  if (!hasText(team.description)) errors.push(issue('description', 'team.description_required'))

  const coordinator = context.agent(team.coordinator)
  if (!coordinator) {
    errors.push(issue('coordinator', 'team.agent_not_found', { agent: team.coordinator }))
  } else if (coordinator.delegation?.enabled !== true) {
    errors.push(issue('coordinator', 'team.coordinator_cannot_delegate'))
  }

  const seen = new Set<string>()
  team.members.forEach((member, index) => {
    if (member === team.coordinator) {
      errors.push(issue(`members.${index}`, 'team.member_is_coordinator'))
    }
    if (seen.has(member)) {
      errors.push(issue(`members.${index}`, 'team.member_duplicate', { agent: member }))
    }
    seen.add(member)
    if (!context.agent(member)) {
      errors.push(issue(`members.${index}`, 'team.agent_not_found', { agent: member }))
    }
  })

  const referenced = new Set([team.coordinator, ...team.members])

  if (team.pattern === 'review-loop') {
    const loop = team.reviewLoop
    if (!loop) {
      errors.push(issue('reviewLoop', 'team.review_loop_required'))
    } else {
      for (const [path, agent] of [
        ['reviewLoop.maker', loop.maker],
        ['reviewLoop.checker', loop.checker],
      ] as const) {
        if (!referenced.has(agent)) {
          errors.push(issue(path, 'team.review_agent_missing', { agent }))
        } else {
          // 运行时只接受只读子 Agent（M7-07）：写入类 maker / checker 会在 review_loop 里被拒绝。
          const definition = context.agent(agent)
          if (definition && definition.permissions !== 'read-only') {
            errors.push(issue(path, 'team.agent_not_read_only', { agent }))
          }
        }
      }
      if (loop.maker === loop.checker) errors.push(issue('reviewLoop', 'team.review_same_agent'))
    }
  }

  if (team.pattern === 'pipeline') {
    const stages = team.pipeline ?? []
    if (stages.length === 0) {
      errors.push(issue('pipeline', 'team.pipeline_required'))
    } else {
      const stageIds = new Set<string>()
      stages.forEach((stage, index) => {
        if (stageIds.has(stage.stage)) {
          errors.push(
            issue(`pipeline.${index}.stage`, 'team.stage_duplicate', { stage: stage.stage }),
          )
        }
        stageIds.add(stage.stage)
        if (!context.agent(stage.agent)) {
          errors.push(
            issue(`pipeline.${index}.agent`, 'team.agent_not_found', { agent: stage.agent }),
          )
        } else if (context.agent(stage.agent)!.permissions !== 'read-only') {
          // 运行时只接受只读阶段 Agent（M7-08）：写入类阶段会在 run_pipeline 里被拒绝。
          errors.push(
            issue(`pipeline.${index}.agent`, 'team.agent_not_read_only', { agent: stage.agent }),
          )
        }
        for (const dependency of stage.dependsOn ?? []) {
          if (dependency === stage.stage) {
            errors.push(
              issue(`pipeline.${index}.dependsOn`, 'team.stage_dependency_self', {
                stage: stage.stage,
              }),
            )
          } else if (!stages.some((candidate) => candidate.stage === dependency)) {
            errors.push(
              issue(`pipeline.${index}.dependsOn`, 'team.stage_dependency_unknown', {
                stage: stage.stage,
                dependsOn: dependency,
              }),
            )
          }
        }
      })
      if (teamPipelineOrder(stages) === undefined) {
        errors.push(issue('pipeline', 'team.stage_cycle'))
      }
    }
  }

  if (team.pattern === 'delegate') {
    if (team.pipeline !== undefined && team.pipeline.length > 0) {
      warnings.push(issue('pipeline', 'team.pattern_ignores_pipeline'))
    }
    if (team.reviewLoop !== undefined) {
      warnings.push(issue('reviewLoop', 'team.pattern_ignores_review_loop'))
    }
  }

  const allowed = team.delegation?.allowedAgents
  if (allowed !== undefined) {
    allowed.forEach((agent, index) => {
      if (!context.agent(agent)) {
        errors.push(issue(`delegation.allowedAgents.${index}`, 'team.agent_not_found', { agent }))
      }
    })
    for (const member of new Set(team.members)) {
      if (!allowed.includes(member)) {
        warnings.push(
          issue('delegation.allowedAgents', 'team.member_not_allowed', { agent: member }),
        )
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings }
}

/** 团队模板给模型的协作说明（M7-09）：接到主控 Agent 的指令后面。 */
export function teamBrief(team: TeamDraftFields): string {
  const name = team.name['zh-CN']?.trim() || team.name['en-US']?.trim() || ''
  const lines = [`# Team${name === '' ? '' : `: ${name}`}`, `Pattern: ${team.pattern}`]
  lines.push(`Members: ${team.members.length === 0 ? '(none)' : team.members.join(', ')}`)
  if (team.pattern === 'review-loop' && team.reviewLoop !== undefined) {
    const { maker, checker, maxRounds } = team.reviewLoop
    lines.push(`Review loop: maker=${maker}, checker=${checker}, maxRounds=${maxRounds}`)
    lines.push('Use the review_loop tool to run maker -> checker rounds.')
  }
  if (team.pattern === 'pipeline' && team.pipeline !== undefined) {
    const stages = team.pipeline.map((stage) => {
      const dependsOn = stage.dependsOn ?? []
      return dependsOn.length === 0
        ? `${stage.stage}(${stage.agent})`
        : `${stage.stage}(${stage.agent} after ${dependsOn.join('+')})`
    })
    lines.push(`Pipeline: ${stages.join(' -> ')}`)
    lines.push('Use the run_pipeline tool to execute the stages above.')
  }
  if (team.pattern === 'delegate') {
    if (isExpertTeam(team)) {
      lines.push(
        'This is an expert panel: the members above are read-only domain experts; you own routing, verification, synthesis, and any edits.',
        'Convene the panel only when the question spans multiple domains or the conclusion is risky; handle small single-point changes yourself.',
        'In one step, send each relevant expert an independent brief (question, relevant files, constraints, deliverable) so they run in parallel; never send the same brief to several experts.',
        'After the experts return, verify their key claims (files and lines) against the code yourself, then answer with three parts: consensus, disagreements with your trade-off rationale, and uncovered risks.',
        'Make changes yourself after synthesizing; do not adopt a single expert view as the final answer without cross-checking.',
      )
    } else {
      lines.push(
        'Use the delegate tool to hand independent specialist work to the members above ' +
          '(exploration, review, tests, or parallel sub-tasks) instead of doing it all in the coordinator turn; ' +
          'keep small or tightly coupled edits yourself.',
      )
    }
  }
  return lines.join('\n')
}

const EXPERT_AGENT_IDS: ReadonlySet<string> = new Set(BUILTIN_EXPERT_IDS)

/** 专家团模板（§20.3）：delegate 模式且成员全是内置领域专家。副本与自选专家同样适用。 */
export const isExpertTeam = (team: Pick<TeamDraftFields, 'pattern' | 'members'>): boolean =>
  team.pattern === 'delegate' &&
  team.members.length >= 2 &&
  team.members.every((member) => EXPERT_AGENT_IDS.has(member))

/**
 * 选用团队模板（M7-09）：把模板的委派覆盖与协作说明并进主控 Agent 的定义。
 * 只影响这一次运行使用的定义，不改写 Agent 本身；模板里省略的策略字段沿用主控的设置。
 * 协作说明（含 `delegate` / `run_pipeline` / `review_loop`）只给主控：成员 Agent 若误拿到
 * 这些指令，会去调用自己没有的编排工具。
 */
export function applyTeamToAgentDefinition(
  definition: AgentDefinition,
  team: TeamDraftFields,
): AgentDefinition {
  if (definition.id !== team.coordinator) return definition
  // 模板的 `delegation` 是部分覆盖；显式去掉 `undefined`，让省略的字段沿用主控的设置。
  const overrides = Object.fromEntries(
    Object.entries(team.delegation ?? {}).filter(([, value]) => value !== undefined),
  )
  const policy = resolveDelegationPolicy({ ...definition.delegation, ...overrides })
  // 未显式覆写 allowedAgents 时，把团队成员与编排角色自动纳入可委派名单，避免自定义成员运行时被拒。
  const allowedAgents =
    team.delegation?.allowedAgents !== undefined
      ? policy.allowedAgents
      : [
          ...new Set([
            ...policy.allowedAgents,
            ...team.members,
            ...(team.reviewLoop ? [team.reviewLoop.maker, team.reviewLoop.checker] : []),
            ...(team.pipeline ? team.pipeline.map((stage) => stage.agent) : []),
          ]),
        ].filter((id) => id !== team.coordinator)
  // 团队会话要求主控可委派；模板的 `delegation` 仍是部分覆盖，省略字段沿用主控策略。
  const delegation = { ...policy, allowedAgents, enabled: true }
  const brief = teamBrief(team)
  const instructions = definition.instructions.trim()
  return {
    ...definition,
    delegation,
    instructions: instructions === '' ? brief : `${instructions}\n\n${brief}`,
  }
}

/** 内置团队模板（M7-09 补充）：与内置 Agent 一样由代码提供、只读，版本随应用。 */
export const BUILTIN_TEAM_REVIEW_LOOP_ID = 'builtin.team-review-loop'
export const BUILTIN_TEAM_EXPLORE_BUILD_ID = 'builtin.team-explore-build'
export const BUILTIN_TEAM_PIPELINE_ID = 'builtin.team-pipeline'
export const BUILTIN_TEAM_EXPERTS_ID = 'builtin.team-experts'
export const BUILTIN_TEAM_RELEASE_EXPERTS_ID = 'builtin.team-experts-release'
export const BUILTIN_TEAM_REFACTOR_EXPERTS_ID = 'builtin.team-experts-refactor'
export const BUILTIN_TEAM_UI_EXPERTS_ID = 'builtin.team-experts-ui'

export const TEAM_REVIEW_LOOP_ID = 'team-review-loop'
export const TEAM_EXPLORE_BUILD_ID = 'team-explore-build'
export const TEAM_PIPELINE_ID = 'team-pipeline'

const builtinTeamVersion = { version: 1, createdAt: 0, updatedAt: 0, schemaVersion: 1 } as const

/**
 * 内置模板只引用内置 Agent，任何安装上都能直接选用（不再依赖插件）。
 * 覆盖三种协作模式与专家团用法，方便用户第一次打开就有可用的范例。
 */
export const BUILTIN_TEAMS: readonly AgentTeam[] = [
  {
    ...builtinTeamVersion,
    id: BUILTIN_TEAM_REVIEW_LOOP_ID,
    name: { 'zh-CN': '代码审查小组', 'en-US': 'Code review pair' },
    description: {
      'zh-CN':
        '主控自己动手实现；探索员只读定位改动并起草审查意见，审查员核对并按严重程度给出结论；未通过就返工，最多两轮。',
      'en-US':
        'The coordinator implements while an explorer drafts a read-only review and a reviewer verifies it with a verdict; failing verdicts trigger a rework round, up to two rounds.',
    },
    coordinator: BUILTIN_CODER_ID,
    members: [BUILTIN_EXPLORER_ID, BUILTIN_REVIEWER_ID],
    pattern: 'review-loop',
    reviewLoop: {
      // maker 与 checker 都必须是只读 Agent（M7-07）：实现由主控自己完成。
      maker: BUILTIN_EXPLORER_ID,
      checker: BUILTIN_REVIEWER_ID,
      maxRounds: 2,
    },
  },
  {
    ...builtinTeamVersion,
    id: BUILTIN_TEAM_EXPLORE_BUILD_ID,
    name: { 'zh-CN': '探索与实现', 'en-US': 'Explore and build' },
    description: {
      'zh-CN': '主控先让探索员定位代码与依赖，再自己动手修改；需要时把补测试交给测试员。',
      'en-US':
        'The coordinator has an explorer locate the relevant code and dependencies first, then makes the changes, and hands test work to the tester when needed.',
    },
    coordinator: BUILTIN_CODER_ID,
    members: [BUILTIN_EXPLORER_ID, BUILTIN_TESTER_ID],
    pattern: 'delegate',
  },
  {
    ...builtinTeamVersion,
    id: BUILTIN_TEAM_EXPERTS_ID,
    name: { 'zh-CN': '通用专家团', 'en-US': 'General expert panel' },
    description: {
      'zh-CN':
        '主控按问题召集安全、性能、可访问性与兼容性专家并行会诊，核对各自结论后给出共识、分歧与未覆盖风险，再自己动手修改。',
      'en-US':
        'The coordinator convenes read-only security, performance, accessibility, and compatibility experts, verifies their findings, and reports consensus, disagreements, and uncovered risks before editing.',
    },
    coordinator: BUILTIN_CODER_ID,
    members: [
      BUILTIN_SECURITY_EXPERT_ID,
      BUILTIN_PERFORMANCE_EXPERT_ID,
      BUILTIN_ACCESSIBILITY_EXPERT_ID,
      BUILTIN_COMPATIBILITY_EXPERT_ID,
    ],
    pattern: 'delegate',
    delegation: { maxParallel: 3 },
  },
  {
    ...builtinTeamVersion,
    id: BUILTIN_TEAM_RELEASE_EXPERTS_ID,
    name: { 'zh-CN': '发布前体检专家团', 'en-US': 'Pre-release checkup panel' },
    description: {
      'zh-CN':
        '发布前召集安全、性能与兼容性专家并行体检，核对风险后给出共识、分歧与未覆盖风险，适合合并或发版前的最后确认。',
      'en-US':
        'Runs a parallel pre-release check with security, performance, and compatibility experts, then summarizes consensus, disagreements, and uncovered risks before merging or shipping.',
    },
    coordinator: BUILTIN_CODER_ID,
    members: [
      BUILTIN_SECURITY_EXPERT_ID,
      BUILTIN_PERFORMANCE_EXPERT_ID,
      BUILTIN_COMPATIBILITY_EXPERT_ID,
    ],
    pattern: 'delegate',
    delegation: { maxParallel: 3 },
  },
  {
    ...builtinTeamVersion,
    id: BUILTIN_TEAM_REFACTOR_EXPERTS_ID,
    name: { 'zh-CN': '重构评审专家团', 'en-US': 'Refactor review panel' },
    description: {
      'zh-CN':
        '重构或拆分模块前召集架构、测试策略与兼容性专家，并行核对模块边界、回归风险与迁移影响后统一汇总。',
      'en-US':
        'Convenes architecture, test strategy, and compatibility experts before a refactor to assess module boundaries, regression risk, and migration impact.',
    },
    coordinator: BUILTIN_CODER_ID,
    members: [
      BUILTIN_ARCHITECTURE_EXPERT_ID,
      BUILTIN_TESTING_EXPERT_ID,
      BUILTIN_COMPATIBILITY_EXPERT_ID,
    ],
    pattern: 'delegate',
    delegation: { maxParallel: 3 },
  },
  {
    ...builtinTeamVersion,
    id: BUILTIN_TEAM_UI_EXPERTS_ID,
    name: { 'zh-CN': '界面体验专家团', 'en-US': 'UI experience panel' },
    description: {
      'zh-CN':
        '界面改动后召集可访问性、性能与兼容性专家并行检查键盘与焦点、渲染开销及平台差异，再汇总需要处理的问题。',
      'en-US':
        'Reviews UI changes in parallel with accessibility, performance, and compatibility experts covering keyboard and focus, rendering cost, and platform differences.',
    },
    coordinator: BUILTIN_CODER_ID,
    members: [
      BUILTIN_ACCESSIBILITY_EXPERT_ID,
      BUILTIN_PERFORMANCE_EXPERT_ID,
      BUILTIN_COMPATIBILITY_EXPERT_ID,
    ],
    pattern: 'delegate',
    delegation: { maxParallel: 3 },
  },
  {
    ...builtinTeamVersion,
    id: BUILTIN_TEAM_PIPELINE_ID,
    name: { 'zh-CN': '只读分析流水线', 'en-US': 'Read-only analysis pipeline' },
    description: {
      'zh-CN': '按只读定位、只读审查两个阶段依次执行，前后依赖固定，适合改动分析与代码评审。',
      'en-US':
        'Runs read-only exploration then read-only review as fixed dependent stages, suited to change analysis and code review.',
    },
    coordinator: BUILTIN_CODER_ID,
    members: [BUILTIN_EXPLORER_ID, BUILTIN_REVIEWER_ID],
    pattern: 'pipeline',
    pipeline: [
      // 阶段 Agent 都必须是只读（M7-08）；需要写入的阶段用普通委派（mergeReview 会审阅改动）。
      { stage: 'explore', agent: BUILTIN_EXPLORER_ID },
      { stage: 'review', agent: BUILTIN_REVIEWER_ID, dependsOn: ['explore'] },
    ],
  },
]
