import { z } from 'zod'
import { Id, Timestamp } from './common.js'

export const BackgroundCommandStatus = z.enum([
  'running',
  'stopping',
  'exited',
  'stopped',
  'timed_out',
  'failed',
  'interrupted',
])
export type BackgroundCommandStatus = z.infer<typeof BackgroundCommandStatus>

export const BackgroundCommand = z.object({
  commandId: Id,
  sessionId: Id,
  runId: Id,
  command: z.string().min(1),
  cwd: z.string().min(1),
  startedAt: Timestamp,
  endedAt: Timestamp.optional(),
  exitCode: z.number().int().nullable().optional(),
  status: BackgroundCommandStatus,
})
export type BackgroundCommand = z.infer<typeof BackgroundCommand>

export const CommandOutputChunk = z.object({
  stream: z.enum(['stdout', 'stderr']),
  text: z.string(),
})
export type CommandOutputChunk = z.infer<typeof CommandOutputChunk>
export const BackgroundCommandOutput = z.object({
  command: BackgroundCommand,
  chunks: z.array(CommandOutputChunk),
  omittedChars: z.number().int().nonnegative(),
  omittedAt: z.number().int().nonnegative().optional(),
})
export type BackgroundCommandOutput = z.infer<typeof BackgroundCommandOutput>

/**
 * 后台命令输出的推送（M11-03）：`offset` 是这批 chunks 在完整输出中的起始字符位置。
 * 客户端按 offset 连续追加；缺口或落后于保留区时重新读取 `command.output` 快照。
 */
export const CommandOutputPush = z.object({
  commandId: Id,
  offset: z.number().int().nonnegative(),
  chunks: z.array(CommandOutputChunk),
  done: z.boolean(),
})
export type CommandOutputPush = z.infer<typeof CommandOutputPush>
