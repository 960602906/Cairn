/**
 * 共享计时器（M11-03）：渲染层所有“每 N 毫秒刷新一次”的组件都通过这个 hook 订阅。
 *
 * - **共享底层定时器**：同一个 `intervalMs` 只创建一个 `setInterval`，N 个组件订阅同一份心跳，
 *   各自维护自己的 `now`（避免把时间提升到全局导致整页重渲染）。
 * - **窗口隐藏时暂停**：`document.hidden` 时停掉所有定时器；恢复可见时立即触发一次，再重新计时。
 * - **按需启用**：`enabled: false` 时不注册；依赖变化时自动注销 / 注册。
 * - **resetKey**：依赖变化（例如目标 `activeSince`、重试 `deadline`）时立即刷新一次 `now`，
 *   保持迁移前「条件变化先 tick 一次」的语义。
 */
import { useEffect, useState } from 'react'

export interface TickerOptions {
  /** 为 false 时不注册定时器；默认 true。 */
  readonly enabled?: boolean
  /** 变化时立即刷新一次 `now`；用于目标活动起点、重试截止时间等依赖。 */
  readonly resetKey?: unknown
}

interface TickerGroup {
  timer: ReturnType<typeof setInterval> | undefined
  readonly listeners: Set<() => void>
}

const groups = new Map<number, TickerGroup>()
let visibilityBound = false

function isHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden
}

function tickGroup(intervalMs: number): void {
  const group = groups.get(intervalMs)
  if (group === undefined) return
  for (const listener of group.listeners) listener()
}

function stopGroup(intervalMs: number): void {
  const group = groups.get(intervalMs)
  if (group?.timer === undefined) return
  clearInterval(group.timer)
  group.timer = undefined
}

function startGroup(intervalMs: number): void {
  const group = groups.get(intervalMs)
  if (group === undefined || group.timer !== undefined || isHidden()) return
  group.timer = setInterval(() => tickGroup(intervalMs), intervalMs)
}

function onVisibilityChange(): void {
  if (isHidden()) {
    for (const intervalMs of groups.keys()) stopGroup(intervalMs)
    return
  }
  for (const [intervalMs, group] of groups) {
    if (group.listeners.size === 0) continue
    tickGroup(intervalMs)
    startGroup(intervalMs)
  }
}

function bindVisibility(): void {
  if (visibilityBound || typeof document === 'undefined') return
  document.addEventListener('visibilitychange', onVisibilityChange)
  visibilityBound = true
}

/**
 * 返回一个按 `intervalMs` 更新的“现在”。首次渲染立即返回 `Date.now()`。
 */
export function useTicker(intervalMs: number, options: TickerOptions = {}): number {
  const { enabled = true, resetKey } = options
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return
    bindVisibility()
    let group = groups.get(intervalMs)
    if (group === undefined) {
      group = { timer: undefined, listeners: new Set() }
      groups.set(intervalMs, group)
    }
    const listener = () => setNow(Date.now())
    group.listeners.add(listener)
    setNow(Date.now())
    startGroup(intervalMs)

    return () => {
      group!.listeners.delete(listener)
      if (group!.listeners.size > 0) return
      stopGroup(intervalMs)
      groups.delete(intervalMs)
    }
  }, [enabled, intervalMs, resetKey])

  return now
}
