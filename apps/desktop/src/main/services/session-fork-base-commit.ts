/**
 * 会话分叉时解析 Worktree 应检出的 Git 基线提交（M15-05）。
 *
 * `turn_start` 检查点在轮次开始前创建；分叉到已完成的轮次末尾时，若只看 `seq <= upToSeq` 的
 * 最后一个检查点，会得到该轮开始前的文件状态。优先使用同轮 `turn_end`、否则下一轮的 `turn_start`。
 */
import { EventTypes, type PersistedEvent } from '@cairn/protocol'

export function checkpointCommitFromEvent(event: PersistedEvent): string | undefined {
  const payload = event.payload as { commit?: unknown; checkpointId?: unknown }
  if (typeof payload.commit === 'string' && payload.commit.length > 0) return payload.commit
  if (typeof payload.checkpointId === 'string' && payload.checkpointId.length > 0) {
    return payload.checkpointId
  }
  return undefined
}

function findTurnEndCommit(events: readonly PersistedEvent[], turnId: string): string | undefined {
  let turnEndCommit: string | undefined
  for (const event of events) {
    if (event.type !== EventTypes.CHECKPOINT_CREATED || event.turnId !== turnId) continue
    const payload = event.payload as { reason?: unknown }
    if (payload.reason !== 'turn_end') continue
    const commit = checkpointCommitFromEvent(event)
    if (commit !== undefined) turnEndCommit = commit
  }
  return turnEndCommit
}

/**
 * 为 Worktree 检出解析基线提交。
 *
 * @param prefixEvents `seq <= upToSeq` 的事件（分叉对话前缀）
 * @param allEvents 父会话全部事件（用于读取下一轮的 `turn_start` 检查点）
 */
export function resolveForkWorktreeBaseCommit(
  prefixEvents: readonly PersistedEvent[],
  allEvents: readonly PersistedEvent[],
  upToSeq: number,
): string | undefined {
  let lastPrefixCheckpoint: string | undefined
  let completedTurnId: string | undefined
  let completedSeq = -1

  for (const event of prefixEvents) {
    if (event.type === EventTypes.CHECKPOINT_CREATED) {
      const commit = checkpointCommitFromEvent(event)
      if (commit !== undefined) lastPrefixCheckpoint = commit
    }
    if (event.type === EventTypes.TURN_COMPLETED && event.seq <= upToSeq) {
      completedTurnId = event.turnId
      completedSeq = event.seq
    }
  }

  if (completedTurnId !== undefined && completedSeq >= 0 && upToSeq >= completedSeq) {
    const turnEndCommit = findTurnEndCommit(
      [...prefixEvents, ...allEvents.filter((event) => event.seq > upToSeq)],
      completedTurnId,
    )
    if (turnEndCommit !== undefined) return turnEndCommit

    for (const event of allEvents) {
      if (event.seq <= upToSeq) continue
      if (event.type !== EventTypes.CHECKPOINT_CREATED) continue
      const payload = event.payload as { reason?: unknown }
      if (payload.reason !== 'turn_start') continue
      const commit = checkpointCommitFromEvent(event)
      if (commit !== undefined) return commit
    }
  }

  return lastPrefixCheckpoint
}
