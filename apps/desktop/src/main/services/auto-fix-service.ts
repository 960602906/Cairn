/**
 * 自动修复的监视与触发（M8-02 / M8-04）。
 *
 * - 轮询而不是 Webhook（桌面应用没有稳定公网入口）：每个启用的监视按固定间隔读取一次 PR；
 * - 去重签名（`headSha + 失败检查名` / `headSha`）：同一份提交只修一次，推送或改了检查才进入下一轮；
 * - 每个监视一个独立 worktree（`<worktrees>/pr-<watchId>`），每次修复前重置到 PR 的 head 提交，
 *   不碰用户自己的工作目录；
 * - 修复会话 `kind = 'auto-fix'`，以无人值守方式运行（ADR-0018）；自动修复会话可以用
 *   `git_commit` / `git_push` 两个受控工具提交并推送到 PR 的 head 分支（M8-03）；
 * - 推送后下一轮轮询：检查通过记为 `passed`；仍有新的失败则进入下一次尝试；达到尝试上限时
 *   关闭监视并记录 `gave_up`，同时通知用户；
 * - 合并冲突时先在工作区里 `git merge origin/<base>`，未合并文件交给会话解决（M8-04）；
 * - 新评审意见按评论 id 触发：新监视先建立基线，之后 id 更大的行内评论才会开一轮修复（M8-04）。
 *
 * 不依赖 Electron：Git、GitHub、会话与时间来源都由调用方注入。
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  AUTO_FIX_DEFAULT_ATTEMPTS,
  AUTO_FIX_MAX_WATCHES,
  AutoFixGitErrorCode,
  AutoFixMergeErrorCode,
  GITHUB_REPO_PATTERN,
  GithubErrorCode,
  pullRequestHeadChecksPass,
  pullRequestHeadUpToDateWithBase,
  pullRequestMergeEligible,
  pullRequestPushVerified,
  RpcError,
  type AutoFixForge,
  type AutoFixJob,
  type AutoFixJobStatus,
  type AutoFixSessionContext,
  type AutoFixStatus,
  type AutoFixTrigger,
  type GithubPullRequest,
  type GithubReviewComment,
} from '@cairn/protocol'
import type { GitRunner } from '@cairn/checkpoint'
import type { PullRequestWatchRecord, Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'
import type { GithubService } from './github-service.js'
import type { SessionManager } from './session-manager.js'

/** 视为需要修复的检查结论。`neutral` / `skipped` 不算失败。 */
const FAILED_CONCLUSIONS = new Set(['failure', 'cancelled', 'timed_out', 'action_required'])

/** 仍显示在「进行中」里的任务状态；监视结束时应一并收尾。 */
const OUTSTANDING_JOB_STATUSES = new Set<AutoFixJob['status']>(['queued', 'running', 'pushed'])

/** 签名与说明的长度上限；失败检查可能有几百项，签名只需足以区分。 */
const SIGNATURE_MAX = 900
const DETAIL_MAX = 600
const LOG_TAIL = 6_000
const MAX_FAILED_LOGS_IN_BRIEF = 3
const MAX_CHECK_LOG_READ = 20_000
const JOBS_IN_STATUS = 20
const DEFAULT_MAX_CONCURRENT = 2
const DEFAULT_DISCOVERY_INTERVAL_MS = 5 * 60_000
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 5 * 60_000
const DEPENDENCY_DIRS = ['node_modules', '.venv'] as const
const DEFAULT_BRANCHES = new Set(['main', 'master', 'HEAD'])

export const AutoFixErrorCode = {
  Duplicate: 'autofix.duplicate',
  TooMany: 'autofix.too_many',
} as const

export interface AutoFixServiceOptions {
  readonly storage: Pick<Storage, 'autoFix' | 'sessions'> & {
    readonly projects: Pick<Storage['projects'], 'getByPath' | 'create'> &
      Partial<Pick<Storage['projects'], 'list'>>
  }
  readonly events: Pick<SessionEventService, 'publish' | 'subscribe'> &
    Partial<Pick<SessionEventService, 'readAfter'>>
  /** 可选代码托管平台客户端（GitHub / GitLab 等）；仅用于读云端 PR/MR 与 CI/评审意见。 */
  readonly github: Pick<
    GithubService,
    | 'pullRequest'
    | 'checkLog'
    | 'reviewComments'
    | 'commitCheckRuns'
    | 'mergePullRequest'
    | 'enablePullRequestAutoMerge'
  > &
    Partial<Pick<GithubService, 'allComments' | 'openPullRequestByBranch'>>
  readonly sessions: Pick<SessionManager, 'prompt' | 'abort'>
  readonly git: GitRunner
  /** `<userData>/autofix-worktrees`。 */
  readonly worktreesRoot: string
  /** 可选令牌兜底（按域名解析）；当用户本地 `git` 已配置 SSH / 凭据助手时不会用到。 */
  readonly githubToken?: (host?: string) => Promise<string | undefined>
  /** 纯 Git 模式下在隔离工作区执行本地验证命令；测试可替换。 */
  readonly runVerify?: (
    cwd: string,
    command: string,
  ) => Promise<{ readonly code: number; readonly output: string }>
  /** 任务通过或放弃时通知用户（M8-03）；失败不应影响任务本身。 */
  readonly onJobFinished?: (job: AutoFixJob, watch: PullRequestWatchRecord) => void
  /**
   * 会话是否仍在运行。监视进入终态时要回收工作区，但修复会话可能还在用它；
   * 省略时只按任务状态判断。
   */
  readonly isSessionBusy?: (sessionId: string) => boolean
  /** 轮询间隔，默认 60 秒。 */
  readonly intervalMs?: number
  /** 全局并发修复上限，默认 2。 */
  readonly maxConcurrent?: number
  /** 按项目分支自动探测关联 PR/分支的最小间隔，默认 5 分钟。 */
  readonly discoveryIntervalMs?: number
  readonly now?: () => number
  readonly createId?: () => string
  readonly onError?: (error: unknown) => void
}

export interface AutoFixCommands {
  status(): AutoFixStatus
  addWatch(input: {
    repo?: string | undefined
    prNumber?: number | undefined
    branch?: string | undefined
    baseBranch?: string | undefined
    verifyCommand?: string | undefined
    projectPath: string
    triggers?: AutoFixTrigger[] | undefined
    maxAttempts?: number | undefined
  }): AutoFixStatus
  updateWatch(input: {
    watchId: string
    enabled?: boolean | undefined
    triggers?: AutoFixTrigger[] | undefined
    maxAttempts?: number | undefined
  }): AutoFixStatus
  removeWatch(input: { watchId: string }): Promise<AutoFixStatus>
  setPaused(input: { paused: boolean }): AutoFixStatus
  /** 合并 PR；仅在 head 已包含 base 且 head 上的检查全部通过时执行。 */
  mergePullRequest(input: { watchId: string }): Promise<AutoFixStatus>
  /** 启用 GitHub 自动合并；门槛与 `mergePullRequest` 相同。 */
  enableAutoMerge(input: { watchId: string }): Promise<AutoFixStatus>
  /**
   * 由普通会话开启自动修复监视：支持平台 PR（`repo + prNumber`）或纯 Git 分支（`branch` + 可选 `verifyCommand`）。
   */
  watchFromSession(
    sessionId: string,
    input: {
      repo?: string | undefined
      prNumber?: number | undefined
      branch?: string | undefined
      baseBranch?: string | undefined
      verifyCommand?: string | undefined
      triggers?: AutoFixTrigger[] | undefined
    },
  ): Promise<PullRequestWatchRecord>
}

export interface AutoFixService extends AutoFixCommands {
  /** 项目从列表移除：删除它的全部监视（按“用户移除”记录，避免后台自动发现加回来）。 */
  removeProjectWatches(input: { projectPath: string }): Promise<AutoFixStatus>
  /** 会话对应的自动修复上下文；不是自动修复会话时为 undefined（宿主据此注册 Git 工具）。 */
  contextFor(sessionId: string): AutoFixSessionContext | undefined
  /** 在监视工作区提交（M8-03）。校验会话、监视与工作区，使用受控身份，不接受 amend。 */
  commit(sessionId: string, input: { message: string }): Promise<{ sha: string }>
  /** 推送到 PR 的 head 分支（M8-03）：拒绝强制推送、非 PR 分支与分叉历史。 */
  push(sessionId: string): Promise<{ sha: string; branch: string }>
  /** 读取当前自动修复 PR 某个检查项的完整或分段日志（只读工具 `pr_check_log`）。 */
  checkLog(
    sessionId: string,
    input: {
      checkRunId?: number | undefined
      checkName?: string | undefined
      offsetChars?: number | undefined
      maxChars?: number | undefined
    },
  ): Promise<{
    checkRunId: number
    checkName: string
    totalChars: number
    offsetChars: number
    text: string
    truncated: boolean
  }>
  /** 读取当前自动修复 PR 的全部评论（只读工具 `pr_comments`）。 */
  comments(sessionId: string): Promise<{ comments: GithubReviewComment[] }>
  /** 启动轮询并清理上次遗留的任务。 */
  start(): void
  stop(): void
  /** 立即评估一轮；已在评估时直接返回。 */
  poll(): Promise<void>
  /** 监视或任务变化时通知（网关据此推送 `autofix.changed`）。 */
  subscribe(listener: () => void): () => void
}

/** 一次修复的触发信息：哪一类、去重签名、失败检查与新评审意见。 */
export interface AutoFixRepair {
  readonly trigger: AutoFixTrigger
  readonly signature: string
  readonly failed: readonly string[]
  readonly comments?: readonly GithubReviewComment[]
}

/**
 * 需要修复时的触发项与去重签名；不需要时返回 undefined。
 * `newComments` 只包含上次处理之后的新评审意见（M8-04）。
 */
