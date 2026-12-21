/**
 * 新对话首页与会话内输入框共用的指令逻辑（#163 之后的对齐）。
 *
 * 会话页可以把 `/files` 等指令交给右侧面板，新对话页还没有会话，只能识别 `/plan` 与 `/goal`；
 * 两边共用「可用指令 → 面板 → 草稿解析 → 发送参数」这段代码，避免新对话页漏掉技能、
 * 高亮和发送时的 skills 负载。
 */
import type {
  AgentSummary,
  PromptAgent,
  PromptCommand,
  PromptMode,
  PromptSession,
  SessionSummary,
  SkillSummary,
  SlashCommandSummary,
} from '@cairn/protocol'
import { BUILTIN_SLASH_COMMAND_NAMES } from '@cairn/protocol'
import { BUILTIN_SKILL_ALIASES } from '@cairn/core'
import { agentName, localized } from './agents/model.js'
import {
  COMPOSER_COMMANDS,
  composerCommandQuery,
  filterComposerCommands,
  parseComposerCommand,
  type ComposerCommandArgs,
} from './composer-commands.js'
import {
  extractAgents,
  extractSessions,
  mentionText,
  type MentionSession,
} from './composer-tokens.js'
import type { SessionPanel } from './SessionPanels.js'
import type { SettingsSection } from './settings/SettingsPage.js'

export type ComposerCommandSource = 'builtin' | 'project' | 'global' | 'skill'

export interface AvailableComposerCommand {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly args: ComposerCommandArgs
  readonly kind: 'command' | 'skill'
  readonly source?: ComposerCommandSource
  readonly skill?: string | undefined
  readonly argumentHint?: string | undefined
  readonly mode?: PromptMode | undefined
  readonly panel?: SessionPanel | undefined
  readonly settings?: SettingsSection | undefined
  readonly unavailable?: string | undefined
}

export interface CommandActions {
  /** 运行中执行某些指令时不可用；新对话页省略。 */
  readonly active?: boolean | undefined
  /** `/files` 等打开右侧面板；没有时这些指令不出现。 */
  readonly onOpenPanel?: ((panel: SessionPanel) => void) | undefined
  /** `/new`、`/clear`；没有时指令不出现。 */
  readonly onNewChat?: (() => void) | undefined
  /** `/settings`、`/mcp` 等；没有时这些指令不出现。 */
  readonly onOpenSettings?: ((section: SettingsSection) => void) | undefined
  /** `/search`；没有时指令不出现。 */
  readonly onOpenSearch?: (() => void) | undefined
  readonly modelMenuDisabled?: boolean | undefined
  /** 有可撤销的轮次；没有时 `/undo` 不可用。 */
  readonly undoAvailable?: boolean | undefined
}

/**
 * 内置指令 + 已启用的项目 / 本机技能。新对话页只保留能在会话创建前执行的指令：
 * `/plan`、`/goal` 和技能；其余指令要等会话与右侧工作台存在之后才有意义。
 */
