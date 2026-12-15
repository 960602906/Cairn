/**
 * 安全模式与崩溃循环判定（M12-02，ADR-0065）：
 * - `<userData>/crash-state.json` 记录启动时间、正常退出与致命异常时间戳，写入采用临时文件 + 原子替换；
 * - 10 分钟内累计 3 次异常启动，下次启动自动进入安全模式；稳定运行 10 分钟或用户手动退出安全模式后清除计数；
 * - 支持 `--safe-mode` 启动参数与 `CAIRN_SAFE_MODE=1` 环境变量手动进入；
 * - 安全模式禁用 GPU 加速、MCP 自动连接、更新自动检查、记忆维护/提取与定时任务，保留会话浏览、检查点、诊断导出与手动检查更新。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SafeModeReason, SafeModeStatus } from '@cairn/protocol'

export const CRASH_LOOP_WINDOW_MS = 10 * 60_000
export const CRASH_LOOP_THRESHOLD = 3
export const SAFE_MODE_STABLE_MS = 10 * 60_000
export const SAFE_MODE_ENV = 'CAIRN_SAFE_MODE'
export const SAFE_MODE_FLAG = '--safe-mode'

export const SAFE_MODE_DISABLED_SERVICES = [
  'gpu',
  'mcp-auto-connect',
  'update-auto-check',
  'memory-maintenance',
  'memory-extract',
  'schedules',
] as const

export interface ActiveLaunch {
  readonly startedAt: number
  readonly recorded?: boolean
}

export interface CrashState {
  readonly abnormalTimestamps: readonly number[]
  readonly activeLaunch?: ActiveLaunch
}

export interface SafeModeController {
  readonly status: () => SafeModeStatus
  readonly recordFatal: (at?: number) => void
  readonly markCleanExit: () => void
  readonly clearHistory: () => void
}

export interface SafeModeOptions {
  readonly file: string
  readonly argv?: readonly string[]
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly now?: () => number
  readonly windowMs?: number
  readonly threshold?: number
  /** 仅评估而不写入状态文件（用于请求单实例锁前的只读 GPU 判定）。 */
  readonly readOnly?: boolean
}

const EMPTY_STATE: CrashState = { abnormalTimestamps: [] }

export function readCrashState(file: string): CrashState {
  if (!existsSync(file)) return EMPTY_STATE
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return EMPTY_STATE
    const obj = parsed as Record<string, unknown>
    const rawTimestamps = Array.isArray(obj['abnormalTimestamps']) ? obj['abnormalTimestamps'] : []
    const abnormalTimestamps = rawTimestamps.filter(
      (item): item is number => typeof item === 'number' && Number.isFinite(item) && item > 0,
    )
    const rawLaunch = obj['activeLaunch']
    let activeLaunch: ActiveLaunch | undefined
    if (typeof rawLaunch === 'object' && rawLaunch !== null && !Array.isArray(rawLaunch)) {
      const launch = rawLaunch as Record<string, unknown>
      if (typeof launch['startedAt'] === 'number' && Number.isFinite(launch['startedAt'])) {
        activeLaunch = {
          startedAt: launch['startedAt'],
          ...(launch['recorded'] === true ? { recorded: true } : {}),
        }
      }
    }
    return activeLaunch ? { abnormalTimestamps, activeLaunch } : { abnormalTimestamps }
  } catch {
    return EMPTY_STATE
  }
}

export function writeCrashState(file: string, state: CrashState): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp.${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
}

function pruneTimestamps(timestamps: readonly number[], now: number, windowMs: number): number[] {
  const cutoff = now - windowMs
  return timestamps.filter((ts) => ts >= cutoff && ts <= now + 60_000)
}

export function isManualSafeMode(
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return argv.includes(SAFE_MODE_FLAG) || env[SAFE_MODE_ENV] === '1'
}

export function stripSafeModeArgs(argv: readonly string[]): string[] {
  return argv.filter((arg) => arg !== SAFE_MODE_FLAG)
}

export function initSafeMode(options: SafeModeOptions): SafeModeController {
  const nowFn = options.now ?? Date.now
  const now = nowFn()
  const windowMs = options.windowMs ?? CRASH_LOOP_WINDOW_MS
  const threshold = options.threshold ?? CRASH_LOOP_THRESHOLD
  const manual = isManualSafeMode(options.argv, options.env)

  let state = readCrashState(options.file)
  const timestamps = [...state.abnormalTimestamps]
  // 上一次启动未正常退出且尚未记录异常时间戳，说明发生了强杀或原生崩溃
  if (state.activeLaunch && !state.activeLaunch.recorded) {
    timestamps.push(state.activeLaunch.startedAt)
  }

  const recent = pruneTimestamps(timestamps, now, windowMs)
  const reason: SafeModeReason | undefined = manual
    ? 'manual'
    : recent.length >= threshold
      ? 'crash_loop'
      : undefined
  const enabled = reason !== undefined

  state = enabled
    ? { abnormalTimestamps: recent }
    : { abnormalTimestamps: recent, activeLaunch: { startedAt: now } }

  if (!options.readOnly) {
    try {
      writeCrashState(options.file, state)
    } catch {
      // 磁盘只读或权限不足时不阻塞主进程启动
    }
  }

  const statusSnapshot: SafeModeStatus = {
    enabled,
    ...(reason ? { reason } : {}),
    recentCrashCount: recent.length,
    disabledServices: enabled ? [...SAFE_MODE_DISABLED_SERVICES] : [],
  }

  const persist = (next: CrashState): void => {
    state = next
    if (options.readOnly) return
    try {
      writeCrashState(options.file, next)
    } catch {
      // 退出或致命阶段写状态失败不二次抛出
    }
  }

  return {
    status: () => statusSnapshot,
    recordFatal(at = nowFn()) {
      if (!state.activeLaunch || state.activeLaunch.recorded) return
      const nextRecent = pruneTimestamps([...state.abnormalTimestamps, at], at, windowMs)
      persist({
        abnormalTimestamps: nextRecent,
        activeLaunch: { startedAt: state.activeLaunch.startedAt, recorded: true },
      })
    },
    markCleanExit() {
      if (!state.activeLaunch) return
      persist({ abnormalTimestamps: state.abnormalTimestamps })
    },
    clearHistory() {
      persist(EMPTY_STATE)
    },
  }
}

let activeSafeMode: SafeModeController | undefined

export function setActiveSafeMode(controller: SafeModeController): void {
  activeSafeMode = controller
}

export function getActiveSafeMode(): SafeModeController {
  return (
    activeSafeMode ?? {
      status: () => ({ enabled: false, recentCrashCount: 0, disabledServices: [] }),
      recordFatal: () => undefined,
      markCleanExit: () => undefined,
      clearHistory: () => undefined,
    }
  )
}
