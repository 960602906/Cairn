/**
 * GitHub 只读服务（M8-01 / M8-04）：PR 快照、失败检查日志与评审意见。
 *
 * - 令牌自动解析，不需要界面配置：先看环境变量 `GH_TOKEN` / `GITHUB_TOKEN`，再问本机
 *   `gh auth token`；明文只在本进程的请求里使用；
 * - 不轮询、不订阅、不写回：轮询由自动修复服务负责，推送经受控 Git 工具在主进程执行（M8-03）；
 * - 网络错误统一映射成 `github.*` 错误码；
 * - 不在日志或错误参数里带令牌，也不把完整响应体塞进错误；
 * - 端到端测试用 `CAIRN_GITHUB_API_URL` 指向本机假服务（仅开发构建，只接受 HTTPS 或回环 HTTP）。
 *
 * 不依赖 Electron：`fetch` 与令牌来源都由调用方注入，单元测试用假实现。
 */
import { execFile } from 'node:child_process'
import path from 'node:path'
import { unzipSync } from 'fflate'
import {
  GITHUB_LOG_MAX_CHARS,
  GITHUB_REPO_PATTERN,
  GithubCheckConclusion,
  GithubErrorCode,
  RpcError,
  type GithubCheckLog,
  type GithubCheckRun,
  type GithubPullRequest,
  type GithubReviewComment,
} from '@cairn/protocol'

/** 令牌解析函数：没有可用令牌时返回 `undefined`。 */
export type GithubTokenResolver = () => Promise<string | undefined>

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface GithubServiceOptions {
  /** 每次请求前解析令牌；见 `createGithubTokenResolver`。 */
  readonly resolveToken: GithubTokenResolver
  /** 默认使用全局 `fetch`。 */
  readonly fetchImpl?: FetchLike
  /** API 根地址；默认 GitHub 公共 API。端到端测试用 `CAIRN_GITHUB_API_URL` 指向本机假服务。 */
  readonly apiBase?: string
}

export interface GithubOpenPullSummary {
  readonly number: number
  readonly title: string
  readonly draft: boolean
  readonly headRef: string
}

export interface GithubService {
  pullRequest(input: { repo: string; number: number }): Promise<GithubPullRequest>
  checkLog(input: { repo: string; checkRunId: number }): Promise<GithubCheckLog>
  /** PR 的行内评审意见，按 id 升序（M8-04）；最多最近 100 条。 */
  reviewComments(input: { repo: string; number: number }): Promise<GithubReviewComment[]>
  /** PR 全部评审意见（行内评论 + PR 主楼对话评论 + 评审总结），按来源与 id 排序。 */
  allComments?(input: { repo: string; number: number }): Promise<GithubReviewComment[]>
  /** 根据本地分支名自动发现同仓库下已开启的非草稿 PR。 */
  openPullRequestByBranch?(input: {
    repo: string
    headBranch: string
  }): Promise<GithubOpenPullSummary | undefined>
}

export interface GithubTokenSources {
  /** 默认是 `process.env`。 */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 读取 `gh auth token`；测试注入。默认调用本机 `gh`。 */
  readonly readGhToken?: () => Promise<string | undefined>
}

/** `gh` 的结果缓存多久；轮询时不必每次都起子进程。 */
const GH_TOKEN_TTL_MS = 60_000

/**
 * `gh` 的候选路径。GUI 启动的应用 PATH 往往很短：macOS 上只有
 * `/usr/bin:/bin:/usr/sbin:/sbin`，Homebrew 安装的 `gh` 不在其中，所以不能只靠 `execFile('gh')`。
 */
export function ghAuthCandidates(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  if (platform === 'win32') {
    const programFiles = env['ProgramFiles']
    return [
      'gh.exe',
      ...(programFiles === undefined
        ? []
        : [path.win32.join(programFiles, 'GitHub CLI', 'gh.exe')]),
    ]
  }
  if (platform === 'darwin') return ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']
  return ['gh', '/usr/bin/gh', '/usr/local/bin/gh', '/snap/bin/gh']
}

