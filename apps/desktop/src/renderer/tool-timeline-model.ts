/** 工具时间线的纯展示模型（M11-06 从 ToolTimeline.tsx 拆出）：参数摘要、描述与组头。 */
import {
  ASK_USER_TOOL,
  CREATE_AGENT_TOOL,
  CREATE_MCP_SERVER_TOOL,
  CREATE_TASK_LIST_TOOL,
  DELEGATE_TOOL_NAME,
  DELETE_AGENT_TOOL,
  DELETE_MCP_SERVER_TOOL,
  GET_AGENT_TOOL,
  GET_MCP_SERVER_TOOL,
  LIST_AGENTS_TOOL,
  LIST_MCP_SERVERS_TOOL,
  PROPOSE_PLAN_TOOL,
  REMEMBER_TOOL,
  REVISE_PLAN_STEPS_TOOL,
  REVISE_TASK_ITEMS_TOOL,
  UPDATE_AGENT_TOOL,
  UPDATE_MCP_SERVER_TOOL,
  UPDATE_PLAN_STEP_TOOL,
  UPDATE_TASK_ITEM_TOOL,
  type ToolCallView,
} from '@cairn/core'
import type { TFunction } from '@cairn/i18n'
import type { ContentPart, ToolCall } from '@cairn/protocol'
import { formatDuration } from './format.js'
import type { ActivityHeadline } from './ToolTimeline.js'

/** 输出最多显示的行数。 */
export const OUTPUT_PREVIEW_LINES = 5
/** 展开的代码卡片的最大高度。 */
export const CODE_MAX_HEIGHT = 420
/** 参数摘要的最大字符数。 */
export const INPUT_SUMMARY_CHARS = 120

/** 参数中最能说明调用的字段，按顺序取第一个字符串。 */
const SUMMARY_KEYS = ['command', 'pattern', 'query', 'path', 'url', 'name'] as const

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

/** 参数摘要：常见字段（命令、路径、搜索词）直接显示，否则显示单行 JSON。 */
export function summarizeInput(input: unknown): string {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    for (const key of SUMMARY_KEYS) {
      const value = record[key]
      if (typeof value === 'string' && value !== '') {
        return truncate(value.replace(/\s+/g, ' ').trim(), INPUT_SUMMARY_CHARS)
      }
    }
  }
  let json: string | undefined
  try {
    json = JSON.stringify(input)
  } catch {
    json = undefined
  }
  return truncate(json ?? String(input), INPUT_SUMMARY_CHARS)
}

/** 取文本的前（或后）几行，返回显示的行与省略的行数。 */
export function previewLines(
  text: string,
  from: 'start' | 'end',
  max = OUTPUT_PREVIEW_LINES,
): { readonly lines: string; readonly omitted: number } {
  const all = text.replace(/\n+$/, '').split('\n')
  if (all.length <= max) return { lines: all.join('\n'), omitted: 0 }
  const shown = from === 'start' ? all.slice(0, max) : all.slice(-max)
  return { lines: shown.join('\n'), omitted: all.length - max }
}

export const outputText = (parts: readonly ContentPart[]) =>
  parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')

/** 有动作文字的内置工具；其他工具显示工具名。 */
const ACTIONS: ReadonlySet<string> = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'list_dir',
  'search',
  'run_command',
  'load_skill',
  'start_command',
  'web_fetch',
  'web_search',
  'ask_user',
  REMEMBER_TOOL,
  DELEGATE_TOOL_NAME,
  LIST_AGENTS_TOOL,
  GET_AGENT_TOOL,
  CREATE_AGENT_TOOL,
  UPDATE_AGENT_TOOL,
  DELETE_AGENT_TOOL,
  LIST_MCP_SERVERS_TOOL,
  GET_MCP_SERVER_TOOL,
  CREATE_MCP_SERVER_TOOL,
  UPDATE_MCP_SERVER_TOOL,
  DELETE_MCP_SERVER_TOOL,
])

const AGENT_ADMIN_TOOLS: ReadonlySet<string> = new Set([
  LIST_AGENTS_TOOL,
  GET_AGENT_TOOL,
  CREATE_AGENT_TOOL,
  UPDATE_AGENT_TOOL,
  DELETE_AGENT_TOOL,
])

const MCP_ADMIN_TOOLS: ReadonlySet<string> = new Set([
  LIST_MCP_SERVERS_TOOL,
  GET_MCP_SERVER_TOOL,
  CREATE_MCP_SERVER_TOOL,
  UPDATE_MCP_SERVER_TOOL,
  DELETE_MCP_SERVER_TOOL,
])

export function formatInput(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2) ?? String(input)
  } catch {
    return String(input)
  }
}

export interface ToolCallDescription {
  readonly action: string
  readonly object: string
  /** 对象不是路径或命令（计划、技能这类结构化参数），不用等宽字体。 */
  readonly plain: boolean
}