export function repairTrigger(
  pull: GithubPullRequest,
  triggers: readonly AutoFixTrigger[],
  newComments: readonly GithubReviewComment[] = [],
): AutoFixRepair | undefined {
  const failed = pull.checks
    .filter(
      (check) =>
        check.status === 'completed' &&
        check.conclusion !== undefined &&
        FAILED_CONCLUSIONS.has(check.conclusion),
    )
    .map((check) => check.name)
    .sort()
  if (triggers.includes('ci') && failed.length > 0) {
    return {
      trigger: 'ci',
      signature: `${pull.headSha}:${failed.join(',')}`.slice(0, SIGNATURE_MAX),
      failed,
    }
  }
  if (triggers.includes('conflict') && pull.mergeableState === 'dirty') {
    return { trigger: 'conflict', signature: pull.headSha, failed: [] }
  }
  if (newComments.length > 0) {
    const latest = Math.max(...newComments.map((comment) => comment.id))
    return {
      trigger: 'comment',
      signature: `${pull.headSha}:comment:${latest}`.slice(0, SIGNATURE_MAX),
      failed: [],
      comments: newComments,
    }
  }
  return undefined
}

/** 单条评审意见在提示里的长度上限；长评论只保留开头。 */
const COMMENT_IN_BRIEF = 800
const COMMENTS_IN_BRIEF = 20

/** 修复会话的提示：说明范围与禁区、冲突与评审意见，以及提交推送的受控方式（M8-03 / M8-04）。 */
export function repairBrief(input: {
  pull: GithubPullRequest
  trigger: AutoFixTrigger
  failed: readonly string[]
  worktree: string
  log?: string | undefined
  /** 触发为 `conflict` 时工作区里未合并的文件。 */
  conflicts?: readonly string[] | undefined
  /** 触发为 `comment` 时需要处理的评审意见。 */
  comments?: readonly GithubReviewComment[] | undefined
  /** 前序尝试摘要，避免重复无效修改。 */
  previousAttempts?: readonly string[] | undefined
}): string {
  const {
    pull,
    trigger,
    failed,
    worktree,
    log,
    conflicts = [],
    comments = [],
    previousAttempts = [],
  } = input
  const headline =
    trigger === 'ci'
      ? `失败的检查：${failed.join('、')}`
      : trigger === 'conflict'
        ? `合并冲突：当前分支与 ${pull.baseRef} 存在冲突`
        : `评审意见：${comments.length} 条新的评审意见`
  const subject =
    pull.number > 0
      ? [`PR：${pull.repo}#${pull.number} ${pull.title}`, `地址：${pull.url}`]
      : [`仓库分支：${pull.repo} (${pull.headRef} -> ${pull.baseRef})`]
  const lines = [
    '后台自动修复任务（改代码、运行检查、提交并推送到远端分支）',
    '',
    ...subject,
    headline,
    `本地工作区：${worktree}`,
  ]
  if (previousAttempts.length > 0) {
    lines.push('', '此前已尝试过但未通过的记录（避免重复走同一条错路）：', ...previousAttempts)
  }
  if (trigger === 'conflict') {
    lines.push(
      '',
      `已经在这个工作区里执行 git merge origin/${pull.baseRef}；冲突文件：`,
      ...(conflicts.length === 0 ? ['（没有未合并文件）'] : conflicts.map((file) => `- ${file}`)),
      '',
      '请逐块解决冲突：保留双方的意图，不要直接丢弃对方分支的改动；解决后运行相关检查，',
      '用 git_commit 提交（这次提交会记录合并），再用 git_push 推送。不要 rebase 或改写历史。',
    )
  }
  if (trigger === 'comment') {
    lines.push('', '需要处理的评审意见：')
    for (const comment of comments.slice(0, COMMENTS_IN_BRIEF)) {
      const where =
        comment.path === undefined
          ? ''
          : `（${comment.path}${comment.line === undefined ? '' : `:${comment.line}`}）`
      lines.push(`- @${comment.author}${where}：${comment.body.slice(0, COMMENT_IN_BRIEF)}`)
    }
    if (comments.length > COMMENTS_IN_BRIEF) {
      lines.push(`（其余 ${comments.length - COMMENTS_IN_BRIEF} 条可用 pr_comments 查看）`)
    }
  }
  lines.push(
    '',
    '请在这个工作区里：',
    '1. 先定位原因（需要更多上下文时可调用 pr_check_log 读取完整或更早的检查日志，或用 pr_comments 查看全部 PR 评论）；',
    '2. 修改代码并在本地运行相关检查验证通过；',
    '3. 务必用 git_commit 提交改动，再用 git_push 推送到 PR 的 head 分支；',
    '   提交说明不要自己添加 Signed-off-by：git_commit 会按受控身份自动签署（DCO）；',
    '4. 不要强制推送、不要合并其他分支、不要切换或推送其他分支；',
    '5. 完成后简明说明改了什么、运行了哪些检查、结果如何。',
  )
  if (log !== undefined && log.trim() !== '') {
    lines.push('', '失败日志摘要（如需更早段落请调用 pr_check_log）：', '```', log, '```')
  }
  return lines.join('\n')
}

export interface ParsedGitRemote {
  readonly host?: string
  readonly repo: string
  readonly forge: AutoFixForge
}

const forgeForHost = (host: string | undefined): AutoFixForge => {
  if (!host) return 'git'
  const lower = host.toLowerCase()
  if (lower === 'github.com' || lower.includes('github')) return 'github'
  if (lower.includes('gitlab')) return 'gitlab'
  return 'git'
}

/** 从任意 Git remote URL（HTTPS/SSH/本地路径）解析仓库名、host 与可选平台类型。 */
export function parseGitRemote(url: string): ParsedGitRemote | undefined {
  const trimmed = url.trim()
  if (trimmed === '') return undefined
  let host: string | undefined
  let pathname: string | undefined
  try {
    const parsed = new URL(trimmed)
    host = parsed.hostname || undefined
    pathname = parsed.pathname
  } catch {
    const scp = /^(?:[^@\s]+@)?([A-Za-z0-9.-]{2,}):(.*)$/.exec(trimmed)
    if (scp) {
      host = scp[1]
      pathname = scp[2]
    } else {
      pathname = trimmed
    }
  }
  if (!pathname) return undefined
  const repo = pathname
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
  if (repo === '') return undefined
  return {
    ...(host === undefined ? {} : { host }),
    repo,
    forge: forgeForHost(host),
  }
}

/** 从 GitHub remote URL 解析 `owner/name`。 */
export function parseGithubRepoFromRemote(url: string): string | undefined {
  const parsed = parseGitRemote(url)
  if (!parsed || parsed.host?.toLowerCase() !== 'github.com') return undefined
  return GITHUB_REPO_PATTERN.test(parsed.repo) ? parsed.repo : undefined
}

const VERIFY_TIMEOUT_MS = 5 * 60_000
const VERIFY_OUTPUT_MAX = 64 * 1024

function defaultRunVerify(
  cwd: string,
  command: string,
): Promise<{ readonly code: number; readonly output: string }> {
  return new Promise((resolvePromise) => {
    const isWin = process.platform === 'win32'
    const file = isWin ? 'cmd.exe' : '/bin/sh'
    const args = isWin ? ['/d', '/s', '/c', `"${command}"`] : ['-lc', command]
    const child = spawn(file, args, {
      cwd,
      windowsHide: true,
      ...(isWin ? { windowsVerbatimArguments: true } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    let settled = false
    const append = (chunk: Buffer) => {
      if (output.length >= VERIFY_OUTPUT_MAX) return
      output += chunk.toString('utf8')
      if (output.length > VERIFY_OUTPUT_MAX) output = output.slice(-VERIFY_OUTPUT_MAX)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const timerHandle = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill()
        resolvePromise({ code: 1, output: `${output}\nVerification timed out.` })
      }
    }, VERIFY_TIMEOUT_MS)
    child.on('error', (error) => {
      clearTimeout(timerHandle)
      if (!settled) {
        settled = true
        resolvePromise({ code: 1, output: error.message })
      }
    })
    child.on('close', (code) => {
      clearTimeout(timerHandle)
      if (!settled) {
        settled = true
        resolvePromise({ code: code ?? 1, output })
      }
    })
  })
}

function pathPresent(target: string): boolean {
  try {
    lstatSync(target)
    return true
  } catch {
    return false
  }
}

/** 监视工作区目录：只用随机的 watch id，避免路径逃逸。 */
const worktreeOf = (root: string, watchId: string): string => join(root, `pr-${watchId}`)

/** 用户移除 PR 监视后的持久化键；后台自动发现据此跳过。 */
const pullDismissalKey = (repo: string, prNumber: number): string => `pull:${repo}#${prNumber}`
/** 用户移除分支监视后的持久化键。 */
const branchDismissalKey = (projectPath: string, branch: string): string =>
  `branch:${projectPath}\0${branch}`

function errorDetail(error: unknown): string {
  // 远端地址里可能带用户名与密码；错误说明会显示在界面上，先把它们遮掉。
  const text = (error instanceof Error ? error.message : String(error)).replace(
    /\/\/[^/\s@]+@/g,
    '//***@',
  )
  return text.slice(0, DETAIL_MAX)
}

/**
 * 推送用的 Git 环境：只对这一次子进程加一个 HTTP 头，令牌不进入命令行参数、事件与日志。
 * base64 可逆，但只存在于该子进程的环境里。
 */
function pushEnv(token: string, host = 'github.com'): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64')
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.https://${host}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  }
}

async function assertPullRequestMergeEligible(
  git: GitRunner,
  projectPath: string,
  pull: GithubPullRequest,
): Promise<void> {
  if (!pullRequestMergeEligible(pull)) {
    throw new RpcError(AutoFixMergeErrorCode.NotEligible, {
      reason:
        'Pull request is not up to date with its base or checks on the current head are not all successful.',
    })
  }
  const baseSha = pull.baseSha
  if (baseSha === undefined || baseSha === '') {
    throw new RpcError(AutoFixMergeErrorCode.NotEligible, {
      reason: 'Pull request base commit is unknown.',
    })
  }
  const ancestor = await git.run(
    ['-C', projectPath, 'merge-base', '--is-ancestor', baseSha, pull.headSha],
    { allowFail: true },
  )
  if (ancestor.code !== 0) {
    throw new RpcError(AutoFixMergeErrorCode.NotEligible, {
      reason: 'Pull request head does not contain the current base commit.',
    })
  }
}

