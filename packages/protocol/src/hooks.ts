/** 用户生命周期 Hooks（ADR-0069，M13-04）的配置契约。 */
import { z } from 'zod'

export const HOOK_EVENTS = ['beforeToolCall', 'afterToolCall', 'beforeTurn', 'afterTurn'] as const
export const HookEvent = z.enum(HOOK_EVENTS)
export type HookEvent = z.infer<typeof HookEvent>

export const HookConfigSchema = z.object({
  event: HookEvent,
  command: z.string().min(1).max(8_000),
  matcher: z.string().max(1_000).optional(),
  timeoutMs: z.number().int().min(100).max(60_000).optional(),
  allowUnattended: z.boolean().optional(),
  enabled: z.boolean().optional(),
})
export type HookConfig = z.infer<typeof HookConfigSchema>

/** 一条 Hook 的来源，用于设置页只读展示。 */
export const HookSourceSchema = z.object({
  source: z.enum(['global', 'project']),
  path: z.string(),
  hooks: z.array(HookConfigSchema),
})
export type HookSource = z.infer<typeof HookSourceSchema>