export function describeToolCall(
  name: string,
  args: unknown,
  t: TFunction,
  options?: { readonly formatAgentId?: (id: string) => string },
): ToolCallDescription {
  const argsRecord =
    typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
  // 计划与待办列表工具的参数是结构化对象，直接抖 JSON 很丑；用一句人能读懂的话代替。
  const planTool =
    name === PROPOSE_PLAN_TOOL ||
    name === REVISE_PLAN_STEPS_TOOL ||
    name === UPDATE_PLAN_STEP_TOOL ||
    name === CREATE_TASK_LIST_TOOL ||
    name === REVISE_TASK_ITEMS_TOOL ||
    name === UPDATE_TASK_ITEM_TOOL
  let action: string
  let object: string
  if (name === PROPOSE_PLAN_TOOL) {
    const goal = argsRecord['goal']
    action = t('tool.action.propose_plan')
    object = typeof goal === 'string' && goal !== '' ? goal : summarizeInput(args)
  } else if (name === REVISE_PLAN_STEPS_TOOL) {
    const steps = argsRecord['steps']
    action = t('tool.action.revise_plan_steps')
    object = t('tool.planSteps', { steps: Array.isArray(steps) ? steps.length : 0 })
  } else if (name === UPDATE_PLAN_STEP_TOOL) {
    action = t('tool.action.update_plan_step')
    const stepId = typeof argsRecord['stepId'] === 'string' ? argsRecord['stepId'] : ''
    const stepStatus = argsRecord['status']
    const statusLabel =
      stepStatus === 'in_progress' || stepStatus === 'done' || stepStatus === 'skipped'
        ? t(`plan.step.${stepStatus}`)
        : ''
    object = [stepId, statusLabel].filter((part) => part !== '').join(' · ')
  } else if (name === CREATE_TASK_LIST_TOOL) {
    const title = argsRecord['title']
    action = t('tool.action.create_task_list')
    object = typeof title === 'string' && title !== '' ? title : summarizeInput(args)
  } else if (name === REVISE_TASK_ITEMS_TOOL) {
    const items = argsRecord['items']
    action = t('tool.action.revise_task_items')
    object = t('tool.taskItems', { count: Array.isArray(items) ? items.length : 0 })
  } else if (name === UPDATE_TASK_ITEM_TOOL) {
    action = t('tool.action.update_task_item')
    const itemId = typeof argsRecord['itemId'] === 'string' ? argsRecord['itemId'] : ''
    const itemStatus = argsRecord['status']
    const statusLabel =
      itemStatus === 'in_progress' || itemStatus === 'done' || itemStatus === 'skipped'
        ? t(`plan.step.${itemStatus}`)
        : ''
    object = [itemId, statusLabel].filter((part) => part !== '').join(' · ')
  } else if (name === ASK_USER_TOOL) {
    action = t('tool.action.ask_user')
    const questions = argsRecord['questions']
    const first =
      Array.isArray(questions) && typeof questions[0] === 'object' && questions[0] !== null
        ? (questions[0] as Record<string, unknown>)['question']
        : undefined
    object =
      typeof first === 'string'
        ? truncate(first.replace(/\s+/g, ' ').trim(), INPUT_SUMMARY_CHARS)
        : summarizeInput(args)
  } else if (name === REMEMBER_TOOL) {
    // 记忆工具的参数是 { scope, content }：组头与步骤行要显示正文摘要，不要抖整段 JSON。
    action = t('tool.action.remember')
    const content = argsRecord['content']
    object =
      typeof content === 'string' && content !== ''
        ? truncate(content.replace(/\s+/g, ' ').trim(), INPUT_SUMMARY_CHARS)
        : summarizeInput(args)
  } else if (name === DELEGATE_TOOL_NAME) {
    action = t('tool.action.delegate')
    const agentId = typeof argsRecord['agent'] === 'string' ? argsRecord['agent'] : ''
    const agent =
      agentId !== '' && options?.formatAgentId !== undefined
        ? options.formatAgentId(agentId)
        : agentId
    const task = typeof argsRecord['task'] === 'string' ? argsRecord['task'] : ''
    const label = [agent, task].filter((part) => part !== '').join(' · ')
    object =
      label !== ''
        ? truncate(label.replace(/\s+/g, ' ').trim(), INPUT_SUMMARY_CHARS)
        : summarizeInput(args)
  } else if (AGENT_ADMIN_TOOLS.has(name)) {
    action = t(`tool.action.${name}`)
    const agentId = typeof argsRecord['agentId'] === 'string' ? argsRecord['agentId'] : ''
    const nameValue = argsRecord['name']
    const localizedName =
      typeof nameValue === 'object' && nameValue !== null && !Array.isArray(nameValue)
        ? (nameValue as Record<string, unknown>)
        : undefined
    const createdName =
      localizedName !== undefined
        ? [localizedName['zh-CN'], localizedName['en-US']].find(
            (value): value is string => typeof value === 'string' && value !== '',
          )
        : undefined
    const label = agentId !== '' ? agentId : (createdName ?? '')
    object =
      label !== ''
        ? truncate(label.replace(/\s+/g, ' ').trim(), INPUT_SUMMARY_CHARS)
        : name === LIST_AGENTS_TOOL
          ? ''
          : summarizeInput(args)
  } else if (MCP_ADMIN_TOOLS.has(name)) {
    action = t(`tool.action.${name}`)
    const serverId = typeof argsRecord['serverId'] === 'string' ? argsRecord['serverId'] : ''
    const serverName = typeof argsRecord['name'] === 'string' ? argsRecord['name'] : ''
    const label = serverId !== '' ? serverId : serverName
    object =
      label !== ''
        ? truncate(label.replace(/\s+/g, ' ').trim(), INPUT_SUMMARY_CHARS)
        : name === LIST_MCP_SERVERS_TOOL
          ? ''
          : summarizeInput(args)
  } else {
    action = name === 'load_skill' ? '' : ACTIONS.has(name) ? t(`tool.action.${name}`) : name
    object = summarizeInput(args)
  }
  return {
    action,
    object,
    plain:
      name === 'load_skill' ||
      planTool ||
      name === REMEMBER_TOOL ||
      name === DELEGATE_TOOL_NAME ||
      AGENT_ADMIN_TOOLS.has(name) ||
      MCP_ADMIN_TOOLS.has(name),
  }
}