type GhTokenRunner = (file: string) => Promise<string | undefined>

/** 执行一次 `gh`，测试可以替换；参数与 `execFile` 保持一致的最小子集。 */
export type GhCommandRunner = (
  file: string,
  args: readonly string[],
  options: { readonly timeout: number; readonly windowsHide: boolean },
  callback: (error: Error | null, stdout: string) => void,
) => void

const execGh: GhCommandRunner = (file, args, options, callback) => {
  execFile(file, args, options, (error, stdout) => callback(error, stdout))
}

/** 从单个 `gh` 可执行文件读取令牌；没装、未登录、超时或输出为空都返回 `undefined`。 */
export function runGhAuthToken(
  file: string,
  run: GhCommandRunner = execGh,
): Promise<string | undefined> {
  return new Promise((resolvePromise) => {
    run(file, ['auth', 'token'], { timeout: 5_000, windowsHide: true }, (error, stdout) => {
      if (error) {
        resolvePromise(undefined)
        return
      }
      const token = stdout.trim()
      resolvePromise(token === '' ? undefined : token)
    })
  })
}

/** 依次尝试候选路径，返回第一个非空令牌。 */
export async function readGhAuthToken(
  candidates: readonly string[] = ghAuthCandidates(),
  run: GhTokenRunner = runGhAuthToken,
): Promise<string | undefined> {
  for (const candidate of candidates) {
    const token = await run(candidate)
    if (token !== undefined && token !== '') return token
  }
  return undefined
}

/**
 * 自动解析 GitHub 令牌：环境变量优先，其次使用本机 `gh auth token`。
 * 只要用户在该环境里能提交/创建 PR，自动修复就能直接工作。
 */
export function createGithubTokenResolver(sources: GithubTokenSources = {}): GithubTokenResolver {
  let cached: { readonly value: string | undefined; readonly at: number } | undefined
  return async () => {
    const env = sources.env ?? process.env
    const fromEnv = (env['GH_TOKEN'] ?? env['GITHUB_TOKEN'])?.trim()
    if (fromEnv !== undefined && fromEnv !== '') return fromEnv
    const now = Date.now()
    if (cached !== undefined && now - cached.at < GH_TOKEN_TTL_MS) return cached.value
    const value = await (sources.readGhToken ?? readGhAuthToken)()
    cached = { value, at: now }
    return value
  }
}

const API = 'https://api.github.com'

/**
 * 校验并归一化测试用的 API 根地址（M8-05）：只接受 HTTPS 或回环地址上的 HTTP，
 * 其它值忽略，免得把令牌发到别处。只在开发构建里由启动代码调用。
 */
export function normalizeGithubApiBase(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed === '') return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  const loopback =
    url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return undefined
  if (url.username !== '' || url.password !== '') return undefined
  return url.origin
}

/** 详情地址里的 Actions 任务 / 运行 id。 */
const JOB_IN_URL = /\/job\/(\d+)/
const RUN_IN_URL = /\/runs\/(\d+)/

interface PullResponse {
  readonly title?: unknown
  readonly html_url?: unknown
  readonly state?: unknown
  readonly draft?: unknown
  readonly head?: {
    readonly ref?: unknown
    readonly sha?: unknown
    readonly repo?: { readonly full_name?: unknown } | null
  }
  readonly base?: { readonly ref?: unknown }
  readonly mergeable_state?: unknown
}

interface CheckRunResponse {
  readonly id?: unknown
  readonly name?: unknown
  readonly status?: unknown
  readonly conclusion?: unknown
  readonly details_url?: unknown
  readonly started_at?: unknown
  readonly completed_at?: unknown
}

interface CheckListResponse {
  readonly check_runs?: unknown
}

