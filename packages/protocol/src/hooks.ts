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

export const HookScope = z.enum(['global', 'project'])
export type HookScope = z.infer<typeof HookScope>

export const HookWriteInput = z.object({
  source: HookScope,
  event: HookEvent,
  command: z.string().min(1).max(8_000),
  matcher: z.string().max(1_000).optional(),
  timeoutMs: z.number().int().min(100).max(60_000).optional(),
  allowUnattended: z.boolean().optional(),
  enabled: z.boolean().optional(),
})
export type HookWriteInput = z.infer<typeof HookWriteInput>

export const HookPatchInput = z
  .object({
    hookId: z.string().min(1).max(64),
    fingerprint: z.string().min(1).max(128),
    event: HookEvent.optional(),
    command: z.string().min(1).max(8_000).optional(),
    matcher: z.string().max(1_000).optional(),
    timeoutMs: z.number().int().min(100).max(60_000).optional(),
    allowUnattended: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.event !== undefined ||
      value.command !== undefined ||
      value.matcher !== undefined ||
      value.timeoutMs !== undefined ||
      value.allowUnattended !== undefined ||
      value.enabled !== undefined,
    { message: 'patch requires at least one field to change' },
  )
export type HookPatchInput = z.infer<typeof HookPatchInput>

export const HookAgentEntry = z.object({
  hookId: z.string().min(1).max(64),
  source: HookScope,
  event: HookEvent,
  command: z.string().min(1),
  matcher: z.string().optional(),
  timeoutMs: z.number().int().optional(),
  allowUnattended: z.boolean().optional(),
  enabled: z.boolean().optional(),
  loaded: z.boolean(),
})
export type HookAgentEntry = z.infer<typeof HookAgentEntry>

export const HookAgentSkipped = z.object({
  hookId: z.string().min(1).max(64),
  source: HookScope,
  index: z.number().int().positive(),
  reason: z.string().min(1),
})
export type HookAgentSkipped = z.infer<typeof HookAgentSkipped>

export const HookAgentList = z.object({
  hooks: z.array(HookAgentEntry),
  skipped: z.array(HookAgentSkipped),
  projectHooksLoaded: z.boolean(),
  projectHooksBlockedReason: z
    .enum(['untrusted', 'safe_mode', 'no_project', 'no_session'])
    .optional(),
})
export type HookAgentList = z.infer<typeof HookAgentList>

export const HookSettingsEntry = z.object({
  hookId: z.string().min(1).max(64),
  source: HookScope,
  index: z.number().int().positive(),
  state: z.enum(['active', 'disabled', 'skipped', 'not_loaded']),
  event: HookEvent.optional(),
  command: z.string().optional(),
  matcher: z.string().optional(),
  timeoutMs: z.number().int().optional(),
  allowUnattended: z.boolean().optional(),
  enabled: z.boolean().optional(),
  skipReason: z.string().optional(),
  fingerprint: z.string().min(1).max(128).optional(),
})
export type HookSettingsEntry = z.infer<typeof HookSettingsEntry>

export const HookSettingsGroup = z.object({
  source: HookScope,
  path: z.string(),
  displayPath: z.string(),
  loaded: z.boolean(),
  blockedReason: z.enum(['untrusted', 'safe_mode', 'no_session']).optional(),
  entries: z.array(HookSettingsEntry),
})
export type HookSettingsGroup = z.infer<typeof HookSettingsGroup>

export const HookSettingsView = z.object({
  groups: z.array(HookSettingsGroup),
  projectName: z.string().optional(),
})
export type HookSettingsView = z.infer<typeof HookSettingsView>
