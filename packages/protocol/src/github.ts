/**
 * GitHub 只读接入（M8-01）：PR 状态、检查项与失败日志。
 *
 * - 令牌由主进程自动解析（环境变量 / 本机 `gh`），界面不提供凭据配置；
 * - 这里只有读取，没有推送或评论：推送经自动修复的受控 Git 工具执行（ADR-0045）；
 * - 所有字段都来自 GitHub REST 的公开结构，错误按固定错误码返回。
 */
import { z } from 'zod'
import { Timestamp } from './common.js'

/** `owner/name`；与 GitHub 仓库名的字符范围一致。 */
export const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/

export const GithubRepo = z.string().max(201).regex(GITHUB_REPO_PATTERN)
export type GithubRepo = z.infer<typeof GithubRepo>

/** 通用仓库标识（支持 `owner/name`、GitLab 多级分组 `group/sub/repo` 或本地仓库名）。 */
export const WatchRepo = z.string().trim().min(1).max(300)
export type WatchRepo = z.infer<typeof WatchRepo>

/** 托管平台类型；`git` 表示纯 Git 仓库（不依赖任何托管平台 API）。 */
export const AutoFixForge = z.enum(['git', 'github', 'gitlab'])
export type AutoFixForge = z.infer<typeof AutoFixForge>

/** 检查项结论；`null` 表示还没结束，读取时省略。 */
export const GithubCheckConclusion = z.enum([
  'success',
  'failure',
  'cancelled',
  'skipped',
  'timed_out',
  'neutral',
  'action_required',
])
export type GithubCheckConclusion = z.infer<typeof GithubCheckConclusion>

/** 一项 CI 检查（Checks API 的 check run）。 */
export const GithubCheckRun = z.object({
  /** Checks API 的 id，读取失败日志时使用。 */
  id: z.number().int().nonnegative(),
  name: z.string().min(1).max(300),
  /** `queued` / `in_progress` / `completed` 等。 */
  status: z.string().min(1).max(40),
  conclusion: GithubCheckConclusion.optional(),
  detailsUrl: z.string().max(4096).optional(),
  startedAt: Timestamp.optional(),
  completedAt: Timestamp.optional(),
})
export type GithubCheckRun = z.infer<typeof GithubCheckRun>

/** 一个 PR/MR 的只读快照，检查项按名称排序以便界面稳定显示。 */
export const GithubPullRequest = z.object({
  repo: WatchRepo,
  number: z.number().int().positive(),
  title: z.string().max(500),
  url: z.string().max(4096),
  state: z.enum(['open', 'closed']),
  /** 已合并关闭时为 true；未合并关闭（例如放弃）为 false。 */
  merged: z.boolean().optional(),
  draft: z.boolean(),
  headRef: z.string().min(1).max(255),
  headSha: z.string().min(7).max(64),
  /**
   * head 所在仓库（`owner/name`）。来自 fork 的 PR 与 `repo` 不同；自动修复只推送到与 PR
   * 同仓库的分支，防止把 fork 的同名分支推成基准仓库的同名分支（M8-03）。
   */
  headRepo: WatchRepo.optional(),
  baseRef: z.string().min(1).max(255),
  /** 基准分支当前提交；开启合并检查时用于判断 head 是否落后于 base。 */
  baseSha: z.string().min(7).max(64).optional(),
  /** PR 合并后的 squash/rebase/merge 提交；仅 `state === 'closed'` 且已合并时有意义。 */
  mergeCommitSha: z.string().min(7).max(64).optional(),
  /** GraphQL `node_id`；启用 GitHub 自动合并队列时使用。 */
  nodeId: z.string().min(1).max(120).optional(),
  /** `clean` / `dirty` / `unknown` 等；仓库未启用合并检查时省略。 */
  mergeableState: z.string().max(40).optional(),
  checks: z.array(GithubCheckRun).max(500),
})
export type GithubPullRequest = z.infer<typeof GithubPullRequest>

/** 失败检查的日志文本；过长时保留末尾 `GITHUB_LOG_MAX_CHARS` 个字符。 */
export const GITHUB_LOG_MAX_CHARS = 200_000

export const GithubCheckLog = z.object({
  text: z.string(),
  truncated: z.boolean(),
})
export type GithubCheckLog = z.infer<typeof GithubCheckLog>

/** 错误码；界面按当前语言翻译，`message` 只用于诊断细节。 */
export const GithubErrorCode = {
  NotConnected: 'github.not_connected',
  AuthFailed: 'github.auth_failed',
  NotFound: 'github.not_found',
  RateLimited: 'github.rate_limited',
  Network: 'github.network',
  InvalidResponse: 'github.invalid_response',
  LogUnavailable: 'github.log_unavailable',
} as const
export type GithubErrorCode = (typeof GithubErrorCode)[keyof typeof GithubErrorCode]

// ---------- 自动修复监视（M8-02） ----------

/** 会触发修复的情况（M8-04 增加评审意见）。 */
export const AutoFixTrigger = z.enum(['ci', 'conflict', 'comment'])
export type AutoFixTrigger = z.infer<typeof AutoFixTrigger>

/**
 * 一条 PR 评审意见（行内评论）。只保留修复需要的部分：作者、位置、内容与 id
 * （id 单调递增，用来判断“自上次修复后是否出现了新意见”）。
 */