export function availableCommands(
  skills: readonly SkillSummary[],
  t: (key: string) => string,
  actions: CommandActions = {},
  includeSessionCommands = true,
  slashCommands: readonly SlashCommandSummary[] = [],
): readonly AvailableComposerCommand[] {
  const builtinNames = new Set<string>(BUILTIN_SLASH_COMMAND_NAMES)
  const commands: AvailableComposerCommand[] = COMPOSER_COMMANDS.filter((command) => {
    // 新对话页：`/plan`、`/goal` 可执行；`/agent` 打开选择器。其余会话内指令等创建后再用。
    if (!includeSessionCommands) {
      return command.id === 'plan' || command.id === 'goal' || command.id === 'agent'
    }
    if (command.panel !== undefined) return actions.onOpenPanel !== undefined
    if (command.id === 'new' || command.id === 'clear') return actions.onNewChat !== undefined
    if (command.id === 'search') return actions.onOpenSearch !== undefined
    if (command.id === 'settings' || command.settings !== undefined)
      return actions.onOpenSettings !== undefined
    return true
  }).map((command) => ({
    ...command,
    kind: 'command' as const,
    source: 'builtin' as const,
    description: t(command.descriptionKey),
    unavailable:
      command.idleOnly === true && actions.active === true
        ? 'composer.command.unavailable.running'
        : command.id === 'model' && actions.modelMenuDisabled === true
          ? 'composer.command.unavailable.model'
          : command.id === 'undo' && actions.undoAvailable !== true
            ? 'composer.command.unavailable.undo'
            : command.id === 'stop' && actions.active !== true
              ? 'composer.command.unavailable.idle'
              : undefined,
  }))
  const customCommands: readonly AvailableComposerCommand[] = slashCommands
    .filter((command) => !command.shadowed && !builtinNames.has(command.name))
    .map((command) => ({
      id: `slash:${command.source}:${command.name}`,
      name: command.name,
      description: command.description,
      args: 'text',
      kind: 'command',
      source: command.source,
      ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
      ...(command.mode === undefined ? {} : { mode: command.mode }),
    }))
  const customNames = new Set(customCommands.map((command) => command.name))
  const skillCommands: AvailableComposerCommand[] = skills
    .filter(
      (skill) =>
        skill.enabled &&
        !skill.shadowed &&
        !builtinNames.has(skill.name) &&
        !customNames.has(skill.name),
    )
    .map((skill) => ({
      id: `skill:${skill.name}`,
      name: skill.name,
      description: skill.description,
      args: 'text' as const,
      kind: 'skill' as const,
      source: 'skill' as const,
      skill: skill.name,
    }))
  const bySkillName = new Map(
    skillCommands.map((command) => [command.skill ?? command.name, command]),
  )
  const aliasCommands = Object.entries(BUILTIN_SKILL_ALIASES).flatMap(([legacy, current]) => {
    const target = bySkillName.get(current)
    if (target === undefined || skillCommands.some((command) => command.name === legacy)) {
      return []
    }
    return [
      {
        ...target,
        id: `skill-alias:${legacy}`,
        name: legacy,
        description: `${target.description} (${legacy})`,
      },
    ]
  })
  return [...commands, ...customCommands, ...skillCommands, ...aliasCommands]
}

/** 面板只在草稿是一个 `/` 词时打开，按「内置 / 技能」分组并依相关度排序。 */
export function commandPanel(
  text: string,
  commands: readonly AvailableComposerCommand[],
  dismissed: string | null,
  index: number,
): {
  readonly open: boolean
  readonly query: string | null
  readonly filtered: readonly AvailableComposerCommand[]
  readonly activeIndex: number
} {
  const query = composerCommandQuery(text)
  const open = query !== null && dismissed !== text
  const filtered =
    query === null || !open
      ? []
      : [
          ...filterComposerCommands(
            commands.filter((command) => command.kind === 'command'),
            query,
          ),
          ...filterComposerCommands(
            commands.filter((command) => command.kind === 'skill'),
            query,
          ),
        ]
  return {
    open,
    query,
    filtered,
    activeIndex: filtered.length === 0 ? -1 : Math.min(index, filtered.length - 1),
  }
}

export interface ParsedPrompt {
  /** 去掉 `/技能名`、`/plan 任务` 或 `/goal 任务` 之后要发送的任务描述。 */
  readonly draft: string
  readonly plan: boolean
  readonly goal: boolean
  /** `/技能名` 选中时随第一条消息一起发出。 */
  readonly skills: readonly string[]
  /** 自定义 `/` 命令（M13-02）：原始输入留在消息正文，主进程展开模板。 */
  readonly command?: PromptCommand | undefined
  readonly commandMode?: PromptMode | undefined
  /** `/plan` 或 `/goal` 不带任务时只切换对应模式，不创建会话。 */
  readonly toggleOnly: boolean
  /** 只补全草稿为 `/技能名 `，不发送（技能后面还需要任务描述）。 */
  readonly complete?: string
}

/** 新对话页可以直接执行的指令：其余会话内指令要等会话创建后才能用。 */
const NEW_SESSION_COMMANDS = new Set(['plan', 'goal', 'agent'])

/**
 * `/xxx` 是否是只有会话内才能用的指令；是时返回指令 id（例如 `help`、`settings`）。
 * 新对话页据此提示先创建会话，而不是把整行当成普通消息发给模型。
 */
export function sessionOnlyCommand(text: string): string | undefined {
  const parsed = parseComposerCommand(text, COMPOSER_COMMANDS)
  if (parsed === undefined || NEW_SESSION_COMMANDS.has(parsed.command.id)) return undefined
  return parsed.command.id
}

