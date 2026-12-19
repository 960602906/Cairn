/** 新对话页的纯模型助手（M11-06 从 NewSession.tsx 拆出）。 */
import { SESSION_TITLE_MAX_LENGTH, type SessionSummary } from '@cairn/protocol'
import { useTicker } from './hooks/use-ticker.js'

/** 文本框最高（px），超过后滚动。 */
export const MAX_TEXTAREA_HEIGHT = 200

export type GreetingPeriod = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night'

export function greetingPeriod(hour: number): GreetingPeriod {
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 14) return 'noon'
  if (hour >= 14 && hour < 18) return 'afternoon'
  if (hour >= 18 && hour < 23) return 'evening'
  return 'night'
}

/** 新对话页「继续」行：当前工作空间里最近更新的会话（不含正在新建的）。 */
export function recentSessionsForProject(
  sessions: readonly SessionSummary[],
  projectPath: string,
  limit = 2,
): readonly SessionSummary[] {
  const path = projectPath.trim()
  if (path === '') return []
  return [...sessions]
    .filter((session) => session.projectPath === path)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit)
}

export function useGreetingPeriod(): GreetingPeriod {
  const now = useTicker(60_000)
  return greetingPeriod(new Date(now).getHours())
}

/**
 * 用首行输入生成会话标题，避免侧栏里全是“未命名会话”。
 * 存完整标题（协议上限），由顶栏 / 侧栏 CSS `truncate` 负责溢出时显示省略号；
 * 不再在存储时硬截到几十个字却不带 “…”，宽屏下看起来像被裁断。
 */
export function titleFromPrompt(text: string, max = SESSION_TITLE_MAX_LENGTH): string {
  const firstLine = text.trim().split(/\r?\n/, 1)[0] ?? ''
  const chars = [...firstLine]
  return (chars.length > max ? chars.slice(0, max).join('') : firstLine).trim()
}
