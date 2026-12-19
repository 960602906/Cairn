/**
 * 会话投影快照缓存（ADR-0064）：防抖生成、读取与失效。
 *
 * 从 `session-manager.ts` 提取，保持行为不变。快照只是缓存，任何失败都不影响会话。
 */
import {
  decodeSessionViewSnapshot,
  encodeSessionView,
  SESSION_VIEW_VERSION,
  type SessionView,
} from '@cairn/core'
import type { Storage } from '@cairn/storage'

/** 与 M11 计划一致：根轮结束后防抖 1 秒，新增不足 200 条持久化事件不重写。 */
export const SNAPSHOT_DELAY_MS = 1_000
export const SNAPSHOT_MIN_EVENTS = 200

export interface SessionViewSnapshotCacheOptions {
  readonly storage: Pick<Storage, 'sessionViewSnapshots'>
  readonly views: ReadonlyMap<string, SessionView>
  /** 会话是否忙碌（运行中或有排队输入）；忙碌时不生成。 */
  readonly isBusy: (sessionId: string) => boolean
  readonly onError?: ((error: unknown) => void) | undefined
}

export interface SessionViewSnapshotCache {
  /** 读取并校验快照；损坏时删除并返回 undefined。 */
  load(sessionId: string): SessionView | undefined
  /** 根轮结束后调用；防抖写入。 */
  schedule(sessionId: string): void
  /** 回退或删除会话时调用：取消待生成任务并删除快照。 */
  invalidate(sessionId: string): void
  /** 退出时清理所有定时器。 */
  shutdown(): void
}

export function createSessionViewSnapshotCache(
  options: SessionViewSnapshotCacheOptions,
): SessionViewSnapshotCache {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let closed = false

  const cancel = (sessionId: string): void => {
    const timer = timers.get(sessionId)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(sessionId)
  }

  const remove = (sessionId: string): void => {
    cancel(sessionId)
    try {
      options.storage.sessionViewSnapshots.delete(sessionId)
    } catch (error) {
      options.onError?.(error)
    }
  }

  const write = (sessionId: string): void => {
    if (closed || options.isBusy(sessionId)) return
    const view = options.views.get(sessionId)
    if (view === undefined || Object.keys(view.live).length > 0) return
    let previousSeq = 0
    try {
      previousSeq = options.storage.sessionViewSnapshots.get(sessionId)?.seq ?? 0
    } catch (error) {
      options.onError?.(error)
    }
    if (view.lastSeq - previousSeq < SNAPSHOT_MIN_EVENTS) return
    try {
      options.storage.sessionViewSnapshots.save({
        sessionId,
        seq: view.lastSeq,
        version: SESSION_VIEW_VERSION,
        payload: encodeSessionView(view),
      })
    } catch (error) {
      // 快照只是缓存：写入失败不影响会话，下一轮结束后再试。
      options.onError?.(error)
    }
  }

  return {
    load(sessionId) {
      let record
      try {
        record = options.storage.sessionViewSnapshots.get(sessionId)
      } catch (error) {
        options.onError?.(error)
        return undefined
      }
      if (record === undefined) return undefined
      const view = decodeSessionViewSnapshot({
        sessionId,
        seq: record.seq,
        version: record.version,
        payload: record.payload,
      })
      if (view === undefined) remove(sessionId)
      return view
    },
    schedule(sessionId) {
      cancel(sessionId)
      timers.set(
        sessionId,
        setTimeout(() => {
          timers.delete(sessionId)
          write(sessionId)
        }, SNAPSHOT_DELAY_MS),
      )
    },
    invalidate: remove,
    shutdown() {
      closed = true
      for (const sessionId of [...timers.keys()]) cancel(sessionId)
    },
  }
}