interface ReviewCommentResponse {
  readonly id?: unknown
  readonly user?: { readonly login?: unknown }
  readonly body?: unknown
  readonly path?: unknown
  readonly line?: unknown
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, max)
}

function ms(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function conclusion(value: unknown): GithubCheckConclusion | undefined {
  return GithubCheckConclusion.safeParse(value).success
    ? (value as GithubCheckConclusion)
    : undefined
}

function toReviewComment(raw: ReviewCommentResponse): GithubReviewComment | undefined {
  if (typeof raw.id !== 'number' || !Number.isInteger(raw.id) || raw.id < 0) return undefined
  const author = text(raw.user?.login, 120)
  const body = text(raw.body, 4000)
  if (author === undefined || body === undefined) return undefined
  const path = text(raw.path, 1024)
  const line =
    typeof raw.line === 'number' && Number.isInteger(raw.line) && raw.line >= 0
      ? raw.line
      : undefined
  return {
    id: raw.id,
    author,
    body,
    ...(path === undefined ? {} : { path }),
    ...(line === undefined ? {} : { line }),
  }
}

function toCheckRun(raw: CheckRunResponse): GithubCheckRun | undefined {
  if (typeof raw.id !== 'number' || !Number.isInteger(raw.id) || raw.id < 0) return undefined
  const name = text(raw.name, 300)
  const status = text(raw.status, 40)
  if (name === undefined || status === undefined) return undefined
  const detailsUrl = text(raw.details_url, 4096)
  const startedAt = ms(raw.started_at)
  const completedAt = ms(raw.completed_at)
  const verdict = conclusion(raw.conclusion)
  return {
    id: raw.id,
    name,
    status,
    ...(verdict === undefined ? {} : { conclusion: verdict }),
    ...(detailsUrl === undefined ? {} : { detailsUrl }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(completedAt === undefined ? {} : { completedAt }),
  }
}

/** 日志文本只保留末尾，失败原因通常在最后。 */
function clip(textValue: string): { text: string; truncated: boolean } {
  const chars = [...textValue]
  if (chars.length <= GITHUB_LOG_MAX_CHARS) return { text: textValue, truncated: false }
  return { text: chars.slice(-GITHUB_LOG_MAX_CHARS).join(''), truncated: true }
}

/** 任务日志是 zip；解压失败时按纯文本处理（测试替身与旧接口）。 */
function decodeLog(bytes: Uint8Array): string {
  try {
    const files = unzipSync(bytes)
    const names = Object.keys(files).sort()
    return names.map((name) => new TextDecoder().decode(files[name])).join('\n')
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

const MAX_ETAG_ENTRIES = 200

function parseRateLimitResetMs(headers: Headers, now = Date.now()): number | undefined {
  const retryAfter = headers.get('retry-after')?.trim()
  if (retryAfter !== undefined && retryAfter !== '') {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) return now + seconds * 1_000
  }
  const reset = headers.get('x-ratelimit-reset')?.trim()
  if (reset !== undefined && reset !== '') {
    const epochSeconds = Number(reset)
    if (Number.isFinite(epochSeconds) && epochSeconds > 0) return epochSeconds * 1_000
  }
  return undefined
}

export function createGithubService(options: GithubServiceOptions): GithubService {
  const { resolveToken } = options
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init))
  const api = options.apiBase === undefined ? API : options.apiBase.replace(/\/+$/, '')
  const etagCache = new Map<string, { readonly etag: string; readonly data: unknown }>()

  async function tokenOrThrow(): Promise<string> {
    const resolved = await resolveToken()
    if (resolved === undefined || resolved === '') {
      throw new RpcError(GithubErrorCode.NotConnected)
    }
    return resolved
  }

  async function call(
    path: string,
    token: string,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    let response: Response
    try {
      response = await fetchImpl(`${api}${path}`, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'Cairn',
          ...extraHeaders,
        },
      })
    } catch (error) {
      throw new RpcError(GithubErrorCode.Network, {
        reason: error instanceof Error ? error.message.slice(0, 300) : 'network error',
      })
    }
    if (response.ok || response.status === 304) return response
    if (response.status === 401) throw new RpcError(GithubErrorCode.AuthFailed)
    if (response.status === 404) throw new RpcError(GithubErrorCode.NotFound)
    if (
      response.status === 429 ||
      (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
    ) {
      const resetAt = parseRateLimitResetMs(response.headers)
      throw new RpcError(
        GithubErrorCode.RateLimited,
        resetAt === undefined ? undefined : { resetAt },
      )
    }
    throw new RpcError(GithubErrorCode.Network, { status: response.status })
  }

  async function json<T>(response: Response): Promise<T> {
    try {
      return (await response.json()) as T
    } catch {
      throw new RpcError(GithubErrorCode.InvalidResponse)
    }
  }

  async function callJson<T>(path: string, token: string): Promise<T> {
    const key = `${api}${path}`
    const cached = etagCache.get(key)
    const response = await call(
      path,
      token,
      cached === undefined ? undefined : { 'if-none-match': cached.etag },
    )
    if (response.status === 304) {
      if (cached !== undefined) return cached.data as T
      throw new RpcError(GithubErrorCode.InvalidResponse)
    }
    const data = await json<T>(response)
    const etag = response.headers.get('etag')?.trim()
    if (etag !== undefined && etag !== '') {
      if (etagCache.has(key)) etagCache.delete(key)
      etagCache.set(key, { etag, data })
      if (etagCache.size > MAX_ETAG_ENTRIES) {
        const oldest = etagCache.keys().next().value
        if (oldest !== undefined) etagCache.delete(oldest)
      }
    }
    return data
  }

  return {
    async pullRequest({ repo, number }) {
      const token = await tokenOrThrow()
      const pull = await callJson<PullResponse>(`/repos/${repo}/pulls/${number}`, token)
      const title = text(pull.title, 500)
      const url = text(pull.html_url, 4096)
      const headRef = text(pull.head?.ref, 255)
      const headSha = text(pull.head?.sha, 64)
      const headRepoName = text(pull.head?.repo?.full_name, 201)
      const headRepo =
        headRepoName !== undefined && GITHUB_REPO_PATTERN.test(headRepoName)
          ? headRepoName
          : undefined
      const baseRef = text(pull.base?.ref, 255)
      if (
        title === undefined ||
        url === undefined ||
        headRef === undefined ||
        headSha === undefined ||
        baseRef === undefined
      ) {
        throw new RpcError(GithubErrorCode.InvalidResponse)
      }
      const checks: GithubCheckRun[] = []
      const listed = await callJson<CheckListResponse>(
        `/repos/${repo}/commits/${headSha}/check-runs?per_page=100`,
        token,
      )
      if (Array.isArray(listed.check_runs)) {
        for (const item of listed.check_runs) {
          const parsed = toCheckRun(item as CheckRunResponse)
          if (parsed !== undefined) checks.push(parsed)
        }
      }
      checks.sort((a, b) => a.name.localeCompare(b.name))
      const mergeableState = text(pull.mergeable_state, 40)
      return {
        repo,
        number,
        title,
        url,
        state: pull.state === 'closed' ? 'closed' : 'open',
        draft: pull.draft === true,
        headRef,
        headSha,
        ...(headRepo === undefined ? {} : { headRepo }),
        baseRef,
        ...(mergeableState === undefined ? {} : { mergeableState }),
        checks,
      }
    },

    async reviewComments({ repo, number }) {
      const token = await tokenOrThrow()
      // 从新到旧取最近的 100 条；只需要找出比上次更新的那些。
      const listed = await callJson<unknown>(
        `/repos/${repo}/pulls/${number}/comments?per_page=100&sort=created&direction=desc`,
        token,
      )
      const comments: GithubReviewComment[] = []
      if (Array.isArray(listed)) {
        for (const item of listed) {
          const parsed = toReviewComment(item as ReviewCommentResponse)
          if (parsed !== undefined) comments.push(parsed)
        }
      }
      comments.sort((a, b) => a.id - b.id)
      return comments
    },

    async allComments({ repo, number }) {
      const token = await tokenOrThrow()
      const inline = (await this.reviewComments({ repo, number })).map((item) => ({
        ...item,
        source: 'inline' as const,
      }))
      const extras: GithubReviewComment[] = []
      try {
        const issueList = await callJson<unknown>(
          `/repos/${repo}/issues/${number}/comments?per_page=100&sort=created&direction=desc`,
          token,
        )
        if (Array.isArray(issueList)) {
          for (const item of issueList) {
            const parsed = toReviewComment(item as ReviewCommentResponse)
            if (parsed !== undefined) extras.push({ ...parsed, source: 'issue' })
          }
        }
      } catch {
        // 最小桩服务或未启用 issue 评论时保留行内评论即可。
      }
      try {
        const reviews = await callJson<unknown>(
          `/repos/${repo}/pulls/${number}/reviews?per_page=100`,
          token,
        )
        if (Array.isArray(reviews)) {
          for (const item of reviews) {
            const parsed = toReviewComment(item as ReviewCommentResponse)
            if (parsed !== undefined) extras.push({ ...parsed, source: 'review' })
          }
        }
      } catch {
        // 最小桩服务不支持 reviews 时忽略。
      }
      extras.sort((a, b) => a.id - b.id)
      return [...inline, ...extras]
    },

    async openPullRequestByBranch({ repo, headBranch }) {
      const token = await tokenOrThrow()
      const owner = repo.split('/')[0]
      if (!owner) return undefined
      const head = encodeURIComponent(`${owner}:${headBranch}`)
      const listed = await callJson<unknown>(
        `/repos/${repo}/pulls?state=open&head=${head}&per_page=5`,
        token,
      )
      if (!Array.isArray(listed)) return undefined
      for (const item of listed) {
        const raw = item as {
          readonly number?: unknown
          readonly title?: unknown
          readonly draft?: unknown
          readonly head?: {
            readonly ref?: unknown
            readonly repo?: { readonly full_name?: unknown } | null
          }
        }
        if (typeof raw.number !== 'number' || !Number.isInteger(raw.number) || raw.number <= 0) {
          continue
        }
        if (raw.draft === true) continue
        const headRef = text(raw.head?.ref, 255)
        if (headRef !== headBranch) continue
        const headRepo = text(raw.head?.repo?.full_name, 201)
        if (headRepo !== undefined && headRepo !== repo) continue
        return {
          number: raw.number,
          title: text(raw.title, 500) ?? `PR #${raw.number}`,
          draft: false,
          headRef,
        }
      }
      return undefined
    },

    async checkLog({ repo, checkRunId }) {
      const token = await tokenOrThrow()
      const run = await json<CheckRunResponse>(
        await call(`/repos/${repo}/check-runs/${checkRunId}`, token),
      )
      const details = text(run.details_url, 4096)
      if (details === undefined) throw new RpcError(GithubErrorCode.LogUnavailable)
      const job = JOB_IN_URL.exec(details)?.[1]
      const actionsRun = RUN_IN_URL.exec(details)?.[1]
      const path =
        job !== undefined
          ? `/repos/${repo}/actions/jobs/${job}/logs`
          : actionsRun !== undefined
            ? `/repos/${repo}/actions/runs/${actionsRun}/logs`
            : undefined
      if (path === undefined) throw new RpcError(GithubErrorCode.LogUnavailable)
      const response = await call(path, token)
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(await response.arrayBuffer())
      } catch (error) {
        throw new RpcError(GithubErrorCode.LogUnavailable, {
          reason: error instanceof Error ? error.message.slice(0, 300) : 'log download failed',
        })
      }
      return clip(decodeLog(bytes))
    },
  }
}
