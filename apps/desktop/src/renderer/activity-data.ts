/**
 * 活动页的分组与折叠规则（纯函数，便于单测）。
 *
 * 后台命令是全应用共用的历史记录；活动页只把“正在跑的”和“最近结束的”放在默认视图里，
 * 更早的折叠到“显示更早的”，避免几天前退出的命令把页面淹没。
 */
import type { BackgroundCommand } from '@cairn/protocol'

/** 结束超过这个时间的后台命令默认折叠。 */
export const RECENT_COMMAND_WINDOW_MS = 24 * 60 * 60 * 1000
/** 窗口内结束的后台命令最多直接展示的条数。 */
export const RECENT_COMMAND_LIMIT = 5
/** 最近完成默认直接展示的条数。 */
export const RECENT_COMPLETED_LIMIT = 5

export function isCommandRunning(command: BackgroundCommand): boolean {
  return command.status === 'running' || command.status === 'stopping'
}

function commandEnd(command: BackgroundCommand): number {
  return command.endedAt ?? command.startedAt
}

export interface CommandGroups {
  /** 运行中（含正在停止），按启动时间正序。 */
  readonly running: readonly BackgroundCommand[]
  /** 已结束，按结束时间倒序。 */
  readonly finished: readonly BackgroundCommand[]
  /** 默认可见的已结束命令：最近 24 小时内结束的最多 5 条。 */
  readonly recentFinished: readonly BackgroundCommand[]
}

export function groupCommands(commands: readonly BackgroundCommand[], now: number): CommandGroups {
  const running = commands
    .filter(isCommandRunning)
    .sort((a, b) => a.startedAt - b.startedAt || a.commandId.localeCompare(b.commandId))
  const finished = commands
    .filter((command) => !isCommandRunning(command))
    .sort((a, b) => commandEnd(b) - commandEnd(a) || a.commandId.localeCompare(b.commandId))
  const cutoff = now - RECENT_COMMAND_WINDOW_MS
  const recentFinished = finished
    .filter((command) => commandEnd(command) >= cutoff)
    .slice(0, RECENT_COMMAND_LIMIT)
  return { running, finished, recentFinished }
}
