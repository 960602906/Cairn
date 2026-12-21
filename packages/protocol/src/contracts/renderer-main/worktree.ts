import { z } from 'zod'
import { Id } from '../../common.js'
import {
  WorktreeConfigSchema,
  WorktreeLifecycleStateSchema,
  WorktreeScriptTrustStatusSchema,
} from '../../worktree.js'

export const WorktreeScriptStatusResultSchema = z.object({
  safeMode: z.boolean(),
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
  trustStatus: WorktreeScriptTrustStatusSchema,
  config: WorktreeConfigSchema.optional(),
  parseError: z.string().max(500).optional(),
  sessionState: WorktreeLifecycleStateSchema.optional(),
})
export type WorktreeScriptStatusResult = z.infer<typeof WorktreeScriptStatusResultSchema>

export const worktreeRequests = {
  'worktree.script.status': {
    params: z.object({
      projectId: Id,
      sessionId: Id.optional(),
    }),
    result: WorktreeScriptStatusResultSchema,
  },
  'worktree.script.trust': {
    params: z.object({
      projectId: Id,
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    result: z.object({
      ok: z.literal(true),
      trustStatus: WorktreeScriptTrustStatusSchema,
    }),
  },
  'worktree.script.revoke': {
    params: z.object({
      projectId: Id,
    }),
    result: z.object({
      ok: z.literal(true),
      trustStatus: WorktreeScriptTrustStatusSchema,
    }),
  },
  'worktree.script.retry': {
    params: z.object({
      sessionId: Id,
    }),
    result: WorktreeLifecycleStateSchema,
  },
}

export const worktreeEvents = {
  'worktree.lifecycle.changed': WorktreeLifecycleStateSchema,
}
