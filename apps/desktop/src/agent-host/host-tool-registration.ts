/**
 * 根运行的内置工具登记（命令、技能、Agent 管理、提问、计划与任务列表）。
 *
 * 从 `host.ts` 拆出；共享状态由调用方注入，模块不持有运行时状态。
 */
import {
  registerAskUserTool,
  registerPlanTools,
  registerTaskListTools,
  toolSelected,
} from '@cairn/core'
import type { ToolRegistry } from '@cairn/core'
import type { HostForMain } from '@cairn/protocol'
import {
  type ActivePlan,
  type AgentDefinition,
  type MainForHost,
  type RpcEndpoint,
  type SandboxExecution,
  type SandboxPolicy,
  type SkillCatalogEntry,
} from '@cairn/protocol'
import {
  createAgentTools,
  createHookTools,
  createLoadSkillTool,
  createMcpAdminTools,
  createStartCommandTool,
} from '@cairn/tools'
import { registerMainFileTool } from './host-main-file-tools.js'
import { registerWebTools } from './host-web-tools.js'
import type { createTaskListProgress } from './task-list-progress.js'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>
type TaskLists = ReturnType<typeof createTaskListProgress>

export interface RootToolsContext {
  readonly registry: ToolRegistry
  readonly endpoint: HostEndpoint
  readonly getRunId: () => string
  readonly getAgentDefinition: () => AgentDefinition | undefined
  readonly getActivePlan: () => ActivePlan | undefined
  readonly setActivePlan: (plan: ActivePlan | undefined) => void
  readonly taskLists: TaskLists
  readonly createId: () => string
  readonly hasBuiltinTools: boolean
  readonly interactive: boolean
  readonly effectiveSandboxPolicy: SandboxPolicy | undefined
  readonly sandboxExecutionInfo: SandboxExecution | undefined
  readonly skillCatalog: SkillCatalogEntry[]
}

/** 命令、技能与 Agent 管理工具；后两者只在有内置工具且交互式根运行时登记。 */
export function registerRootTools(ctx: RootToolsContext): void {
  const {
    registry,
    endpoint,
    getRunId,
    interactive,
    effectiveSandboxPolicy,
    sandboxExecutionInfo,
    skillCatalog,
  } = ctx
  if (!ctx.hasBuiltinTools) return
  registry.register(
    createStartCommandTool({
      start: (input) =>
        endpoint.request('host.command.start', {
          ...input,
          runId: getRunId(),
        }),
      ...(effectiveSandboxPolicy ? { sandbox: effectiveSandboxPolicy } : {}),
      ...(sandboxExecutionInfo ? { execution: sandboxExecutionInfo } : {}),
    }),
  )
  registry.register(
    createLoadSkillTool(() =>
      skillCatalog.map((skill) => ({
        name: skill.name,
        description: skill.description,
        sha256: skill.sha256,
        body: skill.body,
        hasScripts: skill.hasScripts,
        files: skill.files,
        ...(skill.filesTruncated ? { filesTruncated: true as const } : {}),
      })),
    ),
  )
  registerMainFileTool(registry, endpoint)
  registerWebTools(registry, endpoint)
  // Agent 管理工具：只给交互式根运行。委派子运行与无人值守运行不暴露写入口。
  if (!interactive) return
  for (const tool of createAgentTools({
    list: (input) => endpoint.request('host.agent.list', input),
    get: (input) => endpoint.request('host.agent.get', input),
    create: (input) => endpoint.request('host.agent.create', input),
    update: (input) => endpoint.request('host.agent.update', input),
    delete: (input) => endpoint.request('host.agent.delete', input),
  })) {
    registry.register(tool)
  }
  for (const tool of createMcpAdminTools({
    list: () => endpoint.request('host.mcp.list', {}),
    get: (input) => endpoint.request('host.mcp.get', input),
    create: (input) => endpoint.request('host.mcp.create', input),
    update: (input) => endpoint.request('host.mcp.update', input),
    delete: (input) => endpoint.request('host.mcp.delete', input),
  })) {
    registry.register(tool)
  }
  for (const tool of createHookTools({
    list: () => endpoint.request('host.hooks.list', {}),
    create: (input) => endpoint.request('host.hooks.create', input),
    update: (input) => endpoint.request('host.hooks.update', input),
    delete: (input) => endpoint.request('host.hooks.delete', input),
  })) {
    registry.register(tool)
  }
}

/** 提问、计划与任务列表工具；返回模型工具是否可见（用于系统提示词）。 */
export function registerPlanAndAskTools(ctx: RootToolsContext): boolean {
  const { registry, hasBuiltinTools, interactive, getAgentDefinition } = ctx
  // 无人值守运行没有用户可回答（ADR-0018）：不注册提问工具，模型按需要直接返回结果。
  if (hasBuiltinTools && interactive) registerAskUserTool(registry)
  /** 内置/MCP 等 Agent 工具是否进入系统提示（不含计划/任务列表/记忆工具）。 */
  const promptHasTools = registry
    .list()
    .some((definition) => toolSelected(getAgentDefinition()?.tools, definition))
  registerPlanTools(registry, { createId: ctx.createId })
  registerTaskListTools(registry, {
    createId: ctx.createId,
    lists: ctx.taskLists.all,
    createList: ctx.taskLists.create,
    reviseItems: ctx.taskLists.revise,
    updateItem: ctx.taskLists.update,
    activePlan: ctx.getActivePlan,
    // 旧会话没有关联列表时，兼容别名回退到 `plan.steps.revised`；这里同步内存中的计划快照。
    revisePlan: (steps) => {
      const current = ctx.getActivePlan()
      if (current) ctx.setActivePlan({ ...current, steps: [...steps] })
    },
  })
  return promptHasTools
}
