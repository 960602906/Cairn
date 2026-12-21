import { z } from 'zod'
import { DurationMs, Id } from '../../common.js'
import {
  HookConfigSchema,
  HookDecisionSchema,
  HookEvent,
  HookSourceSchema,
  HookTrustStatusSchema,
} from '../../hooks.js'

export const HookProjectStatusSchema = z.object({
  path: z.string(),
  relPath: z.string(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  trustedSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  trustStatus: HookTrustStatusSchema,
  hooks: z.array(HookConfigSchema),
  parseError: z.string().max(500).optional(),
})
export type HookProjectStatus = z.infer<typeof HookProjectStatusSchema>

export const HooksStatusResultSchema = z.object({
  safeMode: z.boolean(),
  global: HookSourceSchema,
  project: HookProjectStatusSchema.optional(),
})
export type HooksStatusResult = z.infer<typeof HooksStatusResultSchema>

export const HooksTestResultSchema = z.object({
  ok: z.boolean(),
  decision: HookDecisionSchema,
  exitCode: z.number().int().optional(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: DurationMs,
  reasonSummary: z.string().max(4_096).optional(),
})
export type HooksTestResult = z.infer<typeof HooksTestResultSchema>

export const hooksRequests = {
  'hooks.status': {
    params: z.object({
      projectId: Id.optional(),
      sessionId: Id.optional(),
    }),
    result: HooksStatusResultSchema,
  },
  'hooks.trust': {
    params: z.object({
      projectId: Id,
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      configRelPath: z.string().min(1).max(200).optional(),
    }),
    result: z.object({
      ok: z.literal(true),
      trustStatus: HookTrustStatusSchema,
    }),
  },
  'hooks.revoke': {
    params: z.object({
      projectId: Id,
      configRelPath: z.string().min(1).max(200).optional(),
    }),
    result: z.object({
      ok: z.literal(true),
      trustStatus: HookTrustStatusSchema,
    }),
  },
  'hooks.test': {
    params: z.object({
      projectId: Id,
      sessionId: Id.optional(),
      event: HookEvent,
      command: z.string().min(1).max(8_000),
      timeoutMs: z.number().int().min(100).max(120_000).optional(),
      toolName: z.string().min(1).max(200).optional(),
      filePath: z.string().max(1_000).optional(),
    }),
    result: HooksTestResultSchema,
  },
}