export interface PromptModeFlags {
  readonly planMode: boolean
  readonly goalMode: boolean
}

/**
 * 解析发送动作：普通草稿、`/plan 任务`、`/goal 任务`、`/技能名 任务`。未知 `/xxx` 按普通消息发送。
 * 新对话页传递当前的 plan/goal 开关；会话页由指令执行器处理其余指令。
 * 计划与目标互斥：带 `/plan` 时 goal 为 false，带 `/goal` 时 plan 为 false。
 */
export function parsePrompt(
  text: string,
  commands: readonly AvailableComposerCommand[],
  modes: boolean | PromptModeFlags,
): ParsedPrompt {
  const flags: PromptModeFlags =
    typeof modes === 'boolean' ? { planMode: modes, goalMode: false } : modes
  const parsed = parseComposerCommand(text, commands)
  if (parsed?.command.id === 'plan' && parsed.args === '') {
    return { draft: '', plan: !flags.planMode, goal: false, skills: [], toggleOnly: true }
  }
  if (parsed?.command.id === 'plan') {
    return { draft: parsed.args, plan: true, goal: false, skills: [], toggleOnly: false }
  }
  if (parsed?.command.id === 'goal' && parsed.args === '') {
    return { draft: '', plan: false, goal: !flags.goalMode, skills: [], toggleOnly: true }
  }
  if (parsed?.command.id === 'goal') {
    return { draft: parsed.args, plan: false, goal: true, skills: [], toggleOnly: false }
  }
  if (parsed?.command.source === 'project' || parsed?.command.source === 'global') {
    return {
      draft: text,
      skills: [],
      toggleOnly: false,
      command: { name: parsed.command.name, args: parsed.args },
      commandMode: parsed.command.mode,
      plan: parsed.command.mode === undefined ? flags.planMode : parsed.command.mode === 'plan',
      goal: parsed.command.mode === undefined ? flags.goalMode : false,
    }
  }
  if (parsed?.command.kind === 'skill') {
    return parsed.args === ''
      ? {
          draft: '',
          plan: flags.planMode,
          goal: flags.goalMode,
          skills: [],
          toggleOnly: false,
          complete: `/${parsed.command.name} `,
        }
      : {
          draft: parsed.args,
          plan: flags.planMode,
          goal: flags.goalMode,
          skills: [parsed.command.skill ?? parsed.command.name],
          toggleOnly: false,
        }
  }
  return {
    draft: text,
    plan: flags.planMode,
    goal: flags.goalMode,
    skills: [],
    toggleOnly: false,
  }
}

/** 把拖进来或选中的路径插到光标处：选中位置被引用替换，光标落在引用后面。 */
export function insertMention(
  text: string,
  start: number,
  end: number,
  path: string,
  kind: 'file' | 'dir',
): { readonly text: string; readonly caret: number } {
  const inserted = mentionText(path, kind)
  return { text: text.slice(0, start) + inserted + text.slice(end), caret: start + inserted.length }
}

/**
 * `@Agent` 菜单候选：按当前语言取名称与说明；`delegateIds` 给出时只保留可委派的 Agent。
 * 新对话页与会话内输入框共用。
 */
export interface MentionAgent {
  readonly agentId: string
  readonly name: string
  /** 只在候选菜单里显示，不会插入草稿。 */
  readonly description: string
}

export function agentMentionOptions(
  agents: readonly AgentSummary[],
  language: string,
  delegateIds?: readonly string[],
): MentionAgent[] {
  return agents
    .filter(
      (agent) =>
        !agent.archived && (delegateIds === undefined || delegateIds.includes(agent.agentId)),
    )
    .map((agent) => ({
      agentId: agent.agentId,
      name: agentName(agent, language),
      description: localized(agent.description, language, ''),
    }))
}

/** 草稿里可识别的 `@名称`：中英文名称都登记，同名的后一个覆盖前一个。 */
export function agentMentionCandidates(
  agents: readonly AgentSummary[],
  delegateIds?: readonly string[],
): Pick<MentionAgent, 'agentId' | 'name'>[] {
  const byName = new Map<string, Pick<MentionAgent, 'agentId' | 'name'>>()
  for (const agent of agents) {
    if (agent.archived) continue
    if (delegateIds !== undefined && !delegateIds.includes(agent.agentId)) continue
    for (const candidate of [agent.name['zh-CN'], agent.name['en-US']]) {
      const name = candidate?.trim()
      if (name !== undefined && name !== '') byName.set(name, { agentId: agent.agentId, name })
    }
  }
  return [...byName.values()]
}

