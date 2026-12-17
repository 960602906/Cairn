import { z } from 'zod'
import { Id } from '../../common.js'
import { GithubItemContext, GithubPrDraft, GithubPrSummary, GithubStatus } from '../../github.js'

export const githubRequests = {
  /** 检查当前会话所在工作区的 `gh` CLI 状态与 GitHub 仓库信息。 */
  'github.status': {
    params: z.object({ sessionId: Id }),
    result: GithubStatus,
  },
  /** 查询当前分支关联的 PR、Checks 与最新审阅评论，以及相对默认分支领先的提交数。 */
  'github.pr.current': {
    params: z.object({ sessionId: Id }),
    result: z.object({
      pr: GithubPrSummary.optional(),
      commitsAhead: z.number().int().nonnegative(),
    }),
  },
  /** 基于本地提交与 diff 自动生成 PR 标题与说明草稿（优先 AI，失败退回提交摘要）。 */
  'github.pr.draft': {
    params: z.object({
      sessionId: Id,
      baseRef: z.string().min(1).optional(),
    }),
    result: GithubPrDraft,
  },
  /** 经用户显式确认后推送分支（可选）并创建 GitHub PR。 */
  'github.pr.create': {
    params: z.object({
      sessionId: Id,
      title: z.string().trim().min(1).max(256),
      body: z.string().max(32_000),
      baseRef: z.string().min(1).optional(),
      draft: z.boolean().optional(),
      pushBranch: z.boolean(),
    }),
    result: z.object({
      number: z.number().int().positive(),
      url: z.string(),
    }),
  },
  /** 拉取指定 GitHub Issue 或 PR 的标题、正文与评论上下文。 */
  'github.item.get': {
    params: z.object({
      sessionId: Id,
      ref: z.string().trim().min(1).max(512),
    }),
    result: GithubItemContext,
  },
} as const
