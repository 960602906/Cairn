import type { SessionView } from '@cairn/core'

/** 分叉应包含的最后一个事件序号（含该轮 `turn.completed` 与检查点）。 */
export function forkUpToSeqForTurn(
  view: SessionView,
  runId: string,
  turnId: string,
): number | undefined {
  const fromMap = view.turnEndSeqs?.[turnId]
  if (fromMap !== undefined) return fromMap
  let max = 0
  let found = false
  for (const message of view.messages) {
    if (message.runId !== runId || message.turnId !== turnId) continue
    found = true
    max = Math.max(max, message.seq)
  }
  for (const checkpoint of view.checkpoints) {
    if (checkpoint.runId !== runId || checkpoint.turnId !== turnId) continue
    found = true
    max = Math.max(max, checkpoint.seq)
  }
  return found ? max : undefined
}
