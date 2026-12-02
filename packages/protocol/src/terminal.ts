/**
 * 外部终端启动（ADR-0058）：允许用户在偏好的系统终端中打开项目或目录。
 *
 * 与 Agent 执行命令用的 `ShellPreference` 独立：这里只决定点击「在终端中打开」时拉起哪个
 * 桌面终端应用；所有启动均不经过沙箱、不记入会话事件。
 */
import { z } from 'zod'

/** 自定义终端命令的最大长度（字符数）。 */
export const EXTERNAL_TERMINAL_COMMAND_MAX_LENGTH = 512

/**
 * 外部终端预设：
 * - `auto`：按当前平台自动检测常用终端；
 * - macOS：`terminal`、`iterm`、`warp`、`ghostty`、`kitty`、`alacritty`、`wezterm`；
 * - Windows：`wt`、`powershell`、`cmd`、`alacritty`、`wezterm`；
 * - Linux：`gnome-terminal`、`konsole`、`kitty`、`alacritty`、`wezterm`、`warp`、`ghostty`、`xterm`；
 * - `custom`：用户自定义命令模板（支持 `{dir}` 占位符，未写时以目标目录作为工作目录启动）。
 */
export const ExternalTerminalPreset = z.enum([
  'auto',
  'terminal',
  'iterm',
  'warp',
  'ghostty',
  'kitty',
  'alacritty',
  'wezterm',
  'wt',
  'powershell',
  'cmd',
  'gnome-terminal',
  'konsole',
  'xterm',
  'custom',
])
export type ExternalTerminalPreset = z.infer<typeof ExternalTerminalPreset>

/** 当前平台上可供设置页展示的一个外部终端选项。 */
export const ExternalTerminalOption = z.object({
  id: ExternalTerminalPreset,
  /** 终端显示名称（如 `iTerm2`、`Windows Terminal`）；`auto` 与 `custom` 由界面按语言渲染。 */
  label: z.string().min(1).max(64),
  /** 本机是否已检测到该终端；`auto` 与 `custom` 恒为 true。 */
  available: z.boolean(),
})
export type ExternalTerminalOption = z.infer<typeof ExternalTerminalOption>

export const ExternalTerminalInfo = z.object({
  /** `auto` 在当前机器上将选用的终端名称。 */
  detected: z.string().min(1).max(64),
  /** 当前平台支持的选项列表（含 `auto`、平台预设与 `custom`）。 */
  options: z.array(ExternalTerminalOption).min(1),
})
export type ExternalTerminalInfo = z.infer<typeof ExternalTerminalInfo>