/**
 * `@会话` 候选：只列同一项目、未归档的其他会话；同名标题用短 sessionId 区分，
 * 未命名时直接用 sessionId。`stored` 用来兼容编辑旧消息时已改名的目标会话。
 */
export function sessionMentionCandidates(
  sessions: readonly SessionSummary[],
  currentSessionId: string | undefined,
  projectPath: string | undefined,
  stored: readonly PromptSession[] = [],
): MentionSession[] {
  const eligible =
    projectPath === undefined
      ? []
      : sessions.filter(
          (session) =>
            session.sessionId !== currentSessionId &&
            session.status !== 'archived' &&
            session.projectPath === projectPath,
        )
  const counts = new Map<string, number>()
  for (const session of eligible) {
    const base = session.title.trim() || session.sessionId
    counts.set(base, (counts.get(base) ?? 0) + 1)
  }
  const result: MentionSession[] = []
  const seen = new Set<string>()
  for (const session of eligible) {
    const base = session.title.trim() || session.sessionId
    const title = session.title.trim() || session.sessionId
    const name = (counts.get(base) ?? 0) > 1 ? `${base} (${session.sessionId.slice(0, 8)})` : base
    seen.add(session.sessionId)
    result.push({ sessionId: session.sessionId, name, title })
  }
  const storedSeen = new Set<string>()
  for (const item of stored) {
    if (storedSeen.has(item.sessionId)) continue
    storedSeen.add(item.sessionId)
    const existing = result.find((candidate) => candidate.sessionId === item.sessionId)
    if (existing !== undefined) {
      if (existing.name !== item.title && existing.title !== item.title) {
        const aliases = [...(existing.aliases ?? []), item.title]
        result[result.indexOf(existing)] = { ...existing, aliases }
      }
      continue
    }
    if (seen.has(item.sessionId)) continue
    seen.add(item.sessionId)
    result.push({
      sessionId: item.sessionId,
      name: item.title,
      title: item.title,
      aliases: [item.sessionId],
    })
  }
  return result
}

/** 会话列表尚未加载完成时的稳定空数组，避免 selector 每次返回新引用。 */
export const EMPTY_SESSIONS: readonly SessionSummary[] = []

export interface ComposerMentionModelInput {
  readonly agents: readonly AgentSummary[]
  readonly delegateIds?: readonly string[] | undefined
  readonly sessions: readonly SessionSummary[]
  readonly currentSessionId: string | undefined
  readonly projectPath: string | undefined
  readonly language: string
}

export interface ComposerPromptReferences {
  readonly agents: PromptAgent[]
  readonly agentNames: string[]
  readonly sessions?: PromptSession[]
  readonly sessionNames?: string[]
}

/** 输入框的 `@` 候选与发送时的引用提取；从 Composer 拆出以保持组件文件精简。 */
export function composerMentionModel(input: ComposerMentionModelInput) {
  const agentOptions = agentMentionOptions(input.agents, input.language, input.delegateIds)
  const agentMentions = agentMentionCandidates(input.agents, input.delegateIds)
  const sessionMentions = sessionMentionCandidates(
    input.sessions,
    input.currentSessionId,
    input.projectPath,
  )
  return {
    agentOptions,
    sessionMentions,
    referencesOf: (draft: string): ComposerPromptReferences => ({
      agents: extractAgents(draft, agentMentions),
      agentNames: agentMentions.map((item) => item.name),
      ...(sessionMentions.length > 0
        ? {
            sessions: extractSessions(draft, sessionMentions),
            sessionNames: sessionMentions.flatMap((item) => [item.name, item.sessionId]),
          }
        : {}),
    }),
  }
}

/**
 * 同步输入框高度：未超过上限时隐藏纵向滚动条，避免小数行高（如 15px * 1.75）
 * 与整数 `scrollHeight` 之间差出的亚像素在空框时也画出滚动条。
 */
export function syncTextareaHeight(el: HTMLTextAreaElement, maxHeight: number): void {
  el.style.height = 'auto'
  const contentHeight = el.scrollHeight
  el.style.height = `${Math.min(contentHeight, maxHeight)}px`
  el.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden'
}