export function createAutoFixService(options: AutoFixServiceOptions): AutoFixService {
  const { storage, events, github, sessions, git } = options
  const now = options.now ?? Date.now
  const createId = options.createId ?? randomUUID
  const intervalMs = options.intervalMs ?? 60_000
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)
  const discoveryIntervalMs = options.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS
  const reportError = options.onError ?? (() => {})
  const listeners = new Set<() => void>()
  /** 正在修复的会话对应的任务；只在本进程内有效，重启后由 `interruptActive` 收尾。 */
  const jobsBySession = new Map<string, string>()
  /** `(projectPath, branch)` 上次自动探测 PR 的时间。 */
  const discoveryCheckedAt = new Map<string, number>()
  /** 进入终态但工作区仍被任务/会话占用的监视；由轮询在空闲后回收。 */
  const pendingWorktreeCleanup = new Set<string>()
  let rateLimitedUntil = 0
  /** 用户暂停全部监视；持久化在存储里，重启后保持。 */
  let paused = storage.autoFix.paused()
  let polling: Promise<void> | undefined
  let stopped = false
  let timer: ReturnType<typeof setInterval> | undefined

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        reportError(error)
      }
    }
  }

  const snapshot = (): AutoFixStatus => ({
    paused,
    watches: storage.autoFix.watches
      .list()
      .map((watch) => ({ ...watch, triggers: [...watch.triggers] })),
    jobs: storage.autoFix.jobs.list({ limit: JOBS_IN_STATUS }),
  })

  const finishJob = (jobId: string, status: AutoFixJob['status'], detail?: string) => {
    const job = storage.autoFix.jobs.get(jobId)
    if (!job || (job.status !== 'queued' && job.status !== 'running')) return
    storage.autoFix.jobs.update(jobId, {
      status,
      ...(detail === undefined ? {} : { detail }),
    })
    if (job.sessionId !== undefined) jobsBySession.delete(job.sessionId)
    emit()
  }

  /**
   * 暂停时收掉所有排队与运行中的任务（M8-05）：任务记为 `cancelled`，并中止对应的修复会话。
   * 取消不算一次尝试，也不记签名，恢复后同一份失败还能再修。
   */
  const cancelActiveJobs = (): number => {
    const active = storage.autoFix.jobs
      .list()
      .filter((job) => job.status === 'queued' || job.status === 'running')
    for (const job of active) {
      storage.autoFix.jobs.update(job.jobId, { status: 'cancelled', detail: 'paused' })
      storage.autoFix.watches.update(job.watchId, {
        lastSignature: null,
        attempts: Math.max(0, job.attempt - 1),
      })
      if (job.sessionId === undefined) continue
      jobsBySession.delete(job.sessionId)
      // 会话可能已经结束或即将结束；取消失败不影响暂停本身。
      try {
        void Promise.resolve(sessions.abort({ sessionId: job.sessionId })).catch(reportError)
      } catch (error) {
        reportError(error)
      }
    }
    return active.length
  }

  /** 完成或放弃时通知用户；通知本身失败不影响任务。 */
  const notifyFinished = (jobId: string, status: AutoFixJobStatus) => {
    if (status !== 'passed' && status !== 'gave_up') return
    const job = storage.autoFix.jobs.get(jobId)
    const watch = job === undefined ? undefined : storage.autoFix.watches.get(job.watchId)
    if (job === undefined || watch === undefined) return
    try {
      options.onJobFinished?.(job, watch)
    } catch (error) {
      reportError(error)
    }
  }

  /**
   * 将监视上仍未终态的任务（排队、运行、已推送）标记为终态，避免界面长期停在「进行中」。
   * 列表按创建时间倒序，通知只发最近一条。
   */
  const settleOutstandingJobs = (
    watchId: string,
    status: Exclude<AutoFixJob['status'], 'queued' | 'running' | 'pushed'>,
    detail?: string,
  ): void => {
    const updated: AutoFixJob[] = []
    for (const job of storage.autoFix.jobs.list({ watchId })) {
      if (!OUTSTANDING_JOB_STATUSES.has(job.status)) continue
      storage.autoFix.jobs.update(job.jobId, {
        status,
        ...(detail === undefined ? {} : { detail }),
      })
      if (job.sessionId !== undefined) jobsBySession.delete(job.sessionId)
      updated.push({ ...job, status })
    }
    if (updated.length === 0) return
    emit()
    if (status === 'passed' || status === 'gave_up') {
      notifyFinished(updated[0]!.jobId, status)
    }
  }

  /** 对已禁用但仍挂着未终态任务的监视做兜底收尾（应用启动或轮询时）。 */
  const reconcileDisabledWatchJobs = (watch: PullRequestWatchRecord) => {
    if (watch.enabled) return
    const hasOutstanding = storage.autoFix.jobs
      .list({ watchId: watch.watchId })
      .some((job) => OUTSTANDING_JOB_STATUSES.has(job.status))
    if (!hasOutstanding) return
    settleOutstandingJobs(watch.watchId, 'failed', '监视已停止')
  }

  /** 会话对应的任务与监视；不是自动修复会话时拒绝。 */
  const jobForSession = (sessionId: string) => {
    const job = storage.autoFix.jobs.getBySession(sessionId)
    const watch = job === undefined ? undefined : storage.autoFix.watches.get(job.watchId)
    if (job === undefined || watch === undefined) {
      throw new RpcError(AutoFixGitErrorCode.NotAutoFix)
    }
    return { job, watch }
  }

  const unsubscribeEvents = events.subscribe((sessionId, batch) => {
    const jobId = jobsBySession.get(sessionId)
    if (jobId !== undefined) {
      for (const event of batch) {
        if (event.type === 'turn.completed') {
          finishJob(jobId, 'failed', '修复完成但未推送提交')
          return
        }
        if (event.type === 'turn.failed' || event.type === 'turn.aborted') {
          finishJob(jobId, 'failed', '修复运行没有完成')
          return
        }
        if (event.type === 'session.crashed') {
          finishJob(jobId, 'failed', '修复会话异常退出')
          return
        }
      }
      return
    }
    if (paused || stopped) return
    if (batch.some((event) => event.type === 'turn.completed')) {
      const session = storage.sessions.get(sessionId)
      if (session?.kind === 'normal') {
        void discoverProject(session.projectPath, true)
          .then((added) => {
            if (added) return poll()
            return undefined
          })
          .catch(reportError)
      }
    }
  })

  /** 冲突修复时合并基准分支用的身份；与 `git_commit` 一致，不读取用户的 Git 配置。 */
  const IDENTITY = [
    '-c',
    'user.name=Cairn',
    '-c',
    'user.email=cairn@users.noreply.github.com',
  ] as const

  /** 先按用户本地 Git 环境拉取；失败且手头有可选平台令牌时用受控头再试一次。 */
  const fetchOrigin = async (repoDir: string, host?: string) => {
    const first = await git.run(['-C', repoDir, 'fetch', '--no-tags', 'origin'], {
      allowFail: true,
    })
    if (first.code === 0) return first
    let token: string | undefined
    try {
      token = await options.githubToken?.(host)
    } catch {
      token = undefined
    }
    if (token === undefined || token.trim() === '') return first
    return git.run(['-C', repoDir, 'fetch', '--no-tags', 'origin'], {
      allowFail: true,
      env: pushEnv(token, host),
    })
  }

  /** 读取项目远端信息与默认基准分支（`origin/HEAD` → `main`/`master`）。 */
  const inspectProjectGit = async (projectPath: string) => {
    const remoteRes = await git.run(['-C', projectPath, 'remote', 'get-url', 'origin'], {
      allowFail: true,
    })
    const parsed =
      remoteRes.code === 0 ? parseGitRemote(remoteRes.stdout.toString('utf8')) : undefined
    let baseBranch: string | undefined
    const sym = await git.run(['-C', projectPath, 'symbolic-ref', 'refs/remotes/origin/HEAD'], {
      allowFail: true,
    })
    if (sym.code === 0) {
      const ref = sym.stdout.toString('utf8').trim()
      if (ref.startsWith('refs/remotes/origin/')) {
        baseBranch = ref.slice('refs/remotes/origin/'.length).trim() || undefined
      }
    }
    if (baseBranch === undefined) {
      for (const candidate of ['main', 'master']) {
        const has = await git.run(
          ['-C', projectPath, 'rev-parse', '--verify', `refs/remotes/origin/${candidate}`],
          { allowFail: true },
        )
        if (has.code === 0) {
          baseBranch = candidate
          break
        }
      }
    }
    return {
      parsed,
      baseBranch: baseBranch ?? 'main',
    }
  }

  /** 纯 Git 检测 `headSha` 与 `baseSha` 是否存在合并冲突，不触碰任何工作区。 */
  const hasGitMergeConflict = async (
    projectPath: string,
    headSha: string,
    baseSha: string,
  ): Promise<boolean> => {
    const ancestor = await git.run(
      ['-C', projectPath, 'merge-base', '--is-ancestor', baseSha, headSha],
      { allowFail: true },
    )
    if (ancestor.code === 0) return false
    const modern = await git.run(
      ['-C', projectPath, 'merge-tree', '--write-tree', headSha, baseSha],
      { allowFail: true },
    )
    if (modern.code === 0) return false
    if (modern.code === 1) return true
    // 兼容 Git 2.32~2.37（不支持 `--write-tree`）：回退到经典三路 `git merge-tree`。
    const mb = await git.run(['-C', projectPath, 'merge-base', headSha, baseSha], {
      allowFail: true,
    })
    if (mb.code !== 0) return false
    const base = mb.stdout.toString('utf8').trim()
    if (base === '') return false
    const legacy = await git.run(['-C', projectPath, 'merge-tree', base, headSha, baseSha], {
      allowFail: true,
    })
    const out = legacy.stdout.toString('utf8')
    return (
      out.includes('<<<<<<<') || out.includes('changed in both') || out.includes('added in both')
    )
  }

  /**
   * 复用原项目的依赖目录（`node_modules` / `.venv`），前提是 `.gitignore` 已忽略它，
   * 这样 `git add -A` 绝不会把依赖目录提交进去，同时修复会话可以直接跑项目测试。
   */
  const linkProjectDependencies = async (projectPath: string, worktreeDir: string) => {
    for (const dir of DEPENDENCY_DIRS) {
      const source = join(projectPath, dir)
      const target = join(worktreeDir, dir)
      if (!existsSync(source) || pathPresent(target)) continue
      try {
        const ignored = await git.run(['-C', worktreeDir, 'check-ignore', '-q', dir], {
          allowFail: true,
        })
        if (ignored.code !== 0) continue
        symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
      } catch {
        // 依赖链接失败不阻断修复（可能由修复过程自己安装或不需要该依赖）。
      }
    }
  }

  /**
   * 把监视工作区重置到 PR 的 head 提交；位于用户仓库之外，可随时丢弃。
   * 冲突触发时再执行 `git merge origin/<base>`（M8-04）：冲突是预期结果，未合并文件交给会话解决。
   */
  const prepareWorktree = async (
    watch: PullRequestWatchRecord,
    pull: GithubPullRequest,
    trigger: AutoFixTrigger,
  ): Promise<{ directory: string; conflicts: string[] }> => {
    if (watch.remoteHost !== undefined || pull.number > 0) {
      const fetched = await fetchOrigin(watch.projectPath, watch.remoteHost)
      if (fetched.code !== 0) {
        throw new Error(`git fetch 失败：${fetched.stderr.trim()}`)
      }
    }
    const present = await git.run(
      ['-C', watch.projectPath, 'cat-file', '-e', `${pull.headSha}^{commit}`],
      { allowFail: true },
    )
    if (present.code !== 0) throw new Error('fetch 之后仍然找不到目标提交')
    const directory = worktreeOf(options.worktreesRoot, watch.watchId)
    if (existsSync(directory)) {
      const reset = await git.run(['-C', directory, 'reset', '--hard', pull.headSha], {
        allowFail: true,
      })
      if (reset.code !== 0) throw new Error(`重置监视工作区失败：${reset.stderr.trim()}`)
    } else {
      mkdirSync(options.worktreesRoot, { recursive: true })
      const added = await git.run(
        ['-C', watch.projectPath, 'worktree', 'add', '--detach', directory, pull.headSha],
        { allowFail: true },
      )
      if (added.code !== 0) throw new Error(`创建监视工作区失败：${added.stderr.trim()}`)
    }
    await linkProjectDependencies(watch.projectPath, directory)
    if (trigger !== 'conflict') return { directory, conflicts: [] }
    const merged = await git.run(
      ['-C', directory, ...IDENTITY, 'merge', '--no-edit', `origin/${pull.baseRef}`],
      { allowFail: true },
    )
    const unmerged = await git.run(['-C', directory, 'diff', '--name-only', '--diff-filter=U'], {
      allowFail: true,
    })
    const conflicts =
      unmerged.code === 0
        ? unmerged.stdout
            .toString('utf8')
            .split('\n')
            .map((file) => file.trim())
            .filter((file) => file !== '')
        : []
    // 非零且没有未合并文件：不是冲突，而是 base 分支不存在或工作区状态异常，别让会话去猜。
    if (merged.code !== 0 && conflicts.length === 0) {
      throw new Error(`合并 origin/${pull.baseRef} 失败：${merged.stderr.trim()}`)
    }
    return { directory, conflicts }
  }

  /** 取所有失败检查（最多前 3 个）的日志末尾，拼进修复提示；失败时不影响修复。 */
  const failureLog = async (watch: PullRequestWatchRecord, pull: GithubPullRequest) => {
    const failedChecks = pull.checks.filter(
      (item) =>
        item.status === 'completed' &&
        item.conclusion !== undefined &&
        FAILED_CONCLUSIONS.has(item.conclusion),
    )
    if (failedChecks.length === 0) return undefined
    const parts: string[] = []
    for (const check of failedChecks.slice(0, MAX_FAILED_LOGS_IN_BRIEF)) {
      try {
        const log = await github.checkLog({
          repo: watch.repo,
          checkRunId: check.id,
          ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
        })
        const tail = log.text.slice(-LOG_TAIL).trim()
        if (tail === '') continue
        parts.push(
          failedChecks.length === 1 ? tail : `[check: ${check.name} (id=${check.id})]\n${tail}`,
        )
      } catch (error) {
        reportError(error)
      }
    }
    return parts.length === 0 ? undefined : parts.join('\n\n')
  }

  /** 提取此前几次尝试的结局与助手回复，避免重试时失忆打转。 */
  const previousAttemptsSummary = (watchId: string): string[] => {
    const prior = storage.autoFix.jobs
      .list({ watchId, limit: 5 })
      .filter((job) => job.status !== 'queued' && job.status !== 'running')
      .reverse()
    const lines: string[] = []
    for (const job of prior) {
      let summary = ''
      if (job.sessionId !== undefined && events.readAfter !== undefined) {
        const recorded = events.readAfter(job.sessionId, 0)
        for (let i = recorded.length - 1; i >= 0; i--) {
          const ev = recorded[i]!
          if (ev.type === 'message.assistant.completed') {
            const text = ev.payload.content
              .flatMap((part) => (part.type === 'text' ? [part.text] : []))
              .join('')
              .trim()
            if (text !== '') {
              summary = ` — ${text.replace(/\s+/g, ' ').slice(0, 200)}`
              break
            }
          }
        }
      }
      const detail = job.detail ? `（${job.detail}）` : ''
      lines.push(`- 第 ${job.attempt} 次（${job.trigger}，状态：${job.status}${detail}）${summary}`)
    }
    return lines
  }

  const activeJobCount = (): number =>
    storage.autoFix.jobs
      .list({ limit: 100 })
      .filter((job) => job.status === 'queued' || job.status === 'running').length

  const startRepair = async (
    watch: PullRequestWatchRecord,
    pull: GithubPullRequest,
    repair: AutoFixRepair,
    localLog?: string,
  ) => {
    const previousAttempts = previousAttemptsSummary(watch.watchId)
    const jobId = createId()
    const attempt = watch.attempts + 1
    storage.autoFix.jobs.create({
      jobId,
      watchId: watch.watchId,
      trigger: repair.trigger,
      signature: repair.signature,
      status: 'queued',
      attempt,
    })
    // 先记下签名与次数：即使后面的准备失败，同一份提交也不会每 60 秒重试。
    // 评审意见同时记下已处理到的最新 id，推送后 head 变了也不会把同一批意见再修一次。
    const latestComment =
      repair.comments === undefined || repair.comments.length === 0
        ? undefined
        : Math.max(...repair.comments.map((comment) => comment.id))
    storage.autoFix.watches.update(watch.watchId, {
      lastSignature: repair.signature,
      attempts: attempt,
      lastEvaluatedAt: now(),
      ...(latestComment === undefined ? {} : { lastCommentId: latestComment }),
    })
    emit()

    try {
      const { directory: worktree, conflicts } = await prepareWorktree(watch, pull, repair.trigger)
      // 准备期间被暂停或取消：不再开会话，任务已经是最终状态。
      if (paused || stopped || storage.autoFix.jobs.get(jobId)?.status !== 'queued') return
      const project =
        storage.projects.getByPath(watch.projectPath) ??
        storage.projects.create({
          projectId: createId(),
          name: basename(watch.projectPath) || watch.repo,
          path: watch.projectPath,
        })
      const sessionId = createId()
      const sessionTitle =
        watch.prNumber !== undefined
          ? `自动修复 ${watch.repo}#${watch.prNumber}`
          : `自动修复 ${watch.repo}:${watch.branch}`
      storage.sessions.create({
        sessionId,
        projectId: project.projectId,
        workspacePath: worktree,
        title: sessionTitle,
        kind: 'auto-fix',
      })
      events.publish([
        {
          v: 1,
          sessionId,
          runId: sessionId,
          ts: now(),
          type: 'session.created',
          payload: {
            projectId: project.projectId,
            projectPath: project.path,
            workspacePath: worktree,
            title: sessionTitle,
          },
        },
      ])
      storage.autoFix.jobs.update(jobId, { status: 'running', sessionId })
      jobsBySession.set(sessionId, jobId)
      const log = localLog ?? (await failureLog(watch, pull))
      sessions.prompt({
        sessionId,
        content: [
          {
            type: 'text',
            text: repairBrief({
              pull,
              trigger: repair.trigger,
              failed: repair.failed,
              worktree,
              log,
              conflicts,
              ...(repair.comments === undefined ? {} : { comments: repair.comments }),
              ...(previousAttempts.length === 0 ? {} : { previousAttempts }),
            }),
          },
        ],
      })
      emit()
    } catch (error) {
      reportError(error)
      finishJob(jobId, 'failed', errorDetail(error))
    }
  }

  const handleRateLimitError = (error: unknown) => {
    if (error instanceof RpcError && error.code === GithubErrorCode.RateLimited) {
      const resetAt = error.params?.['resetAt']
      rateLimitedUntil =
        typeof resetAt === 'number' && Number.isFinite(resetAt)
          ? resetAt
          : now() + DEFAULT_RATE_LIMIT_BACKOFF_MS
    }
  }

  const runVerify = options.runVerify ?? defaultRunVerify

  const applyGaveUp = (watch: PullRequestWatchRecord, repair: AutoFixRepair) => {
    settleOutstandingJobs(watch.watchId, 'gave_up')
    storage.autoFix.watches.update(watch.watchId, {
      enabled: false,
      lastSignature: repair.signature,
      lastEvaluatedAt: now(),
    })
    const hasGaveUp = storage.autoFix.jobs
      .list({ watchId: watch.watchId })
      .some((job) => job.status === 'gave_up')
    if (!hasGaveUp) {
      const gaveUpId = createId()
      storage.autoFix.jobs.create({
        jobId: gaveUpId,
        watchId: watch.watchId,
        trigger: repair.trigger,
        signature: repair.signature,
        status: 'gave_up',
        attempt: watch.attempts,
      })
      emit()
      notifyFinished(gaveUpId, 'gave_up')
    } else {
      emit()
    }
    retireWatchWorktree(watch)
  }

  /** 纯 Git 评估：不依赖托管平台 API，直接按远端分支、本地验证命令与基准冲突触发修复。 */
  const evaluatePureGit = async (watch: PullRequestWatchRecord) => {
    const branch = watch.branch
    if (branch === undefined || branch === '') {
      storage.autoFix.watches.update(watch.watchId, { lastEvaluatedAt: now() })
      return
    }
    const fetched = await fetchOrigin(watch.projectPath, watch.remoteHost)
    if (fetched.code !== 0) {
      reportError(new Error(`git fetch 失败：${fetched.stderr.trim()}`))
      return
    }
    const headRefRes = await git.run(
      ['-C', watch.projectPath, 'rev-parse', '--verify', `refs/remotes/origin/${branch}`],
      { allowFail: true },
    )
    const localHeadRes =
      headRefRes.code === 0
        ? headRefRes
        : await git.run(
            ['-C', watch.projectPath, 'rev-parse', '--verify', `refs/heads/${branch}`],
            {
              allowFail: true,
            },
          )
    if (localHeadRes.code !== 0) {
      storage.autoFix.watches.update(watch.watchId, { lastEvaluatedAt: now() })
      return
    }
    const headSha = localHeadRes.stdout.toString('utf8').trim()
    if (headSha === '') return
    const info = await inspectProjectGit(watch.projectPath)
    const baseBranch = watch.baseBranch ?? info.baseBranch
    const baseRefRes = await git.run(
      ['-C', watch.projectPath, 'rev-parse', '--verify', `refs/remotes/origin/${baseBranch}`],
      { allowFail: true },
    )
    const baseSha = baseRefRes.code === 0 ? baseRefRes.stdout.toString('utf8').trim() : undefined

    const virtualPull: GithubPullRequest = {
      repo: watch.repo,
      number: watch.prNumber ?? 0,
      title: branch,
      url: '',
      state: 'open',
      draft: false,
      headRef: branch,
      headSha,
      headRepo: watch.repo,
      baseRef: baseBranch,
      checks: [],
    }
    const pushed = storage.autoFix.jobs
      .list({ watchId: watch.watchId })
      .filter((job) => job.status === 'pushed')

    let repair: AutoFixRepair | undefined
    let verifyLog: string | undefined

    if (watch.triggers.includes('ci') && watch.verifyCommand !== undefined) {
      const verifySig = `${headSha}:verify`
      const passedSig = `${headSha}:ok`
      if (watch.lastSignature !== verifySig && watch.lastSignature !== passedSig) {
        try {
          const { directory } = await prepareWorktree(watch, virtualPull, 'ci')
          const result = await runVerify(directory, watch.verifyCommand)
          if (result.code !== 0) {
            verifyLog = result.output.slice(-LOG_TAIL).trim()
            repair = {
              trigger: 'ci',
              signature: verifySig,
              failed: [watch.verifyCommand],
            }
          } else {
            storage.autoFix.watches.update(watch.watchId, { lastSignature: passedSig })
          }
        } catch (error) {
          reportError(error)
        }
      } else if (watch.lastSignature === verifySig) {
        repair = { trigger: 'ci', signature: verifySig, failed: [watch.verifyCommand] }
      }
    }

    if (repair === undefined && watch.triggers.includes('conflict') && baseSha) {
      const hasConflict = await hasGitMergeConflict(watch.projectPath, headSha, baseSha)
      if (hasConflict) {
        repair = { trigger: 'conflict', signature: `${headSha}:${baseSha}`, failed: [] }
      }
    }

    if (pushed.length > 0 && repair === undefined) {
      for (const job of pushed) storage.autoFix.jobs.update(job.jobId, { status: 'passed' })
      storage.autoFix.watches.update(watch.watchId, { lastEvaluatedAt: now() })
      emit()
      notifyFinished(pushed[0]!.jobId, 'passed')
      return
    }
    if (repair === undefined || repair.signature === watch.lastSignature) {
      storage.autoFix.watches.update(watch.watchId, { lastEvaluatedAt: now() })
      return
    }
    if (watch.attempts >= watch.maxAttempts) {
      applyGaveUp(watch, repair)
      return
    }
    if (paused || stopped || activeJobCount() >= maxConcurrent) return
    await startRepair(watch, virtualPull, repair, verifyLog)
  }

  const evaluatePostMerge = async (watch: PullRequestWatchRecord, pull: GithubPullRequest) => {
    const mergeSha = watch.postMergeSha
    if (mergeSha === undefined) return
    if (storage.autoFix.jobs.activeForWatch(watch.watchId) !== undefined) return
    let checks
    try {
      checks = await github.commitCheckRuns({
        repo: watch.repo,
        sha: mergeSha,
        ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
      })
    } catch (error) {
      handleRateLimitError(error)
      reportError(error)
      return
    }
    const headPull: GithubPullRequest = {
      ...pull,
      headSha: mergeSha,
      headRef: pull.baseRef,
      checks,
      state: 'open',
      draft: false,
      mergeableState: undefined,
      baseSha: undefined,
    }
    const repair = repairTrigger(headPull, watch.triggers, [])
    const pushed = storage.autoFix.jobs
      .list({ watchId: watch.watchId })
      .filter((job) => job.status === 'pushed')
    if (pushed.length > 0 && repair === undefined && pullRequestHeadChecksPass(headPull)) {
      for (const job of pushed) storage.autoFix.jobs.update(job.jobId, { status: 'passed' })
      storage.autoFix.watches.update(watch.watchId, {
        enabled: false,
        postMergeSha: null,
        lastEvaluatedAt: now(),
      })
      emit()
      notifyFinished(pushed[0]!.jobId, 'passed')
      retireWatchWorktree(watch)
      return
    }
    if (repair === undefined || repair.signature === watch.lastSignature) {
      storage.autoFix.watches.update(watch.watchId, { lastEvaluatedAt: now() })
      return
    }
    if (watch.attempts >= watch.maxAttempts) {
      applyGaveUp(watch, repair)
      return
    }
    if (paused || stopped || activeJobCount() >= maxConcurrent) return
    await startRepair(watch, headPull, repair)
  }

  const evaluate = async (watch: PullRequestWatchRecord) => {
    if (storage.autoFix.jobs.activeForWatch(watch.watchId) !== undefined) return
    if (watch.postMergeSha !== undefined && watch.prNumber !== undefined) {
      let pull: GithubPullRequest
      try {
        pull = await github.pullRequest({
          repo: watch.repo,
          number: watch.prNumber,
          ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
        })
      } catch (error) {
        handleRateLimitError(error)
        reportError(error)
        return
      }
      await evaluatePostMerge(watch, pull)
      return
    }
    if (watch.prNumber === undefined || watch.forge === 'git') {
      await evaluatePureGit(watch)
      return
    }
    let pull: GithubPullRequest
    try {
      pull = await github.pullRequest({
        repo: watch.repo,
        number: watch.prNumber,
        ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
      })
    } catch (error) {
      handleRateLimitError(error)
      reportError(error)
      return
    }
    if (pull.state === 'closed') {
      const merged = pull.merged === true && pull.mergeCommitSha !== undefined
      if (merged && watch.triggers.includes('ci')) {
        const mergeSha = pull.mergeCommitSha!
        storage.autoFix.watches.update(watch.watchId, {
          postMergeSha: mergeSha,
          lastEvaluatedAt: now(),
          enabled: true,
        })
        emit()
        await evaluatePostMerge({ ...watch, postMergeSha: mergeSha }, pull)
        return
      }
      const closedGreen = pullRequestHeadChecksPass(pull) && pullRequestHeadUpToDateWithBase(pull)
      if (closedGreen) {
        settleOutstandingJobs(watch.watchId, 'passed')
      } else {
        settleOutstandingJobs(watch.watchId, 'failed', 'Pull request closed')
      }
      storage.autoFix.watches.update(watch.watchId, { enabled: false, lastEvaluatedAt: now() })
      emit()
      retireWatchWorktree(watch)
      return
    }
    // 评审意见（M8-04）：第一次评估只建立基线，之后 id 更大的才算新意见。
    let comments: GithubReviewComment[] | undefined
    if (watch.triggers.includes('comment')) {
      try {
        comments = await github.reviewComments({
          repo: watch.repo,
          number: watch.prNumber,
          ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
        })
      } catch (error) {
        // 读不到意见不影响按检查项与冲突判断；下一轮再试。
        handleRateLimitError(error)
        reportError(error)
      }
    }
    let lastCommentId = watch.lastCommentId
    if (comments !== undefined && lastCommentId === undefined) {
      lastCommentId = comments.reduce((latest, comment) => Math.max(latest, comment.id), 0)
      storage.autoFix.watches.update(watch.watchId, { lastCommentId })
    }
    const newComments =
      comments === undefined ? [] : comments.filter((comment) => comment.id > (lastCommentId ?? 0))
    const repair = repairTrigger(pull, watch.triggers, newComments)
    // 上一次推送后检查通过：任务记为 passed，不再触发新的修复（M8-03 回检）。
    const pushed = storage.autoFix.jobs
      .list({ watchId: watch.watchId })
      .filter((job) => job.status === 'pushed')
    if (pushed.length > 0 && repair === undefined && pullRequestPushVerified(pull)) {
      // 之前几次推送也都已经通过（新的推送建立在它们之上），一并收尾，状态列表里不留过期的“已推送”。
      for (const job of pushed) storage.autoFix.jobs.update(job.jobId, { status: 'passed' })
      storage.autoFix.watches.update(watch.watchId, { lastEvaluatedAt: now() })
      emit()
      notifyFinished(pushed[0]!.jobId, 'passed')
      return
    }
    if (repair === undefined || repair.signature === watch.lastSignature) {
      storage.autoFix.watches.update(watch.watchId, { lastEvaluatedAt: now() })
      return
    }
    if (watch.attempts >= watch.maxAttempts) {
      applyGaveUp(watch, repair)
      return
    }
    // 评估期间用户暂停了监视，或全局并发修复已满：本轮先不动，等下次轮询再排队。
    if (paused || stopped || activeJobCount() >= maxConcurrent) return
    await startRepair(watch, pull, repair)
  }

  /** 用户移除过的监视：持久化在存储里，重启后也不会被自动发现加回来。 */
  const dismissedPull = (repo: string, prNumber: number): boolean =>
    storage.autoFix.dismissals.has(pullDismissalKey(repo, prNumber))
  const dismissedBranch = (projectPath: string, branch: string): boolean =>
    storage.autoFix.dismissals.has(branchDismissalKey(projectPath, branch))

  /**
   * 按项目当前分支自动探测：优先可选平台 PR/MR（有凭据时），
   * 否则退回纯 Git 底座探测（只要分支已推送到 `origin` 就可自动修冲突）。
   */
  const discoverProject = async (projectPath: string, force = false): Promise<boolean> => {
    if (paused || stopped || now() < rateLimitedUntil) return false
    if (storage.autoFix.watches.list().length >= AUTO_FIX_MAX_WATCHES) return false
    try {
      const branchRes = await git.run(['-C', projectPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
        allowFail: true,
      })
      if (branchRes.code !== 0) return false
      const branch = branchRes.stdout.toString('utf8').trim()
      if (branch === '' || DEFAULT_BRANCHES.has(branch)) return false
      const key = `${projectPath}\0${branch}`
      const lastChecked = discoveryCheckedAt.get(key)
      if (!force && lastChecked !== undefined && now() - lastChecked < discoveryIntervalMs) {
        return false
      }
      discoveryCheckedAt.set(key, now())
      const { parsed, baseBranch } = await inspectProjectGit(projectPath)
      if (parsed === undefined) return false

      const finder = github.openPullRequestByBranch
      let tryPureGit = parsed.forge === 'git' || finder === undefined
      if (!tryPureGit && finder !== undefined) {
        try {
          const pull = await finder({
            repo: parsed.repo,
            headBranch: branch,
            ...(parsed.host === undefined ? {} : { host: parsed.host }),
          })
          if (pull !== undefined) {
            if (pull.draft) return false
            if (dismissedPull(parsed.repo, pull.number)) return false
            if (storage.autoFix.watches.findByPullRequest(parsed.repo, pull.number) !== undefined) {
              return false
            }
            const existingBranchWatch = storage.autoFix.watches.findByBranch?.(projectPath, branch)
            if (existingBranchWatch !== undefined) {
              storage.autoFix.watches.update(existingBranchWatch.watchId, {
                prNumber: pull.number,
                forge: parsed.forge,
                ...(parsed.host === undefined ? {} : { remoteHost: parsed.host }),
              })
              emit()
              return true
            }
            if (storage.autoFix.watches.list().length >= AUTO_FIX_MAX_WATCHES) return false
            storage.autoFix.watches.create({
              watchId: createId(),
              repo: parsed.repo,
              prNumber: pull.number,
              branch,
              baseBranch,
              forge: parsed.forge,
              ...(parsed.host === undefined ? {} : { remoteHost: parsed.host }),
              projectPath,
              triggers: ['ci', 'conflict'],
              maxAttempts: AUTO_FIX_DEFAULT_ATTEMPTS,
            })
            emit()
            return true
          }
          return false
        } catch (error) {
          handleRateLimitError(error)
          if (error instanceof RpcError && error.code === GithubErrorCode.NotConnected) {
            // 没有托管平台凭据时，无感降级到纯 Git 分支探测。
            tryPureGit = true
          } else {
            reportError(error)
            return false
          }
        }
      }

      if (!tryPureGit) return false
      if (branch === baseBranch) return false
      if (dismissedBranch(projectPath, branch)) return false
      if (storage.autoFix.watches.findByBranch?.(projectPath, branch) !== undefined) return false
      if (storage.autoFix.watches.list().length >= AUTO_FIX_MAX_WATCHES) return false
      const lsRemote = await git.run(
        ['-C', projectPath, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`],
        { allowFail: true },
      )
      if (lsRemote.code !== 0 || lsRemote.stdout.toString('utf8').trim() === '') return false
      storage.autoFix.watches.create({
        watchId: createId(),
        repo: parsed.repo,
        branch,
        baseBranch,
        forge: 'git',
        ...(parsed.host === undefined ? {} : { remoteHost: parsed.host }),
        projectPath,
        triggers: ['conflict'],
        maxAttempts: AUTO_FIX_DEFAULT_ATTEMPTS,
      })
      emit()
      return true
    } catch (error) {
      reportError(error)
      return false
    }
  }

  const discoverProjects = async () => {
    const projects = storage.projects.list?.() ?? []
    for (const project of projects) {
      if (stopped || paused || now() < rateLimitedUntil) return
      if (project.archivedAt !== undefined || project.removedAt !== undefined) continue
      await discoverProject(project.path, false)
    }
  }

  /** 评估一轮；已经在评估时返回同一轮的 promise（恢复监视后立即触发也不会并发读两次）。 */
  const poll = (): Promise<void> => {
    if (stopped || paused || now() < rateLimitedUntil) return Promise.resolve()
    if (polling !== undefined) return polling
    const task = (async () => {
      await discoverProjects()
      for (const watch of storage.autoFix.watches.list()) {
        reconcileDisabledWatchJobs(watch)
        if (!watch.enabled || stopped || paused || now() < rateLimitedUntil) continue
        try {
          await evaluate(watch)
        } catch (error) {
          reportError(error)
        }
      }
      // 终态监视的工作区：任务或会话刚空闲下来的，在下一轮里补收。
      for (const watchId of [...pendingWorktreeCleanup]) {
        const watch = storage.autoFix.watches.get(watchId)
        if (watch === undefined || watch.enabled) {
          pendingWorktreeCleanup.delete(watchId)
          continue
        }
        retireWatchWorktree(watch)
      }
    })()
    const tracked = task.finally(() => {
      if (polling === tracked) polling = undefined
    })
    polling = tracked
    return tracked
  }

  /** 列出 `autofix-worktrees` 下由本服务创建的目录（`pr-<watchId>`）。 */
  const worktreeDirectories = (): { watchId: string; directory: string }[] => {
    if (!existsSync(options.worktreesRoot)) return []
    try {
      return readdirSync(options.worktreesRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('pr-'))
        .map((entry) => ({
          watchId: entry.name.slice('pr-'.length),
          directory: join(options.worktreesRoot, entry.name),
        }))
    } catch (error) {
      reportError(error)
      return []
    }
  }

  /** 从工作区里的 Git 记录反查项目根目录；用于回收已经没有监视记录的孤儿目录。 */
  const projectOfWorktree = async (directory: string): Promise<string | undefined> => {
    const result = await git.run(['-C', directory, 'rev-parse', '--git-common-dir'], {
      allowFail: true,
    })
    if (result.code !== 0) return undefined
    const raw = result.stdout.toString('utf8').trim()
    if (raw === '') return undefined
    const common = isAbsolute(raw) ? raw : resolve(directory, raw)
    return basename(common) === '.git' ? dirname(common) : undefined
  }

  /** 删除一个监视工作区：先让 Git 注销，再兜底清掉目录，避免异常退出后残留。 */
  const removeWorktreeAt = async (directory: string, projectPath?: string) => {
    if (projectPath !== undefined) {
      const removed = await git.run(
        ['-C', projectPath, 'worktree', 'remove', '--force', directory],
        { allowFail: true },
      )
      if (removed.code !== 0) {
        await git.run(['-C', projectPath, 'worktree', 'prune'], { allowFail: true })
      }
    }
    try {
      rmSync(directory, { recursive: true, force: true })
    } catch (error) {
      reportError(error)
    }
  }

  /** 删除监视工作区；失败只记录，不影响监视本身的删除。 */
  const removeWorktree = async (watch: PullRequestWatchRecord) => {
    await removeWorktreeAt(worktreeOf(options.worktreesRoot, watch.watchId), watch.projectPath)
  }

  /** 终态监视中仍在用工作区的任务或会话（排队/运行中的任务、还活着的修复会话）。 */
  const worktreeInUse = (watchId: string): boolean => {
    if (storage.autoFix.jobs.activeForWatch(watchId) !== undefined) return true
    const busy = options.isSessionBusy
    if (busy === undefined) return false
    return storage.autoFix.jobs
      .list({ watchId })
      .some((job) => job.sessionId !== undefined && busy(job.sessionId))
  }

  /**
   * 监视进入终态（合并后检查通过、PR 关闭、尝试用尽）后回收它的工作区，
   * 不再等到下次启动才清理 `autofix-worktrees/pr-<id>`。
   * 还有任务或会话在用目录时记下来，由轮询在它们空闲后重试；
   * 应用异常退出留下的目录仍由启动时的 `cleanupStaleWorktrees` 兜底。
   */
  const retireWatchWorktree = (watch: PullRequestWatchRecord): void => {
    if (worktreeInUse(watch.watchId)) {
      pendingWorktreeCleanup.add(watch.watchId)
      return
    }
    pendingWorktreeCleanup.delete(watch.watchId)
    void removeWorktree(watch)
  }

  /**
   * 启动时回收不再需要的监视工作区：只保留仍启用的监视。
   * 异常退出、用户关闭监视等情况下仍会留下目录，不清理会按监视数量持续累积。
   */
  const cleanupStaleWorktrees = async () => {
    const projects = new Set<string>()
    for (const { watchId, directory } of worktreeDirectories()) {
      const watch = storage.autoFix.watches.get(watchId)
      if (watch?.enabled === true) continue
      if (watch !== undefined) {
        projects.add(watch.projectPath)
        await removeWorktree(watch)
        continue
      }
      const projectPath = await projectOfWorktree(directory)
      if (projectPath !== undefined) projects.add(projectPath)
      await removeWorktreeAt(directory, projectPath)
    }
    // 目录可能已被手动删除，但 Git 里还留着注册记录。
    for (const projectPath of projects) {
      await git.run(['-C', projectPath, 'worktree', 'prune'], { allowFail: true })
    }
  }

  /** 建立一条监视并立即评估一次；重复与上限在这里统一拒绝。 */
  const createWatch = (input: {
    repo: string
    prNumber?: number | undefined
    branch?: string | undefined
    baseBranch?: string | undefined
    verifyCommand?: string | undefined
    forge?: AutoFixForge | undefined
    remoteHost?: string | undefined
    projectPath: string
    triggers?: readonly AutoFixTrigger[] | undefined
    maxAttempts?: number | undefined
  }): PullRequestWatchRecord => {
    if (
      input.prNumber !== undefined &&
      storage.autoFix.watches.findByPullRequest(input.repo, input.prNumber) !== undefined
    ) {
      throw new RpcError(AutoFixErrorCode.Duplicate, {
        repo: input.repo,
        prNumber: input.prNumber,
      })
    }
    if (
      input.branch !== undefined &&
      storage.autoFix.watches.findByBranch?.(input.projectPath, input.branch) !== undefined
    ) {
      throw new RpcError(AutoFixErrorCode.Duplicate, {
        repo: input.repo,
        branch: input.branch,
      })
    }
    if (storage.autoFix.watches.list().length >= AUTO_FIX_MAX_WATCHES) {
      throw new RpcError(AutoFixErrorCode.TooMany, { max: AUTO_FIX_MAX_WATCHES })
    }
    const watch = storage.autoFix.watches.create({
      watchId: createId(),
      repo: input.repo,
      ...(input.prNumber === undefined ? {} : { prNumber: input.prNumber }),
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
      ...(input.verifyCommand === undefined ? {} : { verifyCommand: input.verifyCommand }),
      ...(input.forge === undefined ? {} : { forge: input.forge }),
      ...(input.remoteHost === undefined ? {} : { remoteHost: input.remoteHost }),
      projectPath: input.projectPath,
      triggers: input.triggers ?? ['ci', 'conflict'],
      maxAttempts: input.maxAttempts ?? AUTO_FIX_DEFAULT_ATTEMPTS,
    })
    // 用户重新加回同一个 PR / 分支：清掉之前的“主动移除”记录。
    if (input.prNumber !== undefined) {
      storage.autoFix.dismissals.remove(pullDismissalKey(input.repo, input.prNumber))
    }
    if (input.branch !== undefined) {
      storage.autoFix.dismissals.remove(branchDismissalKey(input.projectPath, input.branch))
    }
    emit()
    void poll()
    return watch
  }

  /** 删除一条监视：记录“用户主动移除”，清理工作区。不存在时报 `storage.not_found`。 */
  const removeWatchById = async (watchId: string): Promise<void> => {
    const watch = storage.autoFix.watches.get(watchId)
    if (watch === undefined) throw new RpcError('storage.not_found', { watchId })
    if (watch.prNumber !== undefined) {
      storage.autoFix.dismissals.add(pullDismissalKey(watch.repo, watch.prNumber))
    }
    if (watch.branch !== undefined) {
      storage.autoFix.dismissals.add(branchDismissalKey(watch.projectPath, watch.branch))
    }
    storage.autoFix.watches.remove(watchId)
    await removeWorktree(watch)
  }

  return {
    contextFor(sessionId) {
      const job = storage.autoFix.jobs.getBySession(sessionId)
      const watch = job === undefined ? undefined : storage.autoFix.watches.get(job.watchId)
      return watch === undefined
        ? undefined
        : {
            repo: watch.repo,
            ...(watch.prNumber === undefined ? {} : { prNumber: watch.prNumber }),
            ...(watch.branch === undefined ? {} : { branch: watch.branch }),
          }
    },

    async commit(sessionId, { message }) {
      const { watch } = jobForSession(sessionId)
      const directory = worktreeOf(options.worktreesRoot, watch.watchId)
      if (!existsSync(directory)) {
        throw new RpcError(AutoFixGitErrorCode.CommitFailed, {
          reason: 'The auto-fix worktree is missing.',
        })
      }
      const added = await git.run(['-C', directory, 'add', '-A'], { allowFail: true })
      if (added.code !== 0) {
        throw new RpcError(AutoFixGitErrorCode.CommitFailed, {
          reason: errorDetail(new Error(added.stderr)),
        })
      }
      // `--signoff` 让提交带上与受控身份一致的 Signed-off-by（DCO，ADR-0039/0043）：
      // 自动修复提交的作者恒为 Cairn，模型若自行签署别的身份，CI 的 check-dco 会拒绝。
      const committed = await git.run(
        ['-C', directory, ...IDENTITY, 'commit', '--signoff', '-m', message],
        { allowFail: true },
      )
      if (committed.code !== 0) {
        throw new RpcError(AutoFixGitErrorCode.CommitFailed, {
          reason: errorDetail(new Error(committed.stderr)),
        })
      }
      const head = await git.run(['-C', directory, 'rev-parse', 'HEAD'], { allowFail: true })
      const sha = head.stdout.toString('utf8').trim()
      if (head.code !== 0 || sha === '') {
        throw new RpcError(AutoFixGitErrorCode.CommitFailed, {
          reason: 'Could not read the new commit.',
        })
      }
      return { sha }
    },

    async push(sessionId) {
      const { job, watch } = jobForSession(sessionId)
      const directory = worktreeOf(options.worktreesRoot, watch.watchId)
      if (!existsSync(directory)) {
        throw new RpcError(AutoFixGitErrorCode.PushFailed, {
          reason: 'The auto-fix worktree is missing.',
        })
      }
      const fetched = await fetchOrigin(directory, watch.remoteHost)
      if (fetched.code !== 0) {
        throw new RpcError(AutoFixGitErrorCode.PushFailed, {
          reason: errorDetail(new Error(fetched.stderr)),
        })
      }

      let baseSha: string | undefined
      let targetBranch: string | undefined
      if (watch.prNumber !== undefined && watch.forge !== 'git') {
        let pull: GithubPullRequest
        try {
          pull = await github.pullRequest({
            repo: watch.repo,
            number: watch.prNumber,
            ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
          })
        } catch (error) {
          throw new RpcError(AutoFixGitErrorCode.PushFailed, { reason: errorDetail(error) })
        }
        if (pull.state !== 'open') {
          throw new RpcError(AutoFixGitErrorCode.PushDenied, {
            reason: 'The pull request is not open.',
          })
        }
        // 只推送与 PR/MR 同仓库的分支：fork 的同名分支（例如也叫 `main`）不能推到基准仓库。
        if (pull.headRepo !== watch.repo) {
          throw new RpcError(AutoFixGitErrorCode.PushDenied, {
            reason: 'The pull request comes from a fork; only same-repository branches are pushed.',
          })
        }
        baseSha = pull.headSha
        targetBranch = pull.headRef
      } else {
        targetBranch = watch.branch
        if (targetBranch === undefined || targetBranch === '') {
          throw new RpcError(AutoFixGitErrorCode.PushFailed, {
            reason: 'The target branch is missing.',
          })
        }
        const remoteTip = await git.run(
          ['-C', directory, 'rev-parse', '--verify', `refs/remotes/origin/${targetBranch}`],
          { allowFail: true },
        )
        if (remoteTip.code === 0) {
          baseSha = remoteTip.stdout.toString('utf8').trim() || undefined
        }
      }

      if (baseSha !== undefined) {
        const present = await git.run(['-C', directory, 'cat-file', '-e', `${baseSha}^{commit}`], {
          allowFail: true,
        })
        if (present.code !== 0) {
          throw new RpcError(AutoFixGitErrorCode.PushDenied, {
            reason: 'The current remote branch head is not available locally; fetch and retry.',
          })
        }
        // 本地提交必须从远端当前 head 派生：不允许改写已推送的历史，也不允许推别的历史。
        const ancestor = await git.run(
          ['-C', directory, 'merge-base', '--is-ancestor', baseSha, 'HEAD'],
          { allowFail: true },
        )
        if (ancestor.code !== 0) {
          throw new RpcError(AutoFixGitErrorCode.PushDenied, {
            reason:
              'Local commits do not descend from the remote branch head; do not rewrite history.',
          })
        }
      }

      const head = await git.run(['-C', directory, 'rev-parse', 'HEAD'], { allowFail: true })
      const sha = head.stdout.toString('utf8').trim()
      if (head.code !== 0 || sha === '') {
        throw new RpcError(AutoFixGitErrorCode.PushFailed, {
          reason: 'Could not read the local commit.',
        })
      }
      if (baseSha !== undefined && sha === baseSha) {
        storage.autoFix.jobs.update(job.jobId, {
          status: 'pushed',
          detail: '远端已包含等价修复，无需推送',
        })
        emit()
        throw new RpcError(AutoFixGitErrorCode.NothingToPush)
      }

      // 优先用用户本机配置好的 Git 推送（SSH / 凭据助手 / 私有 Git 服务器均通用）。
      let pushed = await git.run(
        ['-C', directory, 'push', '--no-verify', 'origin', `HEAD:refs/heads/${targetBranch}`],
        { allowFail: true },
      )
      if (pushed.code !== 0) {
        let token: string | undefined
        try {
          token = await options.githubToken?.(watch.remoteHost)
        } catch (error) {
          throw new RpcError(AutoFixGitErrorCode.PushFailed, { reason: errorDetail(error) })
        }
        if (token !== undefined && token.trim() !== '') {
          const host = watch.remoteHost ?? 'github.com'
          if (watch.remoteHost !== undefined || GITHUB_REPO_PATTERN.test(watch.repo)) {
            pushed = await git.run(
              [
                '-C',
                directory,
                'push',
                '--no-verify',
                `https://${host}/${watch.repo}.git`,
                `HEAD:refs/heads/${targetBranch}`,
              ],
              { allowFail: true, env: pushEnv(token, host) },
            )
          }
        }
      }
      if (pushed.code !== 0) {
        throw new RpcError(AutoFixGitErrorCode.PushFailed, {
          reason: errorDetail(new Error(pushed.stderr || 'git push failed')),
        })
      }
      storage.autoFix.jobs.update(job.jobId, { status: 'pushed' })
      emit()
      return { sha, branch: targetBranch }
    },

    async checkLog(sessionId, input) {
      const { watch } = jobForSession(sessionId)
      if (watch.prNumber === undefined || watch.forge === 'git') {
        throw new RpcError('github.log_unavailable')
      }
      const pull = await github.pullRequest({
        repo: watch.repo,
        number: watch.prNumber,
        ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
      })
      const target =
        input.checkRunId !== undefined
          ? pull.checks.find((c) => c.id === input.checkRunId)
          : input.checkName !== undefined
            ? pull.checks.find((c) => c.name === input.checkName)
            : pull.checks.find(
                (c) =>
                  c.status === 'completed' &&
                  c.conclusion !== undefined &&
                  FAILED_CONCLUSIONS.has(c.conclusion),
              )
      const checkRunId = input.checkRunId ?? target?.id
      if (checkRunId === undefined) {
        throw new RpcError('github.log_unavailable')
      }
      const checkName = target?.name ?? input.checkName ?? `#${checkRunId}`
      const full = await github.checkLog({
        repo: watch.repo,
        checkRunId,
        ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
      })
      const totalChars = full.text.length
      const maxChars = Math.min(input.maxChars ?? MAX_CHECK_LOG_READ, 50_000)
      const start =
        input.offsetChars !== undefined
          ? Math.min(input.offsetChars, totalChars)
          : Math.max(0, totalChars - maxChars)
      const text = full.text.slice(start, start + maxChars)
      return {
        checkRunId,
        checkName,
        totalChars,
        offsetChars: start,
        text,
        truncated: full.truncated || start > 0 || start + text.length < totalChars,
      }
    },

    async comments(sessionId) {
      const { watch } = jobForSession(sessionId)
      if (watch.prNumber === undefined || watch.forge === 'git') {
        return { comments: [] }
      }
      const reader = github.allComments ?? github.reviewComments
      const comments = await reader({
        repo: watch.repo,
        number: watch.prNumber,
        ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
      })
      return { comments }
    },

    status: snapshot,

    addWatch({
      repo,
      prNumber,
      branch,
      baseBranch,
      verifyCommand,
      projectPath,
      triggers,
      maxAttempts,
    }) {
      createWatch({
        repo: repo ?? (basename(projectPath) || 'repo'),
        prNumber,
        branch,
        baseBranch,
        verifyCommand,
        forge: prNumber === undefined ? 'git' : undefined,
        projectPath,
        triggers:
          triggers ??
          (prNumber === undefined && verifyCommand === undefined
            ? ['conflict']
            : ['ci', 'conflict']),
        maxAttempts,
      })
      return snapshot()
    },

    async watchFromSession(sessionId, input) {
      const session = storage.sessions.get(sessionId)
      if (session === undefined) throw new RpcError('storage.not_found', { sessionId })
      // 只有用户自己的普通会话能开监视；修复会话与试运行不需要也不应该再开。
      if (session.kind !== 'normal') throw new RpcError(AutoFixGitErrorCode.NotAutoFix)
      const gitInfo = await inspectProjectGit(session.projectPath)
      if (input.prNumber !== undefined && input.repo !== undefined) {
        const pull = await github.pullRequest({
          repo: input.repo,
          number: input.prNumber,
          ...(gitInfo.parsed?.host === undefined ? {} : { host: gitInfo.parsed.host }),
        })
        return createWatch({
          repo: input.repo,
          prNumber: input.prNumber,
          branch: input.branch ?? pull.headRef,
          baseBranch: input.baseBranch ?? pull.baseRef,
          ...(input.verifyCommand === undefined ? {} : { verifyCommand: input.verifyCommand }),
          ...(gitInfo.parsed === undefined ? {} : { forge: gitInfo.parsed.forge }),
          ...(gitInfo.parsed?.host === undefined ? {} : { remoteHost: gitInfo.parsed.host }),
          projectPath: session.projectPath,
          ...(input.triggers === undefined ? {} : { triggers: input.triggers }),
        })
      }
      let branch = input.branch?.trim()
      if (!branch) {
        const branchRes = await git.run(
          ['-C', session.projectPath, 'rev-parse', '--abbrev-ref', 'HEAD'],
          { allowFail: true },
        )
        const current = branchRes.code === 0 ? branchRes.stdout.toString('utf8').trim() : ''
        if (current && current !== 'HEAD') branch = current
      }
      if (!branch) {
        throw new RpcError(AutoFixGitErrorCode.PushFailed, {
          reason: 'Could not determine git branch to watch.',
        })
      }
      const repo = input.repo ?? gitInfo.parsed?.repo ?? (basename(session.projectPath) || 'repo')
      const defaultTriggers: AutoFixTrigger[] =
        input.verifyCommand !== undefined ? ['ci', 'conflict'] : ['conflict']
      return createWatch({
        repo,
        branch,
        baseBranch: input.baseBranch ?? gitInfo.baseBranch,
        ...(input.verifyCommand === undefined ? {} : { verifyCommand: input.verifyCommand }),
        forge: 'git',
        ...(gitInfo.parsed?.host === undefined ? {} : { remoteHost: gitInfo.parsed.host }),
        projectPath: session.projectPath,
        triggers: input.triggers ?? defaultTriggers,
      })
    },

    updateWatch({ watchId, enabled, triggers, maxAttempts }) {
      const current = storage.autoFix.watches.get(watchId)
      const resetAttempts =
        enabled === true && current !== undefined && current.attempts >= current.maxAttempts
          ? 0
          : undefined
      if (enabled === false) {
        settleOutstandingJobs(watchId, 'failed', '监视已关闭')
      }
      storage.autoFix.watches.update(watchId, {
        ...(enabled === undefined ? {} : { enabled }),
        ...(triggers === undefined ? {} : { triggers }),
        ...(maxAttempts === undefined ? {} : { maxAttempts }),
        ...(resetAttempts === undefined ? {} : { attempts: resetAttempts }),
        // 重新启用时允许同一份提交再评估一次。
        ...(enabled === true ? { lastSignature: null } : {}),
      })
      emit()
      if (enabled === true) void poll()
      return snapshot()
    },

    async removeWatch({ watchId }) {
      await removeWatchById(watchId)
      emit()
      return snapshot()
    },

    async removeProjectWatches({ projectPath }) {
      const watches = storage.autoFix.watches
        .list()
        .filter((watch) => watch.projectPath === projectPath)
      for (const watch of watches) {
        await removeWatchById(watch.watchId)
      }
      if (watches.length > 0) emit()
      return snapshot()
    },

    setPaused({ paused: next }) {
      paused = next
      storage.autoFix.setPaused(next)
      if (next) cancelActiveJobs()
      emit()
      if (!next) void poll()
      return snapshot()
    },

    async mergePullRequest({ watchId }) {
      const watch = storage.autoFix.watches.get(watchId)
      if (watch === undefined || watch.prNumber === undefined) {
        throw new RpcError(AutoFixMergeErrorCode.NotEligible, {
          reason: 'Watch is not for an open pull request.',
        })
      }
      const pull = await github.pullRequest({
        repo: watch.repo,
        number: watch.prNumber,
        ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
      })
      await assertPullRequestMergeEligible(git, watch.projectPath, pull)
      try {
        await github.mergePullRequest({
          repo: watch.repo,
          number: watch.prNumber,
          ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
        })
      } catch (error) {
        throw new RpcError(AutoFixMergeErrorCode.MergeFailed, { reason: errorDetail(error) })
      }
      emit()
      void poll()
      return snapshot()
    },

    async enableAutoMerge({ watchId }) {
      const watch = storage.autoFix.watches.get(watchId)
      if (watch === undefined || watch.prNumber === undefined) {
        throw new RpcError(AutoFixMergeErrorCode.NotEligible, {
          reason: 'Watch is not for an open pull request.',
        })
      }
      const pull = await github.pullRequest({
        repo: watch.repo,
        number: watch.prNumber,
        ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
      })
      await assertPullRequestMergeEligible(git, watch.projectPath, pull)
      try {
        await github.enablePullRequestAutoMerge({
          repo: watch.repo,
          number: watch.prNumber,
          ...(watch.remoteHost === undefined ? {} : { host: watch.remoteHost }),
        })
      } catch (error) {
        throw new RpcError(AutoFixMergeErrorCode.AutoMergeFailed, { reason: errorDetail(error) })
      }
      emit()
      return snapshot()
    },

    start() {
      if (timer !== undefined) return
      stopped = false
      const interrupted = storage.autoFix.jobs.interruptActive()
      if (interrupted > 0) emit()
      for (const watch of storage.autoFix.watches.list()) {
        reconcileDisabledWatchJobs(watch)
      }
      // 只回收停用或已无记录的监视工作区；启用中的监视继续复用原目录。
      void cleanupStaleWorktrees().catch(reportError)
      timer = setInterval(() => void poll(), intervalMs)
      void poll()
    },

    stop() {
      stopped = true
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
      unsubscribeEvents()
    },

    poll,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
