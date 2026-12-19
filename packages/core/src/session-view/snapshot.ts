/**
 * 会话投影快照（ADR-0064）：把 `SessionView` 序列化后缓存，打开长会话时从快照继续归约。
 *
 * 快照只是缓存，事件日志仍是唯一事实来源。版本、会话 id 或 seq 不匹配、结构损坏都返回
 * `undefined`，调用方必须回退到全量归约。
 */
import type { SessionView } from './types.js'

/**
 * 归约结果的序列化版本。任何会改变 `SessionView` 字段或语义的改动都必须提升这个数字，
 * 让旧快照整体失效。
 */
export const SESSION_VIEW_VERSION = 1

export interface SessionViewSnapshotData {
  readonly seq: number
  readonly version: number
  readonly view: SessionView
}

export interface DecodeSessionViewSnapshotInput {
  readonly sessionId: string
  readonly seq: number
  readonly version: number
  readonly payload: string
}

/** 序列化投影。`SessionView` 只包含普通对象、数组与记录，可直接 JSON 化。 */
export function encodeSessionView(view: SessionView): string {
  return JSON.stringify(view)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 只做反序列化所需的形状检查；字段语义由归约器版本保证。 */
function isSessionViewShape(value: unknown, sessionId: string, seq: number): value is SessionView {
  if (!isRecord(value)) return false
  return (
    value.sessionId === sessionId &&
    value.lastSeq === seq &&
    typeof value.archived === 'boolean' &&
    isRecord(value.runs) &&
    Array.isArray(value.runOrder) &&
    Array.isArray(value.messages) &&
    isRecord(value.live) &&
    isRecord(value.tools) &&
    isRecord(value.liveToolOutput) &&
    isRecord(value.usage) &&
    isRecord(value.usageByTurn) &&
    Array.isArray(value.checkpoints) &&
    Array.isArray(value.restores) &&
    Array.isArray(value.plans) &&
    Array.isArray(value.taskLists) &&
    isRecord(value.goals) &&
    Array.isArray(value.goalOrder) &&
    Array.isArray(value.delegations) &&
    Array.isArray(value.memoryProposals) &&
    Array.isArray(value.reviewLoops) &&
    Array.isArray(value.pipelineRuns)
  )
}

/**
 * 反序列化并校验快照；任何不匹配或损坏都返回 `undefined`，不抛错。
 * `seq` 必须等于视图的 `lastSeq`，保证快照代表一个已持久化的事件时点。
 */
export function decodeSessionViewSnapshot(
  input: DecodeSessionViewSnapshotInput,
): SessionView | undefined {
  if (input.version !== SESSION_VIEW_VERSION) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(input.payload)
  } catch {
    return undefined
  }
  return isSessionViewShape(parsed, input.sessionId, input.seq) ? parsed : undefined
}

/**
 * 采用 IPC 已结构克隆的 `view` 对象，避免在渲染层对整棵投影再做 JSON 往返。
 */
export function adoptSessionViewSnapshot(
  sessionId: string,
  snapshot: { readonly seq: number; readonly version: number; readonly view: unknown },
): SessionView | undefined {
  if (snapshot.version !== SESSION_VIEW_VERSION) return undefined
  return isSessionViewShape(snapshot.view, sessionId, snapshot.seq) ? snapshot.view : undefined
}
