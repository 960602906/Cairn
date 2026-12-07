/**
 * GitLab 只读接入（可选增强）：支持 `gitlab.com` 与私有化部署 GitLab。
 *
 * - 令牌优先从 `GITLAB_TOKEN` / `GL_TOKEN` 解析，其次经 `git credential fill` 读取；
 * - 实现与 `GithubService` 同构的只读接口，供自动修复服务在存在 GitLab 凭据时读取
 *   Merge Request、流水线作业失败日志与评论；不可用时退回纯 Git 模式。
 */
import {
  GithubErrorCode,
  RpcError,
  type GithubCheckConclusion,
  type GithubCheckRun,
  type GithubReviewComment,
} from '@cairn/protocol'
import {
  clipForgeLog,
  parseRateLimitResetMs,
  type FetchLike,
  type GithubService,
  type GithubTokenResolver,
} from './github-service.js'

const DEFAULT_GITLAB_HOST = 'gitlab.com'
const TOKEN_TTL_MS = 60_000

export interface GitlabTokenSources {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly readGitCredential?: (host: string) => Promise<string | undefined>
}

export function createGitlabTokenResolver(sources: GitlabTokenSources = {}): GithubTokenResolver {
  const cachedByHost = new Map<
    string,
    { readonly value: string | undefined; readonly at: number }
  >()
  return async (host = DEFAULT_GITLAB_HOST) => {
    const env = sources.env ?? process.env
    const fromEnv = (env['GITLAB_TOKEN'] ?? env['GL_TOKEN'])?.trim()
    if (fromEnv !== undefined && fromEnv !== '') return fromEnv
    if (sources.readGitCredential === undefined) return undefined
    const key = host.toLowerCase()
    const now = Date.now()
    const hit = cachedByHost.get(key)
    if (hit !== undefined && now - hit.at < TOKEN_TTL_MS) return hit.value
    const value = await sources.readGitCredential(host)
    cachedByHost.set(key, { value, at: now })
    return value
  }
}

export interface GitlabServiceOptions {
  readonly resolveToken: GithubTokenResolver
  readonly fetchImpl?: FetchLike
  readonly apiBase?: string
}

interface GitlabMrResponse {
  readonly iid?: unknown
  readonly title?: unknown
  readonly web_url?: unknown
  readonly state?: unknown
  readonly draft?: unknown
  readonly work_in_progress?: unknown
  readonly source_branch?: unknown
  readonly target_branch?: unknown
  readonly sha?: unknown
  readonly diff_refs?: { readonly head_sha?: unknown } | null
  readonly has_conflicts?: unknown
  readonly source_project_id?: unknown
  readonly target_project_id?: unknown
}

interface GitlabJobResponse {
  readonly id?: unknown
  readonly name?: unknown
  readonly status?: unknown
  readonly web_url?: unknown
  readonly started_at?: unknown
  readonly finished_at?: unknown
}

interface GitlabNoteResponse {
  readonly id?: unknown
  readonly system?: unknown
  readonly author?: { readonly username?: unknown } | null
  readonly body?: unknown
  readonly position?: { readonly new_path?: unknown; readonly new_line?: unknown } | null
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, max)
}

function mapJobStatus(raw: string): { status: string; conclusion?: GithubCheckConclusion } {
  switch (raw) {
    case 'success':
      return { status: 'completed', conclusion: 'success' }
    case 'failed':
      return { status: 'completed', conclusion: 'failure' }
    case 'canceled':
      return { status: 'completed', conclusion: 'cancelled' }
    case 'skipped':
    case 'manual':
      return { status: 'completed', conclusion: 'skipped' }
    case 'running':
      return { status: 'in_progress' }
    default:
      return { status: 'queued' }
  }
}

