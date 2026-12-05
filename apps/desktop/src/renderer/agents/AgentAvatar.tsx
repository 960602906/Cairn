/**
 * Agent 图标（M3-12，管理界面 §3.2）：分类色底 + 图标；内置编程助手用代码图标。
 * 颜色只接受设计令牌里的分类名，未知名字按 accent 处理。
 * `icon` 可为编辑器令牌、官方插件 `agent.icon` 扩展令牌，或已解析的 https/data 图片。
 */
import { isIconUrl } from '@cairn/core'
import {
  Bot,
  Braces,
  Bug,
  Code,
  FileText,
  Globe,
  ListChecks,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useState } from 'react'
import { PluginIconImage, usePluginIconUrl } from './plugin-icon.js'
import { cn } from '../ui/index.js'

const ICONS = {
  code: Code,
  bot: Bot,
  braces: Braces,
  bug: Bug,
  globe: Globe,
  shield: ShieldCheck,
  sparkles: Sparkles,
  'list-checks': ListChecks,
  'file-text': FileText,
} as const

const COLORS: Readonly<Record<string, string>> = {
  'agent-blue': 'bg-accent-soft text-accent',
  'agent-green': 'bg-ok-soft text-ok',
  'agent-amber': 'bg-warn-soft text-warn',
  'agent-red': 'bg-danger-soft text-danger',
}

export function AgentAvatar({
  icon,
  color,
  size = 32,
  className,
}: {
  readonly icon?: string | undefined
  readonly color?: string | undefined
  readonly size?: number
  readonly className?: string
}) {
  const [imageBroken, setImageBroken] = useState(false)
  const colorClass = COLORS[color ?? 'agent-blue'] ?? COLORS['agent-blue']
  const glyphSize = Math.round(size * 0.52)
  // https 图标由主进程取回成 data:（CSP 不允许直接加载远程图片）；data: 图标原样使用。
  const iconUrl = usePluginIconUrl(icon && isIconUrl(icon) ? { icon } : undefined)

  if (iconUrl !== undefined && !imageBroken) {
    return (
      <span
        aria-hidden
        style={{ width: size, height: size }}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-[10px]',
          colorClass,
          className,
        )}
      >
        <PluginIconImage
          url={iconUrl}
          onError={() => setImageBroken(true)}
          style={{ width: glyphSize, height: glyphSize }}
          className="object-contain"
        />
      </span>
    )
  }

  const Icon = (icon && ICONS[icon as keyof typeof ICONS]) || Bot
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-[10px]',
        colorClass,
        className,
      )}
    >
      <Icon style={{ width: Math.round(size * 0.5), height: Math.round(size * 0.5) }} />
    </span>
  )
}

/** 色块预览用的实心分类色；值仍只来自设计令牌里的分类名。 */
const COLOR_SWATCHES: Readonly<Record<string, string>> = {
  'agent-blue': 'bg-accent',
  'agent-green': 'bg-ok',
  'agent-amber': 'bg-warn',
  'agent-red': 'bg-danger',
}

export type AgentIconName = keyof typeof ICONS
export type AgentColorName = keyof typeof COLORS

/** 自定义 Agent 编辑器可选的图标（不含仅官方插件使用的扩展令牌）。 */
const EDITOR_ICONS = {
  code: Code,
  bot: Bot,
  braces: Braces,
  bug: Bug,
  globe: Globe,
  shield: ShieldCheck,
  sparkles: Sparkles,
} as const

export type AgentEditorIconName = keyof typeof EDITOR_ICONS

export const AGENT_ICON_NAMES = Object.keys(EDITOR_ICONS) as AgentEditorIconName[]
export const AGENT_COLOR_NAMES = Object.keys(COLORS) as AgentColorName[]
/** 供图标选择器渲染可选图标，避免再维护一份图标库。 */
export const AGENT_ICONS = EDITOR_ICONS
export const AGENT_COLOR_SWATCHES = COLOR_SWATCHES as Readonly<Record<AgentColorName, string>>
