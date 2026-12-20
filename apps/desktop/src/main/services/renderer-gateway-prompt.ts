/**
 * 输入框引用的展开（M11-06 从 `renderer-gateway.ts` 拆出）：
 * `@` 文件（ADR-0037）、`/技能名`、`@Agent名`、`@会话名`（ADR-0067）与文件附件（ADR-0052）。
 *
 * 这些内容都只给模型看、随消息落库；普通发送与编辑重发共用同一段逻辑，保证两条路径一致。
 */
import type {
  AgentSummary,
  ContentPart,
  PromptAgent,
  PromptCommand,
  PromptMention,
  PromptSession,
  PromptSkill,
  ResolvedMention,
  SkillCatalogEntry,
} from '@cairn/protocol'
import type { AgentCommands } from './agent-service-types.js'
import type { AttachmentService } from './attachment-service.js'
import type { MentionCommands } from './mention-service.js'
import { expandPromptAgents, expandPromptSessions, expandPromptSkills } from './prompt-context.js'
import type { SessionCommands } from './renderer-gateway-session-commands.js'

export interface PromptExpansionDeps {
  readonly commands: Pick<SessionCommands, 'list' | 'delegationTargets'>
  readonly mentions?: Pick<MentionCommands, 'expand'> | undefined
  readonly skills: {
    readonly catalog?: ((sessionId: string) => readonly SkillCatalogEntry[]) | undefined
  }
  readonly agents: Pick<AgentCommands, 'list'>
  readonly attachments?: Pick<AttachmentService, 'expand'> | undefined
  /** 自定义斜杠命令（M13-02）：按会话所属项目展开模板。 */
  readonly slashCommands?:
    | {
        readonly expand: (
          sessionId: string,
          command: PromptCommand,
        ) => { readonly context?: string }
      }
    | undefined
}

export interface PromptExpansionRequest {
  readonly mentions?: readonly PromptMention[] | undefined
  readonly skills?: readonly PromptSkill[] | undefined
  readonly agents?: readonly PromptAgent[] | undefined
  readonly sessions?: readonly PromptSession[] | undefined
  readonly commands?: readonly PromptCommand[] | undefined
}

export interface PromptExpansion {
  readonly mentions?: ResolvedMention[]
  readonly skills?: PromptSkill[]
  readonly agents?: PromptAgent[]
  readonly sessions?: PromptSession[]
  readonly context?: string
}

/** 展开一次输入里的所有引用；解析不到的条目直接忽略，不让整条消息失败。 */
export async function expandPromptInput(
  sessionId: string,
  requested: PromptExpansionRequest,
  content: readonly ContentPart[],
  deps: PromptExpansionDeps,
): Promise<PromptExpansion> {
  const contexts: string[] = []
  let resolvedMentions: ResolvedMention[] | undefined
  if (requested.mentions && requested.mentions.length > 0 && deps.mentions) {
    const expanded = await deps.mentions.expand({ sessionId, mentions: [...requested.mentions] })
    resolvedMentions = expanded.mentions
    if (expanded.context !== undefined) contexts.push(expanded.context)
  }

  const skillExpansion =
    requested.skills === undefined || requested.skills.length === 0
      ? { skills: [], context: undefined }
      : expandPromptSkills(deps.skills.catalog?.(sessionId) ?? [], requested.skills)
  if (skillExpansion.context !== undefined) contexts.push(skillExpansion.context)

  for (const command of requested.commands ?? []) {
    const expanded = deps.slashCommands?.expand(sessionId, command)
    if (expanded?.context !== undefined) contexts.push(expanded.context)
  }

  // 只能点名当前 Agent 的委派白名单里的目标：名单外的名字照旧只是文字，
  // 不再让模型去调用一个会被拒绝的 delegate。
  const agentExpansion = expandPromptAgents(
    requested.agents === undefined || requested.agents.length === 0
      ? []
      : (deps.agents.list({ sessionId }).agents as readonly AgentSummary[]),
    requested.agents ?? [],
    requested.agents === undefined || requested.agents.length === 0
      ? undefined
      : await deps.commands.delegationTargets({ sessionId }),
  )
  if (agentExpansion.context !== undefined) contexts.push(agentExpansion.context)

  const sessionExpansion =
    requested.sessions === undefined || requested.sessions.length === 0
      ? { sessions: [], context: undefined }
      : expandPromptSessions((await deps.commands.list({})).sessions, sessionId, requested.sessions)
  if (sessionExpansion.context !== undefined) contexts.push(sessionExpansion.context)

  // 文件附件（ADR-0052）：发送时抽取文字，作为这一轮输入的快照落库。
  const files = content.filter((part) => part.type === 'file')
  if (deps.attachments !== undefined && files.length > 0) {
    const attachmentContext = await deps.attachments.expand(files)
    if (attachmentContext !== undefined) contexts.push(attachmentContext)
  }

  return {
    ...(resolvedMentions !== undefined && resolvedMentions.length > 0
      ? { mentions: resolvedMentions }
      : {}),
    ...(skillExpansion.skills.length > 0 ? { skills: skillExpansion.skills } : {}),
    ...(agentExpansion.agents.length > 0 ? { agents: agentExpansion.agents } : {}),
    ...(sessionExpansion.sessions.length > 0 ? { sessions: sessionExpansion.sessions } : {}),
    ...(contexts.length > 0 ? { context: contexts.join('\n\n') } : {}),
  }
}
