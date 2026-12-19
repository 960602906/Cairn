/**
 * 计划模式（M3-05，Runtime §25.1，ADR-0028）。
 *
 * - 计划这一轮的有效权限收紧为只读：写、执行、网络一律拒绝，规则里的 allow 也不能放开；
 * - 这一轮多一个 `propose_plan`，调用成功后结束本轮；
 * - 批准之后的正常轮次多一个 `update_plan_step`，用步骤 id 更新进度，说明写在事件的 `note` 上；
 * - 执行期间用户改任务时，模型用 `revise_plan_steps` 提交完整的新步骤列表，界面实时刷新。
 */
import { PlanDocument as PlanDocumentSchema, EventTypes } from '@cairn/protocol'
import type { PlanDocument } from '@cairn/protocol'
import { isArtifactWriteRequest, type PermissionGuard } from './permissions.js'
import { ToolError, ToolErrorCode, type ToolDefinition, type ToolRegistry } from './tools.js'
import type { RuntimeToolEffect } from './runtime.js'
import { formatZodIssues } from './zod-issues.js'

export const PROPOSE_PLAN_TOOL = 'propose_plan'
export const UPDATE_PLAN_STEP_TOOL = 'update_plan_step'
export const REVISE_PLAN_STEPS_TOOL = 'revise_plan_steps'

export const PlanErrorCode = {
  NotPending: 'plan.not_pending',
  UnknownStep: 'plan.unknown_step',
  NoActivePlan: 'plan.no_active_plan',
} as const

export const PlanModeReasonCode = 'permission.plan_mode'

export const PLAN_MODE_DENY_REASON =
  'Plan mode is read-only. You can read the project, but writing files, running commands, and using the network are not allowed until the user approves a plan.'

const CHANGING = new Set(['write', 'execute', 'network'])

/** 计划模式这一轮的强制拦截。`active` 为 false 时不拦截。 */
export function planModeGuard(active: () => boolean): PermissionGuard {
  return (request) => {
    if (!active() || !CHANGING.has(request.definition.category)) return undefined
    if (isArtifactWriteRequest(request)) return undefined
    return {
      effect: 'deny',
      reasonCode: PlanModeReasonCode,
      reason: PLAN_MODE_DENY_REASON,
    }
  }
}

/** 这一步工具要不要交给模型。其他工具始终可见。 */
export function planToolVisible(
  name: string,
  mode: 'normal' | 'plan',
  hasActivePlan: boolean,
): boolean {
  if (name === PROPOSE_PLAN_TOOL) return mode === 'plan'
  if (name === UPDATE_PLAN_STEP_TOOL || name === REVISE_PLAN_STEPS_TOOL)
    return mode === 'normal' && hasActivePlan
  return true
}

export const PLAN_MODE_INSTRUCTIONS = `# Plan mode
This turn is plan mode. It is read-only: do not edit files, run commands, or use the network. Read the project, then call propose_plan exactly once.

Before proposing:
- Read enough of the relevant code to name the real files and the approach; do not plan from guesses.
- If a decision you cannot resolve from the project would change the plan, ask the user first (with ask_user when it is available). Otherwise choose the most reasonable option and list the assumption under risks.

propose_plan arguments:
- goal: what the user wants done
- files: project paths you expect to read or change
- steps: ordered steps, each with an id (letters, digits, "_" or "-", starting with a letter) and a short title. Usually 3-8 steps; each step should be a concrete unit of work whose result can be checked.
- risks: what could go wrong and the assumptions you made, or an empty string
- verification: the commands or checks that will show the result works
- markdown: the same plan as Markdown, in the user's language, for them to read

After propose_plan returns, stop. Do not continue working in this turn.`

/** 批准之后追加的说明：按步骤做，并用工具报进度。 */
export function executionPlanInstructions(plan: {
  readonly goal: string
  readonly listId?: string
  readonly steps: readonly { readonly id: string; readonly title: string }[]
}): string {
  const steps = plan.steps
    .map((step, index) => `${index + 1}. ${step.id}: ${step.title}`)
    .join('\n')
  const tracking = plan.listId
    ? [
        `- Progress is tracked in task list "${plan.listId}", which the user watches live. Before you start each step, mark it in_progress with update_task_item (listId "${plan.listId}", that step's item id); right after you finish or skip it, mark it done or skipped.`,
        '- Work one step at a time in the listed order, never leave a step in_progress while you work on another, and never batch the updates at the end of the work.',
        '- If the user changes the task while you work, call revise_task_items with the complete new item list before continuing (or revise_plan_steps); keep ids for retained steps so their progress survives, omit removed steps, and give added steps new ids.',
      ]
    : [
        '- Progress is shown to the user live. Mark the first step in_progress with update_plan_step before you start it; as you finish or skip each step, mark it done or skipped immediately, then mark the next one in_progress before starting it.',
        '- Work one step at a time in the listed order, never leave a step in_progress while you work on another, and never batch the updates at the end of the work.',
        '- If the user changes the task while you work, call revise_plan_steps with the complete new step list before continuing; keep ids for retained steps so their progress survives, omit removed steps, and give added steps new ids.',
      ]
  return `# Approved plan
The user approved this plan. Carry it out now — do not stop after presenting or acknowledging it. Use your available tools to execute the steps.
${tracking.join('\n')}
- If you must deviate, keep going and pass a short note explaining why. A note does not block the work.
- Finish with the verification the plan describes and report its result.

Goal: ${plan.goal}
Steps:
${steps}`
}

