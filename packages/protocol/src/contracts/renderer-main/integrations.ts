import { z } from 'zod'
import {
  AgentDetail,
  AgentDiff,
  AgentDiffEndpoint,
  AgentDraftInput,
  AgentEffectiveConfig,
  AgentSource,
  AgentStatus,
  AgentSummary,
  AgentVersionSummary,
  LocalizedText,
} from '../../agents.js'
import { AgentDefinitionRef, Id } from '../../common.js'
import { HubMcpCard, HubSkillCard } from '../../hub.js'
import {
  McpLogEntry,
  McpServerDetail,
  McpServerInput,
  McpServerSummary,
  McpStatusEvent,
  McpToolSummary,
} from '../../mcp.js'
import { ProjectSummary } from './project.js'
import { PermissionEffect, ToolCategory } from '../../permissions.js'
import { SkillDetail, SkillInstallSource, SkillSource, SkillSummary } from '../../skills.js'

export const integrationsRequests = {
  /**
   * 已发现的技能（M3-07）。给出 `projectId` 时，在项目开启了项目内技能后一并列出。
   * 项目不存在时报 `project.not_found`。
   */
  'skill.list': {
    params: z.object({ projectId: Id.optional() }),
    result: z.object({ skills: z.array(SkillSummary) }),
  },
  /** 一份技能的原文。找不到时报 `skills.not_found`。项目内技能必须带 `projectId`。 */
  'skill.get': {
    params: z
      .object({
        name: z.string().min(1),
        source: SkillSource,
        projectId: Id.optional(),
      })
      .refine((input) => input.source !== 'project' || input.projectId !== undefined),
    result: SkillDetail,
  },
  /**
   * 用系统对话框选择一份技能的来源（M3-08）：文件夹或 zip。
   * 取消时结果不含 `source`；选择结果直接交给 `skill.install`。
   */
  'skill.pickSource': {
    params: z.object({ kind: z.enum(['directory', 'zip']) }),
    result: z.object({ source: SkillInstallSource.optional() }),
  },
  /**
   * 从本地文件夹或 zip 安装到用户技能目录（M3-07）。
   * `confirm` 省略或为 false 时只返回预览，不写盘；为 true 时安装。
   * 预览包含 `SKILL.md`、文件列表和是否含脚本。同名已安装时报 `skills.duplicate`，
   * 路径逃出技能目录时报 `skills.traversal`。
   */
  'skill.install': {
    params: z.object({
      source: SkillInstallSource,
      confirm: z.boolean().optional(),
    }),
    result: z.object({ installed: z.boolean(), skill: SkillDetail }),
  },
  /**
   * 卸载用户安装的技能（删掉目录）。内置和项目内技能报 `skills.not_uninstallable`。
   * 没有这份已安装技能时报 `skills.not_found`。
   */
  'skill.uninstall': {
    params: z.object({ name: z.string().min(1) }),
    result: z.object({}),
  },
  /**
   * 启用、停用，或改“始终加载”（M3-07）。至少给出 `enabled` 或 `pinned` 一项。
   * 停用的技能不再出现在索引里，也不再挡住同名的低优先级技能。
   */
  'skill.setEnabled': {
    params: z
      .object({
        name: z.string().min(1),
        source: SkillSource,
        projectId: Id.optional(),
        enabled: z.boolean().optional(),
        pinned: z.boolean().optional(),
      })
      .refine(
        (input) =>
          (input.source !== 'project' || input.projectId !== undefined) &&
          (input.enabled !== undefined || input.pinned !== undefined),
      ),
    result: SkillSummary,
  },
  /**
   * 资源市场（M5）：技能来自 ClawHub，只返回卡片；安装用 `skill.installUrl`。
   * `query` 为空时按下载量列出；有查询词时走搜索接口。
   */
  'hub.skills': {
    params: z.object({
      query: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(48).optional(),
    }),
    result: z.object({ items: z.array(HubSkillCard) }),
  },
  /** 从市场下载 zip 并安装到用户技能目录。只允许 ClawHub 的 https 地址。 */
  'skill.installUrl': {
    params: z.object({ url: z.string().url().max(4096) }),
    result: z.object({ installed: z.boolean(), skill: SkillDetail }),
  },
  /** MCP 市场：官方 MCP Registry 中可远程接入（streamable-http）或本地启动的条目。 */
  'hub.mcp': {
    params: z.object({
      query: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(48).optional(),
    }),
    result: z.object({ items: z.array(HubMcpCard) }),
  },
  /** 已配置的 MCP 服务（M3-09）：不含环境变量值与令牌。 */
  'mcp.list': {
    params: z.object({}),
    result: z.object({ servers: z.array(McpServerSummary) }),
  },
  /** 一份 MCP 服务的可编辑配置与工具列表（M3-10）。找不到时报 `mcp.not_found`。 */
  'mcp.get': {
    params: z.object({ serverId: Id }),
    result: McpServerDetail,
  },
  /** 添加服务；保存后立即连接（M3-09）。 */
  'mcp.add': {
    params: McpServerInput,
    result: McpServerDetail,
  },
  /** 修改服务；保存后重新连接。`env` 中省略 value 的项保留原值。 */
  'mcp.update': {
    params: z.object({ serverId: Id, server: McpServerInput }),
    result: McpServerDetail,
  },
  /** 删除服务：断开连接并删除它的工具偏好。 */
  'mcp.remove': {
    params: z.object({ serverId: Id }),
    result: z.object({}),
  },
  /** 重新连接（M3-09）：重置重试计数并立即尝试。 */
  'mcp.reconnect': {
    params: z.object({ serverId: Id }),
    result: McpServerSummary,
  },
  /** 启用或停用服务；停用后不再连接，工具也从下一轮起隐藏。 */
  'mcp.setEnabled': {
    params: z.object({ serverId: Id, enabled: z.boolean() }),
    result: McpServerSummary,
  },
  /** 一个服务的工具与各自的类别 / 默认效果（M3-10）。 */
  'mcp.tools': {
    params: z.object({ serverId: Id }),
    result: z.object({ tools: z.array(McpToolSummary) }),
  },
  /** 修改一个工具的类别与默认效果（M3-09）。找不到时报 `mcp.tool_not_found`。 */
  'mcp.setTool': {
    params: z.object({
      serverId: Id,
      name: z.string().min(1),
      category: ToolCategory.optional(),
      effect: PermissionEffect.optional(),
    }),
    result: McpToolSummary,
  },
  /** 最近 200 行连接日志（已脱敏）。 */
  'mcp.logs': {
    params: z.object({ serverId: Id }),
    result: z.object({ logs: z.array(McpLogEntry) }),
  },
  /** 已保存的 Agent（M3-11）：内置的编程助手加上用户与导入的 Agent。 */
  'agent.list': {
    params: z.object({
      includeArchived: z.boolean().optional(),
      source: AgentSource.optional(),
      status: AgentStatus.optional(),
      query: z.string().optional(),
      /** 项目级 Agent（M13-05）：按会话解析工作区与信任，或按项目路径解析。 */
      sessionId: Id.optional(),
      projectId: Id.optional(),
    }),
    result: z.object({ agents: z.array(AgentSummary) }),
  },
  /**
   * 一份 Agent 的当前状态：草稿优先，`published` 是最新的已发布版本。给出 `version` 时返回该版本
   * （`draft` 仍一并返回，便于版本对比）。
   */
  'agent.get': {
    params: z.object({
      agentId: Id,
      version: z.number().int().positive().optional(),
    }),
    result: AgentDetail,
  },
  /** 保存草稿并返回校验结果。内置 Agent 报 `agent.readonly`。 */
  'agent.saveDraft': {
    params: z.object({ definition: AgentDraftInput }),
    result: AgentDetail,
  },
  /** 发布草稿为新版本（版本号加一）。有校验错误时报 `agent.invalid`。 */
  'agent.publish': {
    params: z.object({ agentId: Id }),
    result: AgentDetail,
  },
  /** 复制为新的用户 Agent（草稿）。 */
  'agent.duplicate': {
    params: z.object({ agentId: Id, name: LocalizedText.optional() }),
    result: AgentDetail,
  },
  'agent.archive': {
    params: z.object({ agentId: Id }),
    result: AgentDetail,
  },
  'agent.unarchive': {
    params: z.object({ agentId: Id }),
    result: AgentDetail,
  },
  /** 彻底删除：只允许从未被运行引用过的 Agent，否则报 `agent.in_use`。 */
  'agent.delete': {
    params: z.object({ agentId: Id }),
    result: z.object({}),
  },
  'agent.versions': {
    params: z.object({ agentId: Id }),
    result: z.object({ versions: z.array(AgentVersionSummary) }),
  },
  /** 比较草稿（`'draft'`）或两个已发布版本。 */
  'agent.diff': {
    params: z.object({ agentId: Id, from: AgentDiffEndpoint, to: AgentDiffEndpoint }),
    result: AgentDiff,
  },
  /** 导出 Markdown（YAML 头部 + 指令正文）。 */
  'agent.export': {
    params: z.object({
      agentId: Id,
      version: z.number().int().positive().optional(),
    }),
    result: z.object({ markdown: z.string() }),
  },
  /** 导入 Markdown 为草稿（`source: 'imported'`）；格式错误时报 `agent.invalid`。 */
  'agent.import': {
    params: z.object({ markdown: z.string().min(1).max(200_000) }),
    result: AgentDetail,
  },
  /** 生效配置预览：合并后的系统提示词、最终工具 / Skills、权限规则与上下文预算。 */
  'agent.effectiveConfig': {
    params: z.object({ agentId: Id, sessionId: Id.optional() }),
    result: AgentEffectiveConfig,
  },
  /**
   * 这个会话当前 Agent 允许委派的目标（M4-02）：`@Agent` 候选与主进程展开共用同一份名单。
   * 省略 `sessionId` 时按新会话页选中的团队主控（`teamId`）或 Agent（`agent`）计算；
   * 两者都省略时用默认 Agent。委派关闭时 `enabled` 为 false、名单为空。
   */
  'agent.delegationTargets': {
    params: z.object({
      sessionId: Id.optional(),
      agent: AgentDefinitionRef.optional(),
      teamId: Id.optional(),
    }),
    result: z.object({ enabled: z.boolean(), agentIds: z.array(Id) }),
  },
}

export const integrationsEvents = {
  /** MCP 服务的连接状态变化（M3-09）。 */
  'mcp.status': McpStatusEvent,
  /** Agent 定义有变化（AI 通过工具新增 / 编辑 / 删除后）；界面重新读取 `agent.list`。 */
  'agents.changed': z.object({}),
  /** 项目元数据有变化（`project.update`）；界面合并最新 `ProjectSummary`（含信任状态）。 */
  'projects.changed': z.object({ project: ProjectSummary }),
}
