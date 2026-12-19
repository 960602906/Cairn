/**
 * 空闲记忆维护（M10-04，ADR-0062 §5.3）：应用启动一段时间后、之后每隔一段时间合并近重复条目并衰减
 * 长期未用的低分条目。只在主进程运行；失败只记日志，不影响会话。
 *
 * 不使用 `setInterval` 直接调用服务，便于测试替换时钟与确认错误被吞掉。
 */
import type { ConsolidationResult } from './memory-service.js'

export interface MemoryMaintenanceOptions {
  readonly consolidate: () => ConsolidationResult
  /** 首次运行前的等待，默认 60 秒，避开启动高峰。 */
  readonly initialDelayMs?: number
  /** 之后每次运行的间隔，默认 6 小时。 */
  readonly intervalMs?: number
  readonly onError?: (error: unknown) => void
}

export interface MemoryMaintenanceService {
  /** 立即整理一次（测试或退出前使用）；错误交给 `onError`。 */
  run(): void
  stop(): void
}

const SIX_HOURS = 6 * 60 * 60 * 1000

export function createMemoryMaintenanceService(
  options: MemoryMaintenanceOptions,
): MemoryMaintenanceService {
  const run = (): void => {
    try {
      options.consolidate()
    } catch (error) {
      options.onError?.(error)
    }
  }
  const initial = setTimeout(run, options.initialDelayMs ?? 60_000)
  const interval = setInterval(run, options.intervalMs ?? SIX_HOURS)
  // 后台维护不阻止应用退出。
  initial.unref?.()
  interval.unref?.()
  return {
    run,
    stop() {
      clearTimeout(initial)
      clearInterval(interval)
    },
  }
}
