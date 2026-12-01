/**
 * 定时任务管理工具（ADR-0053）：交互式聊天里创建与管理定时任务。
 *
 * - 写入类工具走权限审批；无人值守运行（含定时触发的会话）不能调用。
 * - 任务的 `full-access` 需要 `confirmFullAccess: true`，主进程会再校验。
 */
import { z } from 'zod'
import {
  RpcError,
  ScheduleErrorCode,
  type PermissionMode,
  type ScheduleSpec,
  type ScheduledTask,
  type ScheduledTaskCreate,
  type ScheduledTaskUpdate,
} from '@cairn/protocol'
import { ToolError, ToolErrorCode, type ToolDefinition, type ToolRegistry } from './tools.js'

export const SCHEDULE_LIST_TOOL = 'schedule_list'
export const SCHEDULE_CREATE_TOOL = 'schedule_create'
export const SCHEDULE_UPDATE_TOOL = 'schedule_update'
export const SCHEDULE_REMOVE_TOOL = 'schedule_remove'
export const SCHEDULE_SET_ENABLED_TOOL = 'schedule_set_enabled'

export interface ScheduleToolHost {
  readonly mode: 'interactive' | 'unattended'
  readonly defaultProjectPath: string
  list(): Promise<{ tasks: readonly ScheduledTask[] }>
  preview(spec: ScheduleSpec): Promise<{ runs: readonly number[] }>
  create(input: ScheduledTaskCreate & { confirmFullAccess?: true }): Promise<ScheduledTask>
  update(input: ScheduledTaskUpdate & { confirmFullAccess?: true }): Promise<ScheduledTask>
  remove(taskId: string): Promise<void>
  setEnabled(taskId: string, enabled: boolean): Promise<ScheduledTask>
}

const PermissionModeArg = z.enum(['read-only', 'auto', 'full-access'])
const AgentRefArg = z.object({ id: z.string().min(1), version: z.number().int().positive() })
const ModelRefArg = z.object({ providerId: z.string().min(1), modelId: z.string().min(1) })

const ScheduleSpecArg = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('cron'),
    expression: z.string().trim().min(1).max(200),
  }),
  z.object({
    kind: z.literal('once'),
    at: z.number().int().positive(),
  }),
])

function assertInteractive(host: ScheduleToolHost, tool: string): void {
  if (host.mode !== 'interactive') {
    throw new ToolError(
      ToolErrorCode.ExecutionFailed,
      'Scheduled tasks cannot be created or changed from an unattended run. Ask the user to manage schedules in Settings or from an interactive chat.',
      { name: tool },
    )
  }
}

function assertFullAccessConfirm(
  permissionMode: PermissionMode,
  confirmFullAccess: boolean | undefined,
  tool: string,
): void {
  if (permissionMode === 'full-access' && confirmFullAccess !== true) {
    throw new ToolError(
      ToolErrorCode.InvalidInput,
      'permissionMode "full-access" requires confirmFullAccess: true after the user explicitly agrees to the risk.',
      { name: tool },
    )
  }
}

function toRpcText(error: unknown): ToolError {
  if (error instanceof ToolError) return error
  if (error instanceof RpcError) {
    if (error.code === ScheduleErrorCode.ChatForbidden) {
      return new ToolError(
        error.code,
        'This session cannot change scheduled tasks from chat.',
        { name: SCHEDULE_CREATE_TOOL },
      )
    }
    if (error.code === ScheduleErrorCode.FullAccessConfirmRequired) {
      return new ToolError(
        error.code,
        'Full access requires confirmFullAccess: true after explicit user confirmation.',
        { name: SCHEDULE_CREATE_TOOL },
      )
    }
    return new ToolError(error.code, error.code)
  }
  return new ToolError(
    ToolErrorCode.ExecutionFailed,
    error instanceof Error ? error.message : String(error),
  )
}

function taskSummary(task: ScheduledTask): string {
  const spec =
    task.spec.kind === 'cron'
      ? `cron ${task.spec.expression}`
      : `once at ${new Date(task.spec.at).toISOString()}`
  return `${task.title} (${task.taskId}): ${spec}, enabled=${task.enabled}, permission=${task.permissionMode}`
}

