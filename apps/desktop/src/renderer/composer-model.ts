/** 输入框的共享模型（M11-06 从 Composer.tsx 拆出）。 */
import type { SessionView } from '@cairn/core'
import { turnCheckpoints, turnNumbers, type RestoreTarget } from './Checkpoints.js'

export type CommandNotice = {
  readonly id: number
  readonly key: string
  readonly tone: 'ok' | 'muted'
  readonly command?: string
  readonly params?: Readonly<Record<string, string>>
}

export const MAX_TEXTAREA_HEIGHT = 200

/** `/undo` 的目标：最后一轮及其检查点；没有可撤销的轮次时为 undefined。 */
export function lastTurnTarget(view: SessionView | undefined): RestoreTarget | undefined {
  if (view === undefined) return undefined
  const turns = turnNumbers(view)
  let last: { turnId: string; turn: number } | undefined
  for (const [turnId, turn] of turns)
    if (last === undefined || turn > last.turn) last = { turnId, turn }
  if (last === undefined) return undefined
  const checkpoint = turnCheckpoints(view).get(last.turnId)
  return checkpoint === undefined
    ? undefined
    : { checkpointId: checkpoint.checkpointId, turn: last.turn, later: false }
}
