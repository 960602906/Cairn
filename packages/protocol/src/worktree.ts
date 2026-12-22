/**
 * Worktree 生命周期初始化与清理脚本协议（M15-04）。
 *
 * 配置文件位于 `<workspace>/.cairn/worktree.json`，受项目信任、安全模式与 SHA-256 哈希门控。
 */
import { z } from 'zod'
import { Id, Timestamp } from './common.js'

export const WORKTREE_CONFIG_REL_PATH = '.cairn/worktree.json'
export const WORKTREE_MAX_COPY_FILES = 20
export const WORKTREE_MAX_COPY_FILE_BYTES = 5 * 1024 * 1024
export const WORKTREE_MAX_COPY_TOTAL_BYTES = 20 * 1024 * 1024
export const WORKTREE_DEFAULT_TIMEOUT_MS = 60_000
export const WORKTREE_MAX_TIMEOUT_MS = 300_000
export const WORKTREE_TEARDOWN_MAX_TIMEOUT_MS = 15_000

export const WorktreeSandboxMode = z.enum(['inherit', 'workspace-write'])
export type WorktreeSandboxMode = z.infer<typeof WorktreeSandboxMode>

export const WorktreeConfigSchema = z.object({
  version: z.literal(1),
  copyFiles: z.array(z.string().min(1).max(300)).max(WORKTREE_MAX_COPY_FILES).optional(),
  setupCommand: z.string().min(1).max(4_000).optional(),
  teardownCommand: z.string().min(1).max(4_000).optional(),
  timeoutMs: z.number().int().min(1_000).max(WORKTREE_MAX_TIMEOUT_MS).optional(),
  sandbox: WorktreeSandboxMode.optional(),
})
export type WorktreeConfig = z.infer<typeof WorktreeConfigSchema>

export const WorktreeScriptTrustStatusSchema = z.enum([
  'none',
  'trusted',
  'untrusted',
  'hash_changed',
])
export type WorktreeScriptTrustStatus = z.infer<typeof WorktreeScriptTrustStatusSchema>

export const WorktreeLifecycleStageSchema = z.enum([
  'idle',
  'copying',
  'running_setup',
  'ready',
  'failed',
  'skipped_untrusted',
  'skipped_safe_mode',
])
export type WorktreeLifecycleStage = z.infer<typeof WorktreeLifecycleStageSchema>

export const WorktreeLifecycleStateSchema = z.object({
  sessionId: Id,
  projectId: Id,
  stage: WorktreeLifecycleStageSchema,
  copiedFiles: z.array(z.string().min(1).max(300)).max(WORKTREE_MAX_COPY_FILES).optional(),
  output: z.string().max(12_000).optional(),
  error: z.string().max(2_000).optional(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  updatedAt: Timestamp,
})
export type WorktreeLifecycleState = z.infer<typeof WorktreeLifecycleStateSchema>