export const GithubReviewComment = z.object({
  id: z.number().int().nonnegative(),
  author: z.string().min(1).max(120),
  body: z.string().max(4000),
  /** 相对仓库根的文件路径；整体评论可能没有。 */
  path: z.string().min(1).max(1024).optional(),
  line: z.number().int().nonnegative().optional(),
  /** 评论来源：行内评审（默认）、PR 对话楼层、或评审总结。 */
  source: z.enum(['inline', 'issue', 'review']).optional(),
})
export type GithubReviewComment = z.infer<typeof GithubReviewComment>

/**
 * 任务状态。`pushed` 表示修复已推送到 PR 的 head 分支，等待新一轮检查；
 * `passed` 表示推送后检查通过。
 */
export const AutoFixJobStatus = z.enum([
  'queued',
  'running',
  'pushed',
  'passed',
  'failed',
  'gave_up',
  'cancelled',
])
export type AutoFixJobStatus = z.infer<typeof AutoFixJobStatus>

/** 一个被监视的 PR 或 Git 分支。`attempts` 是已经开始的修复次数。 */
export const PullRequestWatch = z.object({
  watchId: z.string().min(1).max(64),
  repo: WatchRepo,
  prNumber: z.number().int().positive().max(1_000_000).optional(),
  /** 纯 Git 分支监视的目标分支名（或 PR 监视缓存的 head 分支）。 */
  branch: z.string().min(1).max(255).optional(),
  /** 合并冲突检测的基准分支（默认 `main` 或 `origin/HEAD`）。 */
  baseBranch: z.string().min(1).max(255).optional(),
  /** 纯 Git 模式下的本地验证命令（如 `pnpm test`）；每当提交变化时运行一次。 */
  verifyCommand: z.string().min(1).max(1000).optional(),
  forge: AutoFixForge.optional(),
  remoteHost: z.string().min(1).max(255).optional(),
  projectPath: z.string().min(1).max(4096),
  triggers: z.array(AutoFixTrigger).min(1).max(3),
  maxAttempts: z.number().int().min(1).max(10),
  enabled: z.boolean(),
  attempts: z.number().int().nonnegative().max(1000),
  lastSignature: z.string().max(1000).optional(),
  /** 已经处理过的最新评审意见 id；省略表示还没建立基线（只看之后的新意见）。 */
  lastCommentId: z.number().int().nonnegative().optional(),
  lastEvaluatedAt: Timestamp.optional(),
  /** 合并后继续监视的结果提交（例如 main 上的 merge commit）。 */
  postMergeSha: z.string().min(7).max(64).optional(),
  createdAt: Timestamp,
})
export type PullRequestWatch = z.infer<typeof PullRequestWatch>

/** 一次修复任务。`sessionId` 在会话创建后才有。 */
export const AutoFixJob = z.object({
  jobId: z.string().min(1).max(64),
  watchId: z.string().min(1).max(64),
  sessionId: z.string().min(1).max(64).optional(),
  trigger: AutoFixTrigger,
  signature: z.string().min(1).max(1000),
  status: AutoFixJobStatus,
  attempt: z.number().int().positive().max(1000),
  detail: z.string().max(2000).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
})
export type AutoFixJob = z.infer<typeof AutoFixJob>

/** 自动修复设置页的一次快照：全局暂停、监视列表与最近的任务。 */
export const AutoFixStatus = z.object({
  paused: z.boolean(),
  watches: z.array(PullRequestWatch).max(20),
  jobs: z.array(AutoFixJob).max(100),
})
export type AutoFixStatus = z.infer<typeof AutoFixStatus>

/** 监视的上限与默认尝试次数。 */
export const AUTO_FIX_MAX_WATCHES = 20
export const AUTO_FIX_DEFAULT_ATTEMPTS = 3

// ---------- 自动修复推送（M8-03） ----------

/**
 * 自动修复会话的宿主上下文：只在 `kind === 'auto-fix'` 的会话里下发，宿主据此注册
 * `git_commit` / `git_push` 两个受控工具。仓库与 PR/分支只用于提示与校验，推送目标由主进程决定。
 */
export const AutoFixSessionContext = z.object({
  repo: WatchRepo,
  prNumber: z.number().int().positive().max(1_000_000).optional(),
  branch: z.string().min(1).max(255).optional(),
})
export type AutoFixSessionContext = z.infer<typeof AutoFixSessionContext>

/** 推送/提交被守卫拒绝或失败时的错误码；工具把说明交给模型，界面按当前语言翻译。 */
export const AutoFixMergeErrorCode = {
  NotEligible: 'autofix.merge_not_eligible',
  MergeFailed: 'autofix.merge_failed',
  AutoMergeFailed: 'autofix.auto_merge_failed',
} as const
export type AutoFixMergeErrorCode =
  (typeof AutoFixMergeErrorCode)[keyof typeof AutoFixMergeErrorCode]

export const AutoFixGitErrorCode = {
  /** 不是自动修复会话，或会话已没有对应的监视。 */
  NotAutoFix: 'autofix.not_auto_fix',
  /** 提交失败（没有改动、Git 报错）。 */
  CommitFailed: 'autofix.commit_failed',
  /** 没有可推送的提交。 */
  NothingToPush: 'autofix.nothing_to_push',
  /** 推送被分支守卫拒绝。 */
  PushDenied: 'autofix.push_denied',
  /** 推送失败（网络、凭据或远端拒绝）。 */
  PushFailed: 'autofix.push_failed',
} as const
export type AutoFixGitErrorCode = (typeof AutoFixGitErrorCode)[keyof typeof AutoFixGitErrorCode]
