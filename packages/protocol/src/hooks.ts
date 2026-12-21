/** 用户生命周期 Hooks（ADR-0069，M13-04 + M14 H-01）的配置与状态契约。 */
import { z } from 'zod'

export const HOOK_EVENTS = [
  'beforeToolCall',
  'afterToolCall',
  'beforeTurn',
  'afterTurn',
  'stop',
  'sessionStart',
] as const
export const HookEvent = z.enum(HOOK_EVENTS)
export type HookEvent = z.infer<typeof HookEvent>

export const HOOK_SCOPES = ['global', 'project'] as const
export const HookScopeSchema = z.enum(HOOK_SCOPES)
export type HookScope = z.infer<typeof HookScopeSchema>

export const HOOK_DECISIONS = ['allow', 'block', 'error', 'skipped'] as const
export const HookDecisionSchema = z.enum(HOOK_DECISIONS)
export type HookDecision = z.infer<typeof HookDecisionSchema>

export const HOOK_TRUST_STATUSES = ['none', 'untrusted', 'changed', 'trusted'] as const
export const HookTrustStatusSchema = z.enum(HOOK_TRUST_STATUSES)
export type HookTrustStatus = z.infer<typeof HookTrustStatusSchema>

export const HookMatcherObjectSchema = z.object({
  tool: z.array(z.string().min(1).max(200)).max(50).optional(),
  path: z.array(z.string().min(1).max(500)).max(50).optional(),
  command: z.array(z.string().min(1).max(500)).max(50).optional(),
})
export type HookMatcherObject = z.infer<typeof HookMatcherObjectSchema>

export const HookMatcherSchema = z.union([z.string().max(1_000), HookMatcherObjectSchema])
export type HookMatcher = z.infer<typeof HookMatcherSchema>

/** `stop` Hook 单轮默认最多阻断续跑次数与硬上限（M14 H-01）。 */
export const DEFAULT_STOP_HOOK_MAX_BLOCKS = 2
export const MAX_STOP_HOOK_BLOCKS = 3

export const HookConfigSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  event: HookEvent,
  command: z.string().min(1).max(8_000),
  matcher: HookMatcherSchema.optional(),
  timeoutMs: z.number().int().min(100).max(120_000).optional(),
  allowUnattended: z.boolean().optional(),
  enabled: z.boolean().optional(),
  /** 非 0（且非 2）错误时的策略；`beforeToolCall` 默认拒绝，`stop` 默认继续。 */
  onError: z.enum(['continue', 'block']).optional(),
  /** 仅 `stop` 事件生效：单轮最多阻断续跑次数（默认 2，硬上限 3）。 */
  maxBlocksPerTurn: z.number().int().min(1).max(MAX_STOP_HOOK_BLOCKS).optional(),
  /** 仅 `stop` 事件生效：是否同时作用于委派/团队子运行（默认 false）。 */
  applyToChildRuns: z.boolean().optional(),
  /** 沙箱策略：默认 `inherit` 继承会话沙箱；`none` 仅在受信任配置中生效。 */
  sandbox: z.enum(['inherit', 'none']).optional(),
  /** 运行时标注的配置来源。 */
  scope: HookScopeSchema.optional(),
})
export type HookConfig = z.infer<typeof HookConfigSchema>

/** 一条 Hook 的来源，用于设置页只读展示与信任审批。 */
export const HookSourceSchema = z.object({
  source: HookScopeSchema,
  path: z.string(),
  hooks: z.array(HookConfigSchema),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  trustStatus: HookTrustStatusSchema.optional(),
  blockedByTrust: z.boolean().optional(),
  parseError: z.string().max(500).optional(),
})
export type HookSource = z.infer<typeof HookSourceSchema>

export const HookWriteInput = z.object({
  source: HookScopeSchema,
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
  source: HookScopeSchema,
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
  source: HookScopeSchema,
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
  source: HookScopeSchema,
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
  source: HookScopeSchema,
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
