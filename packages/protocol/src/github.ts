/**
 * GitHub PR / Issue 集成协议类型（设计稿 docs/design/github-integration.md）。
 * 复用本机 `gh` CLI，不保存外部凭据；所有远端写操作必须由用户显式确认触发。
 */
import { z } from 'zod'

export const GithubStatusReason = z.enum([
  'gh_not_installed',
  'not_authenticated',
  'not_github_repo',
  'detached_head',
])
export type GithubStatusReason = z.infer<typeof GithubStatusReason>

export const GithubStatusRemoteKind = z.enum(['github', 'gitee', 'git', 'none'])
export type GithubStatusRemoteKind = z.infer<typeof GithubStatusRemoteKind>

export const GithubStatus = z.object({
  available: z.boolean(),
  authenticated: z.boolean(),
  remoteKind: GithubStatusRemoteKind.optional(),
  host: z.string().optional(),
  repo: z.string().optional(),
  branch: z.string().optional(),
  defaultBranch: z.string().optional(),
  reason: GithubStatusReason.optional(),
})
export type GithubStatus = z.infer<typeof GithubStatus>

export const GithubCheckStatus = z.enum(['pass', 'fail', 'pending', 'skipped'])
export type GithubCheckStatus = z.infer<typeof GithubCheckStatus>

export const GithubCheckItem = z.object({
  name: z.string(),
  status: GithubCheckStatus,
  conclusion: z.string().optional(),
  url: z.string().optional(),
})
export type GithubCheckItem = z.infer<typeof GithubCheckItem>

export const GithubComment = z.object({
  author: z.string(),
  body: z.string(),
  createdAt: z.string(),
})
export type GithubComment = z.infer<typeof GithubComment>

export const GithubPrSummary = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  url: z.string(),
  baseRef: z.string(),
  headRef: z.string(),
  body: z.string(),
  mergeable: z.string().optional(),
  reviewDecision: z.string().optional(),
  checks: z.array(GithubCheckItem),
  comments: z.array(GithubComment),
  commentsCount: z.number().int().nonnegative(),
})
export type GithubPrSummary = z.infer<typeof GithubPrSummary>

export const GithubPrDraft = z.object({
  title: z.string(),
  body: z.string(),
  baseRef: z.string(),
  generatedBy: z.enum(['ai', 'fallback']),
})
export type GithubPrDraft = z.infer<typeof GithubPrDraft>

export const GithubItemContext = z.object({
  kind: z.enum(['issue', 'pr']),
  number: z.number().int().positive(),
  title: z.string(),
  state: z.string(),
  author: z.string(),
  url: z.string(),
  body: z.string(),
  labels: z.array(z.string()),
  comments: z.array(GithubComment),
})
export type GithubItemContext = z.infer<typeof GithubItemContext>