/** 用结构化字段拼一份给模型和界面看的正文。 */
export function renderPlan(content: PlanDocument): string {
  const files =
    content.files.length > 0 ? content.files.map((file) => `- ${file}`).join('\n') : '- (none)'
  const steps = content.steps.map((step, index) => `${index + 1}. ${step.title}`).join('\n')
  return [
    content.goal,
    '',
    'Files:',
    files,
    '',
    'Steps:',
    steps,
    '',
    'Risks:',
    content.risks.trim() || '(none)',
    '',
    'Verification:',
    content.verification.trim() || '(none)',
  ].join('\n')
}

/** 用户改过的步骤标题。未知 id 原样留下，由调用方决定是否拒绝。 */
export function applyStepTitles(
  content: PlanDocument,
  edits: readonly { readonly id: string; readonly title: string }[] | undefined,
): PlanDocument {
  if (!edits || edits.length === 0) return content
  const titles = new Map(edits.map((edit) => [edit.id, edit.title]))
  return {
    ...content,
    steps: content.steps.map((step) => {
      const title = titles.get(step.id)
      return title === undefined ? step : { ...step, title }
    }),
  }
}

/**
 * 批准后发给模型的用户消息。改过步骤就按结构化字段重写，否则用 Markdown 原文。
 * 指令用英文（与系统提示词一致），避免把模型的回复语言带偏；界面按 `origin: 'plan'` 隐藏这条消息。
 */
export function approvedPlanMessage(original: PlanDocument, approved: PlanDocument): string {
  const edited = original.steps.some((step, index) => step.title !== approved.steps[index]?.title)
  const markdown = approved.markdown.trim()
  const body = !edited && markdown !== '' ? markdown : renderPlan(approved)
  const firstStepId = approved.steps[0]!.id
  const directive =
    `The user approved this plan. Start executing it now. First call update_plan_step to mark step "${firstStepId}" in_progress, then work through the steps in order. ` +
    'Mark each step done or skipped as soon as you finish it, before starting the next one; do not save the updates for the end, and do not stop to wait for confirmation. ' +
    "Keep replying in the user's language."
  return `${directive}\n\n${body}`
}

const PROPOSE_SCHEMA = {
  type: 'object',
  properties: {
    goal: { type: 'string', minLength: 1, description: 'What the user wants done.' },
    files: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
      description: 'Project paths this plan expects to read or change.',
    },
    steps: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, description: 'Stable id, starting with a letter.' },
          title: { type: 'string', minLength: 1, description: 'What this step does.' },
        },
        required: ['id', 'title'],
        additionalProperties: false,
      },
    },
    risks: { type: 'string', description: 'What could go wrong. Empty string if none.' },
    verification: { type: 'string', description: 'How to check the result.' },
    markdown: {
      type: 'string',
      description: "The same plan as Markdown in the user's language.",
    },
  },
  required: ['goal', 'files', 'steps', 'risks', 'verification', 'markdown'],
  additionalProperties: false,
} as const

export interface PlanToolDeps {
  readonly createId: () => string
}

function proposePlanTool(deps: PlanToolDeps): ToolDefinition {
  return {
    name: PROPOSE_PLAN_TOOL,
    description:
      'Record a structured plan for the user to approve. Call this once in plan mode, then stop. Available only in plan mode.',
    inputSchema: PROPOSE_SCHEMA,
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(input) {
      const parsed = PlanDocumentSchema.safeParse(input)
      if (!parsed.success) {
        throw new ToolError(
          ToolErrorCode.InvalidInput,
          `Invalid plan:\n${formatZodIssues(parsed.error)}`,
          { name: PROPOSE_PLAN_TOOL },
        )
      }
      const markdown = parsed.data.markdown.trim()
      const content: PlanDocument = markdown
        ? parsed.data
        : { ...parsed.data, markdown: renderPlan(parsed.data) }
      const effect: RuntimeToolEffect = {
        type: EventTypes.PLAN_PROPOSED,
        payload: { planId: deps.createId(), content },
      }
      return {
        content: [
          {
            type: 'text',
            text: 'Plan recorded. This turn ends so the user can review it. Wait for the user to approve before executing.',
          },
        ],
        stopLoop: true,
        effects: [effect],
      }
    },
  }
}

/**
 * 注册计划工具。只注册 `propose_plan`；`update_plan_step` / `revise_plan_steps` 作为兼容别名
 * 由 `task-list.ts` 的 `registerTaskListTools` 注册（ADR-0038）。
 * 是否交给模型由 `planToolVisible` / `taskListToolVisible` 决定，不在这里过滤。
 */
export function registerPlanTools(registry: ToolRegistry, deps: PlanToolDeps): void {
  registry.register(proposePlanTool(deps))
}