/** 能点开文件预览的工具：参数里的 `path` 就是右侧要打开的文件。 */
const FILE_TOOLS: ReadonlySet<string> = new Set(['read_file', 'write_file', 'edit_file'])

/**
 * `edit_file` 的结果里带着统一 diff：数出新增与删除的行，显示在文件名后面。
 * 只看 hunk 内部，`---` / `+++` 这类文件头不算改动。
 */
export function diffLineCounts(
  output: string,
): { readonly added: number; readonly removed: number } | undefined {
  let added = 0
  let removed = 0
  let inHunk = false
  for (const line of output.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true
    } else if (inHunk && line.startsWith('+')) {
      added += 1
    } else if (inHunk && line.startsWith('-')) {
      removed += 1
    }
  }
  return inHunk ? { added, removed } : undefined
}

/** 这一步对应的文件路径；不是文件类工具时返回 undefined。 */
export function filePathForTool(name: string, args: unknown): string | undefined {
  if (!FILE_TOOLS.has(name)) return undefined
  const record = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
  const path = record['path']
  return typeof path === 'string' && path !== '' ? path : undefined
}

/** 组里最新的一步与它的说法。 */
export interface LatestActivityStep extends ToolCallDescription {
  readonly call: ToolCall
}

/**
 * 组里最新的一步：最后一次调用没有可说的内容时往前找最近一步；组里没有工具调用时返回 undefined。
 */
export function latestActivityStep(
  calls: readonly ToolCall[],
  tools: Readonly<Record<string, ToolCallView>>,
  t: TFunction,
): LatestActivityStep | undefined {
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const call = calls[index]
    if (call === undefined) continue
    const description = describeToolCall(call.name, tools[call.id]?.input ?? call.input, t)
    if (description.action !== '' || description.object !== '') return { ...description, call }
  }
  return undefined
}

/**
 * 组头摘要：只说组里最新的一步在做什么，不罗列整组、也不补“等 N 项”；组里只有思考时返回 undefined，
 * 由调用方补一句“思考过程”。
 */
export function summarizeActivity(
  calls: readonly ToolCall[],
  tools: Readonly<Record<string, ToolCallView>>,
  t: TFunction,
): string | undefined {
  const latest = latestActivityStep(calls, tools, t)
  if (latest === undefined) return undefined
  return latest.action === '' ? latest.object : `${latest.action} ${latest.object}`
}

/**
 * 活动组的组头：一律说最新一步（动作 + 对象），图标是这一步的操作图标，右侧是组内总耗时。
 * 不因为组里有失败、取消或等待审批的步骤换成别的说法；那些状态看步骤本身。
 */
export function latestActivityHeadline({
  calls,
  tools,
  isRunning,
  t,
}: {
  readonly calls: readonly ToolCall[]
  readonly tools: Readonly<Record<string, ToolCallView>>
  readonly isRunning: boolean
  readonly t: TFunction
}): ActivityHeadline {
  const latest = latestActivityStep(calls, tools, t)
  const meta = activityDuration(calls, tools)
  const tone = isRunning ? 'running' : 'done'
  if (latest === undefined) {
    return { tone, label: t('tool.group.thinking'), ...(meta === undefined ? {} : { meta }) }
  }
  const view = tools[latest.call.id]
  return {
    tone,
    label: latest.action,
    ...(latest.object === '' ? {} : { object: latest.object, plain: latest.plain }),
    tool: {
      name: latest.call.name,
      status: view?.status ?? 'requested',
      exitCode: view?.display?.exitCode,
    },
    ...(meta === undefined ? {} : { meta }),
  }
}

/** 组头右侧的耗时：组内各步耗时相加，没有耗时数据时不显示。 */
export function activityDuration(
  calls: readonly ToolCall[],
  tools: Readonly<Record<string, ToolCallView>>,
): string | undefined {
  const total = calls.reduce((sum, call) => sum + (tools[call.id]?.durationMs ?? 0), 0)
  return total > 0 ? formatDuration(total) : undefined
}