export function createGitlabService(options: GitlabServiceOptions): GithubService {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init))
  const fixedApi = options.apiBase === undefined ? undefined : options.apiBase.replace(/\/+$/, '')

  function baseFor(host?: string): string {
    if (fixedApi !== undefined) return fixedApi
    const normalized = host?.trim().toLowerCase() || DEFAULT_GITLAB_HOST
    if (!/^[a-z0-9.-]+$/.test(normalized)) throw new RpcError(GithubErrorCode.InvalidResponse)
    return `https://${normalized}/api/v4`
  }

  async function tokenOrThrow(host?: string): Promise<string> {
    const resolved = await options.resolveToken(host ?? DEFAULT_GITLAB_HOST)
    if (resolved === undefined || resolved === '') throw new RpcError(GithubErrorCode.NotConnected)
    return resolved
  }

  async function call(base: string, path: string, token: string): Promise<Response> {
    let response: Response
    try {
      response = await fetchImpl(`${base}${path}`, {
        headers: { authorization: `Bearer ${token}`, 'user-agent': 'Cairn' },
      })
    } catch (error) {
      throw new RpcError(GithubErrorCode.Network, {
        reason: error instanceof Error ? error.message.slice(0, 300) : 'network error',
      })
    }
    if (response.ok) return response
    if (response.status === 401 || response.status === 403) {
      throw new RpcError(GithubErrorCode.AuthFailed)
    }
    if (response.status === 404) throw new RpcError(GithubErrorCode.NotFound)
    if (response.status === 429) {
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

  return {
    async openPullRequestByBranch({ repo, headBranch, host }) {
      const base = baseFor(host)
      const token = await tokenOrThrow(host)
      const projectId = encodeURIComponent(repo)
      const listed = await json<unknown>(
        await call(
          base,
          `/projects/${projectId}/merge_requests?state=opened&source_branch=${encodeURIComponent(headBranch)}&per_page=5`,
          token,
        ),
      )
      if (!Array.isArray(listed)) return undefined
      for (const item of listed) {
        const raw = item as GitlabMrResponse
        if (typeof raw.iid !== 'number' || !Number.isInteger(raw.iid) || raw.iid <= 0) continue
        if (raw.draft === true || raw.work_in_progress === true) continue
        const headRef = text(raw.source_branch, 255)
        if (headRef !== headBranch) continue
        if (
          raw.source_project_id !== undefined &&
          raw.target_project_id !== undefined &&
          raw.source_project_id !== raw.target_project_id
        ) {
          continue
        }
        return {
          number: raw.iid,
          title: text(raw.title, 500) ?? `MR !${raw.iid}`,
          draft: false,
          headRef,
        }
      }
      return undefined
    },

    async pullRequest({ repo, number, host }) {
      const base = baseFor(host)
      const token = await tokenOrThrow(host)
      const projectId = encodeURIComponent(repo)
      const mr = await json<GitlabMrResponse>(
        await call(base, `/projects/${projectId}/merge_requests/${number}`, token),
      )
      const title = text(mr.title, 500)
      const url = text(mr.web_url, 4096)
      const headRef = text(mr.source_branch, 255)
      const baseRef = text(mr.target_branch, 255)
      const headSha = text(mr.sha ?? mr.diff_refs?.head_sha, 64)
      if (!title || !url || !headRef || !baseRef || !headSha) {
        throw new RpcError(GithubErrorCode.InvalidResponse)
      }
      const sameProject =
        mr.source_project_id === undefined ||
        mr.target_project_id === undefined ||
        mr.source_project_id === mr.target_project_id
      const checks: GithubCheckRun[] = []
      try {
        const pipelines = await json<unknown>(
          await call(
            base,
            `/projects/${projectId}/merge_requests/${number}/pipelines?per_page=1`,
            token,
          ),
        )
        const latestId =
          Array.isArray(pipelines) && typeof (pipelines[0] as { id?: unknown })?.id === 'number'
            ? (pipelines[0] as { id: number }).id
            : undefined
        if (latestId !== undefined) {
          const jobs = await json<unknown>(
            await call(
              base,
              `/projects/${projectId}/pipelines/${latestId}/jobs?per_page=100`,
              token,
            ),
          )
          if (Array.isArray(jobs)) {
            for (const rawJob of jobs) {
              const job = rawJob as GitlabJobResponse
              if (typeof job.id !== 'number' || !Number.isInteger(job.id) || job.id < 0) continue
              const name = text(job.name, 300)
              const rawStatus = text(job.status, 40)
              if (!name || !rawStatus) continue
              const mapped = mapJobStatus(rawStatus)
              const detailsUrl = text(job.web_url, 4096)
              checks.push({
                id: job.id,
                name,
                status: mapped.status,
                ...(mapped.conclusion === undefined ? {} : { conclusion: mapped.conclusion }),
                ...(detailsUrl === undefined ? {} : { detailsUrl }),
              })
            }
          }
        }
      } catch {
        // 仓库未开启 GitLab CI 时返回空检查列表，仍保留冲突与评审意见判断。
      }
      checks.sort((a, b) => a.name.localeCompare(b.name))
      return {
        repo,
        number,
        title,
        url,
        state: mr.state === 'opened' ? 'open' : 'closed',
        draft: mr.draft === true || mr.work_in_progress === true,
        headRef,
        headSha,
        ...(sameProject ? { headRepo: repo } : {}),
        baseRef,
        ...(mr.has_conflicts === true ? { mergeableState: 'dirty' } : { mergeableState: 'clean' }),
        checks,
      }
    },

    async reviewComments({ repo, number, host }) {
      const base = baseFor(host)
      const token = await tokenOrThrow(host)
      const projectId = encodeURIComponent(repo)
      const notes = await json<unknown>(
        await call(
          base,
          `/projects/${projectId}/merge_requests/${number}/notes?per_page=100&sort=asc&order_by=created_at`,
          token,
        ),
      )
      const comments: GithubReviewComment[] = []
      if (Array.isArray(notes)) {
        for (const item of notes) {
          const note = item as GitlabNoteResponse
          if (note.system === true) continue
          if (typeof note.id !== 'number' || !Number.isInteger(note.id) || note.id < 0) continue
          const author = text(note.author?.username, 120)
          const body = text(note.body, 4000)
          if (!author || !body) continue
          const filePath = text(note.position?.new_path, 1024)
          const line =
            typeof note.position?.new_line === 'number' &&
            Number.isInteger(note.position.new_line) &&
            note.position.new_line >= 0
              ? note.position.new_line
              : undefined
          comments.push({
            id: note.id,
            author,
            body,
            ...(filePath === undefined ? {} : { path: filePath }),
            ...(line === undefined ? {} : { line }),
            source: filePath === undefined ? 'issue' : 'inline',
          })
        }
      }
      comments.sort((a, b) => a.id - b.id)
      return comments
    },

    async allComments(input) {
      return this.reviewComments(input)
    },

    async checkLog({ repo, checkRunId, host }) {
      const base = baseFor(host)
      const token = await tokenOrThrow(host)
      const projectId = encodeURIComponent(repo)
      const response = await call(base, `/projects/${projectId}/jobs/${checkRunId}/trace`, token)
      return clipForgeLog(await response.text())
    },

    async commitCheckRuns() {
      return []
    },

    async mergePullRequest() {
      throw new RpcError(GithubErrorCode.InvalidResponse, {
        reason: 'GitLab merge is not supported through this API yet.',
      })
    },

    async enablePullRequestAutoMerge() {
      throw new RpcError(GithubErrorCode.InvalidResponse, {
        reason: 'GitLab auto-merge is not supported through this API yet.',
      })
    },
  }
}