export function registerScheduleTools(registry: ToolRegistry, host: ScheduleToolHost): void {
  registry.register({
    name: SCHEDULE_LIST_TOOL,
    description:
      'List scheduled tasks configured in Cairn (unattended sessions that fire on a cron or one-time schedule). Use before updating or removing a task so you have the correct taskId.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute() {
      assertInteractive(host, SCHEDULE_LIST_TOOL)
      try {
        const { tasks } = await host.list()
        if (tasks.length === 0) {
          return { content: [{ type: 'text', text: 'No scheduled tasks.' }] }
        }
        return {
          content: [
            {
              type: 'text',
              text: tasks.map(taskSummary).join('\n'),
            },
          ],
        }
      } catch (error) {
        throw toRpcText(error)
      }
    },
  } satisfies ToolDefinition)

  const createSchema = {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 200 },
      projectPath: {
        type: 'string',
        description:
          'Absolute project path. Omit to use the current session project.',
      },
      prompt: { type: 'string', minLength: 1, maxLength: 20_000 },
      spec: {
        type: 'object',
        description: 'Cron (5-field) or once (epoch ms).',
      },
      permissionMode: {
        type: 'string',
        enum: ['read-only', 'auto', 'full-access'],
        description: 'Default read-only. full-access needs confirmFullAccess.',
      },
      enabled: { type: 'boolean' },
      agent: {
        type: 'object',
        description: 'Optional published agent id/version; omit for runtime default.',
      },
      model: {
        type: 'object',
        description: 'Optional model providerId/modelId; omit for project default.',
      },
      confirmFullAccess: {
        type: 'boolean',
        description: 'Must be true when permissionMode is full-access.',
      },
    },
    required: ['title', 'prompt', 'spec'],
    additionalProperties: false,
  } as const

  registry.register({
    name: SCHEDULE_CREATE_TOOL,
    description:
      'Create a scheduled task that starts an unattended session with a preset prompt at the given cron or one-time time. Default permission is read-only. Only runs while Cairn is open; missed runs are not caught up. The user must approve this tool call when permissions require it.',
    inputSchema: createSchema,
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(raw) {
      assertInteractive(host, SCHEDULE_CREATE_TOOL)
      const parsed = z
        .object({
          title: z.string().trim().min(1).max(200),
          projectPath: z.string().min(1).max(4096).optional(),
          prompt: z.string().trim().min(1).max(20_000),
          spec: ScheduleSpecArg,
          permissionMode: PermissionModeArg.default('read-only'),
          enabled: z.boolean().default(true),
          agent: AgentRefArg.optional(),
          model: ModelRefArg.optional(),
          confirmFullAccess: z.literal(true).optional(),
        })
        .safeParse(raw)
      if (!parsed.success) {
        throw new ToolError(ToolErrorCode.InvalidInput, parsed.error.message, {
          name: SCHEDULE_CREATE_TOOL,
        })
      }
      const data = parsed.data
      assertFullAccessConfirm(data.permissionMode, data.confirmFullAccess, SCHEDULE_CREATE_TOOL)
      const input: ScheduledTaskCreate & { confirmFullAccess?: true } = {
        title: data.title,
        projectPath: data.projectPath ?? host.defaultProjectPath,
        prompt: data.prompt,
        spec: data.spec,
        permissionMode: data.permissionMode,
        enabled: data.enabled,
        ...(data.agent === undefined ? {} : { agent: data.agent }),
        ...(data.model === undefined ? {} : { model: data.model }),
        ...(data.confirmFullAccess === true ? { confirmFullAccess: true } : {}),
      }
      try {
        const task = await host.create(input)
        return {
          content: [
            {
              type: 'text',
              text: `Created scheduled task ${task.taskId}: "${task.title}".`,
            },
          ],
        }
      } catch (error) {
        throw toRpcText(error)
      }
    },
  } satisfies ToolDefinition)

  registry.register({
    name: SCHEDULE_UPDATE_TOOL,
    description:
      'Replace an existing scheduled task (full update). Call schedule_list first for taskId. full-access needs confirmFullAccess.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1 },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        projectPath: { type: 'string' },
        prompt: { type: 'string', minLength: 1, maxLength: 20_000 },
        spec: { type: 'object' },
        permissionMode: { type: 'string', enum: ['read-only', 'auto', 'full-access'] },
        enabled: { type: 'boolean' },
        agent: { type: 'object', description: 'Omit to clear to runtime default.' },
        model: { type: 'object' },
        confirmFullAccess: { type: 'boolean' },
      },
      required: ['taskId', 'title', 'projectPath', 'prompt', 'spec', 'permissionMode', 'enabled'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(raw) {
      assertInteractive(host, SCHEDULE_UPDATE_TOOL)
      const parsed = z
        .object({
          taskId: z.string().min(1),
          title: z.string().trim().min(1).max(200),
          projectPath: z.string().min(1).max(4096),
          prompt: z.string().trim().min(1).max(20_000),
          spec: ScheduleSpecArg,
          permissionMode: PermissionModeArg,
          enabled: z.boolean(),
          agent: AgentRefArg.optional(),
          model: ModelRefArg.optional(),
          confirmFullAccess: z.literal(true).optional(),
        })
        .safeParse(raw)
      if (!parsed.success) {
        throw new ToolError(ToolErrorCode.InvalidInput, parsed.error.message, {
          name: SCHEDULE_UPDATE_TOOL,
        })
      }
      const data = parsed.data
      assertFullAccessConfirm(data.permissionMode, data.confirmFullAccess, SCHEDULE_UPDATE_TOOL)
      const input: ScheduledTaskUpdate & { confirmFullAccess?: true } = {
        taskId: data.taskId,
        title: data.title,
        projectPath: data.projectPath,
        prompt: data.prompt,
        spec: data.spec,
        permissionMode: data.permissionMode,
        enabled: data.enabled,
        ...(data.agent === undefined ? {} : { agent: data.agent }),
        ...(data.model === undefined ? {} : { model: data.model }),
        ...(data.confirmFullAccess === true ? { confirmFullAccess: true } : {}),
      }
      try {
        const task = await host.update(input)
        return {
          content: [{ type: 'text', text: `Updated scheduled task ${task.taskId}: "${task.title}".` }],
        }
      } catch (error) {
        throw toRpcText(error)
      }
    },
  } satisfies ToolDefinition)

  registry.register({
    name: SCHEDULE_REMOVE_TOOL,
    description: 'Delete a scheduled task by taskId. Does not delete sessions already created.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string', minLength: 1 } },
      required: ['taskId'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(raw) {
      assertInteractive(host, SCHEDULE_REMOVE_TOOL)
      const taskId = z.object({ taskId: z.string().min(1) }).safeParse(raw)
      if (!taskId.success) {
        throw new ToolError(ToolErrorCode.InvalidInput, taskId.error.message, {
          name: SCHEDULE_REMOVE_TOOL,
        })
      }
      try {
        await host.remove(taskId.data.taskId)
        return {
          content: [{ type: 'text', text: `Removed scheduled task ${taskId.data.taskId}.` }],
        }
      } catch (error) {
        throw toRpcText(error)
      }
    },
  } satisfies ToolDefinition)

  registry.register({
    name: SCHEDULE_SET_ENABLED_TOOL,
    description: 'Enable or disable a scheduled task without deleting it.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1 },
        enabled: { type: 'boolean' },
      },
      required: ['taskId', 'enabled'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(raw) {
      assertInteractive(host, SCHEDULE_SET_ENABLED_TOOL)
      const parsed = z
        .object({ taskId: z.string().min(1), enabled: z.boolean() })
        .safeParse(raw)
      if (!parsed.success) {
        throw new ToolError(ToolErrorCode.InvalidInput, parsed.error.message, {
          name: SCHEDULE_SET_ENABLED_TOOL,
        })
      }
      try {
        const task = await host.setEnabled(parsed.data.taskId, parsed.data.enabled)
        return {
          content: [
            {
              type: 'text',
              text: `${task.enabled ? 'Enabled' : 'Disabled'} scheduled task ${task.taskId}.`,
            },
          ],
        }
      } catch (error) {
        throw toRpcText(error)
      }
    },
  } satisfies ToolDefinition)
}