/**
 * 内嵌终端（ADR-0063）：用户自有 PTY 的协议与限制。
 *
 * 这些请求/事件只用于渲染进程与主进程之间的实时终端通道，不写入会话事件日志，
 * 也不进入模型上下文。终端以当前用户身份运行，不经过命令沙箱。
 */
import { z } from 'zod'
import { Id } from './common.js'

/** 终端尺寸的下限与上限（列、行）。 */
export const TERMINAL_DIMENSION_MIN = 2
export const TERMINAL_DIMENSION_MAX = 500

/** 单次写入的最大字符数。 */
export const TERMINAL_WRITE_MAX = 64 * 1024

/** 主进程保留、用于重连回放的最大输出字符数。 */
export const TERMINAL_SNAPSHOT_MAX = 256 * 1024

/** `terminal.info` 不可用的原因；界面据此显示具体说明。 */
export const TerminalInfoReason = z.enum(['pty_load_failed', 'shell_not_found', 'service_disabled'])
export type TerminalInfoReason = z.infer<typeof TerminalInfoReason>

export const TerminalInfo = z.object({
  available: z.boolean(),
  /** 只在 `available=false` 时出现。 */
  reason: TerminalInfoReason.optional(),
  /** 将要启动的 Shell 路径；可用时给出。 */
  shell: z.string().min(1).max(4096).optional(),
})
export type TerminalInfo = z.infer<typeof TerminalInfo>

export const TerminalOpenInput = z.object({
  sessionId: Id,
  cols: z.number().int().min(TERMINAL_DIMENSION_MIN).max(TERMINAL_DIMENSION_MAX),
  rows: z.number().int().min(TERMINAL_DIMENSION_MIN).max(TERMINAL_DIMENSION_MAX),
})
export type TerminalOpenInput = z.infer<typeof TerminalOpenInput>

export const TerminalOpenResult = z.object({
  terminalId: Id,
  shell: z.string().min(1).max(4096),
  cwd: z.string().min(1).max(4096),
  /** 同一窗口、同一会话已有终端时为 true；`snapshot` 是最近输出。 */
  reattached: z.boolean(),
  snapshot: z.string().max(TERMINAL_SNAPSHOT_MAX),
})
export type TerminalOpenResult = z.infer<typeof TerminalOpenResult>

export const TerminalWriteInput = z.object({
  terminalId: Id,
  data: z.string().min(1).max(TERMINAL_WRITE_MAX),
})
export type TerminalWriteInput = z.infer<typeof TerminalWriteInput>

export const TerminalResizeInput = z.object({
  terminalId: Id,
  cols: z.number().int().min(TERMINAL_DIMENSION_MIN).max(TERMINAL_DIMENSION_MAX),
  rows: z.number().int().min(TERMINAL_DIMENSION_MIN).max(TERMINAL_DIMENSION_MAX),
})
export type TerminalResizeInput = z.infer<typeof TerminalResizeInput>

export const TerminalCloseInput = z.object({
  terminalId: Id,
})
export type TerminalCloseInput = z.infer<typeof TerminalCloseInput>

export const TerminalDataEvent = z.object({
  terminalId: Id,
  data: z.string().min(1).max(TERMINAL_WRITE_MAX),
})
export type TerminalDataEvent = z.infer<typeof TerminalDataEvent>

export const TerminalExitEvent = z.object({
  terminalId: Id,
  exitCode: z.number().int(),
  /** node-pty 给出的信号编号；正常退出时省略或为 0。 */
  signal: z.number().int().optional(),
})
export type TerminalExitEvent = z.infer<typeof TerminalExitEvent>

/** 终端相关错误码；界面按错误码显示文案。 */
export const TerminalErrorCode = {
  unavailable: 'terminal.unavailable',
  notFound: 'terminal.not_found',
  forbidden: 'terminal.forbidden',
  capacity: 'terminal.capacity',
  sessionNotFound: 'terminal.session_not_found',
  invalidCwd: 'terminal.invalid_cwd',
  invalidSize: 'terminal.invalid_size',
} as const
export type TerminalErrorCode = (typeof TerminalErrorCode)[keyof typeof TerminalErrorCode]
