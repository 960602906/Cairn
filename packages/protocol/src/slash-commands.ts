/**
 * 用户自定义斜杠命令（M13-02）：项目 `.cairn/commands/**\/*.md` 与全局 `~/.cairn/commands/**\/*.md`
 * 单文件模板，支持 `$ARGUMENTS` / `$1..$9` 替换。
 *
 * 命名优先级：内置 24 条 > 项目级 > 全局级 > Skills。命令模板只作为用户主动输入 `/name` 后
 * 触发的提示词文本，不自动执行脚本。
 */
import { z } from 'zod'
import { PromptMode } from './plan.js'

/** 内置 `/` 指令名（渲染层 `composer-commands.ts` 的同一份清单；不可被自定义命令覆盖）。 */
export const BUILTIN_SLASH_COMMAND_NAMES = [
  'help',
  'plan',
  'goal',
  'btw',
  'effort',
  'model',
  'agent',
  'permissions',
  'context',
  'status',
  'stop',
  'compact',
  'undo',
  'new',
  'clear',
  'rename',
  'search',
  'files',
  'diff',
  'brief',
  'memory',
  'delegation',
  'settings',
  'mcp',
  'skills',
  'providers',
] as const

/** 自定义命令来源；内置与技能由渲染层合并。 */
export const SlashCommandSource = z.enum(['project', 'global', 'plugin'])
export type SlashCommandSource = z.infer<typeof SlashCommandSource>

export const SlashCommandSummary = z.object({
  /** 单层 `name` 或子目录 `dir:name`。 */
  name: z.string().min(1).max(64),
  description: z.string().max(500),
  /** 参数提示（frontmatter `argumentHint`）。 */
  argumentHint: z.string().max(100).optional(),
  /** 声明本轮模式（frontmatter `mode`）；仅空闲 / 新对话时生效。 */
  mode: PromptMode.optional(),
  source: SlashCommandSource,
  /** 同名更高优先级命令（含内置命令）已胜出。 */
  shadowed: z.boolean(),
  projectId: z.string().min(1).optional(),
})
export type SlashCommandSummary = z.infer<typeof SlashCommandSummary>

export const SlashCommandList = z.object({ commands: z.array(SlashCommandSummary) })
export type SlashCommandList = z.infer<typeof SlashCommandList>

/** 一次输入里点名的自定义命令；主进程按当前项目查找模板并展开。 */
export const PromptCommand = z.object({
  name: z.string().min(1).max(64),
  args: z.string().max(4000),
})
export type PromptCommand = z.infer<typeof PromptCommand>

export const MAX_PROMPT_COMMANDS = 4
