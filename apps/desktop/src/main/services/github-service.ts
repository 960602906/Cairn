/**
 * GitHub PR / Issue 集成服务（docs/design/github-integration.md）：
 * - 复用本机 `gh` CLI（execFile 参数数组化，严禁 shell 拼接）；
 * - 严格保持只读查询与确认写操作分离：`git push` / `gh pr create` 只由用户在界面确认触发；
 * - PR 标题与说明草稿优先调用辅助模型自动生成，失败时退回本地提交摘要。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { CredentialProvider } from '@cairn/core'
import {
  RpcError,
  type GithubCheckItem,
  type GithubCheckStatus,
  type GithubComment,
  type GithubItemContext,
  type GithubPrDraft,
  type GithubPrSummary,
  type GithubStatus,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import { parseGitRemote } from './git-info.js'
import type { TitleSettings } from './title-service.js'

const execFileAsync = promisify(execFile)
const GH_TIMEOUT_MS = 12_000
const PR_DRAFT_MAX_OUTPUT_TOKENS = 512

export type ExecCommandFn = (
  file: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly timeout: number },
) => Promise<{ readonly stdout: string; readonly stderr: string }>

export interface GithubServiceOptions {
  readonly storage: { readonly sessions: Pick<Storage['sessions'], 'get'> }
  readonly settings: TitleSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  readonly exec?: ExecCommandFn
  readonly complete?: CompleteFn
}

export interface GithubService {
  status(params: { readonly sessionId: string }): Promise<GithubStatus>
  prCurrent(params: {
    readonly sessionId: string
  }): Promise<{ readonly pr?: GithubPrSummary; readonly commitsAhead: number }>
  prDraft(params: {
    readonly sessionId: string
    readonly baseRef?: string | undefined
  }): Promise<GithubPrDraft>
  prCreate(params: {
    readonly sessionId: string
    readonly title: string
    readonly body: string
    readonly baseRef?: string | undefined
    readonly draft?: boolean | undefined
    readonly pushBranch: boolean
  }): Promise<{ readonly number: number; readonly url: string }>
  getItem(params: { readonly sessionId: string; readonly ref: string }): Promise<GithubItemContext>
}

export const GithubErrorCode = {
  SessionNotFound: 'github.session_not_found',
  InvalidRef: 'github.invalid_ref',
  GhUnavailable: 'github.gh_unavailable',
  CommandFailed: 'github.command_failed',
} as const

export function isGithubHost(hostname: string, allowedHost?: string): boolean {
  const lower = hostname.toLowerCase()
  if (lower === 'github.com' || lower.endsWith('.github.com')) return true
  if (allowedHost && lower === allowedHost.toLowerCase()) return true
  return lower.startsWith('github.')
}

export function parseGithubItemRef(
  raw: string,
  allowedHost?: string,
): { readonly kind?: 'issue' | 'pr'; readonly number: number; readonly repo?: string } | undefined {
  const trimmed = raw.trim()
  const numMatch = /^#?(\d+)$/.exec(trimmed)
  if (numMatch) {
    const number = Number(numMatch[1])
    return number > 0 ? { number } : undefined
  }
  const urlMatch = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)(?:[/?#].*)?$/i.exec(
    trimmed,
  )
  if (urlMatch) {
    const host = urlMatch[1]!
    if (!isGithubHost(host, allowedHost)) return undefined
    const number = Number(urlMatch[4])
    if (number <= 0) return undefined
    return {
      repo: urlMatch[2]!,
      kind: urlMatch[3]!.toLowerCase() === 'pull' ? 'pr' : 'issue',
      number,
    }
  }
  return undefined
}

function isNoPrFoundError(error: unknown): boolean {
  const msg = error instanceof RpcError ? String(error.params?.['message'] ?? error.message) : ''
  return /no pull requests found|could not find pull request|not on any branch|could not determine current branch/i.test(
    msg,
  )
}

function deriveRepoSlug(remoteUrl: string): string | undefined {
  const https = /^https?:\/\/[^/]+\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim())
  if (https) return https[1]
  const ssh = /^(?:ssh:\/\/)?git@[^/:]+[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim())
  if (ssh) return ssh[1]
  return undefined
}

function mapCheckStatus(item: {
  readonly status?: string
  readonly conclusion?: string | null
  readonly state?: string
}): GithubCheckStatus {
  const conclusion = (item.conclusion ?? item.state ?? '').toUpperCase()
  const status = (item.status ?? '').toUpperCase()
  if (conclusion === 'SUCCESS') return 'pass'
  if (conclusion === 'FAILURE' || conclusion === 'ERROR' || conclusion === 'TIMED_OUT') {
    return 'fail'
  }
  if (conclusion === 'SKIPPED' || conclusion === 'NEUTRAL' || conclusion === 'CANCELLED') {
    return 'skipped'
  }
  if (status === 'COMPLETED' && !conclusion) return 'pass'
  return 'pending'
}

function mapComments(raw: unknown): GithubComment[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(-10).map((item) => {
    const row = item as {
      readonly author?: { readonly login?: string }
      readonly body?: string
      readonly createdAt?: string
    }
    return {
      author: row.author?.login ?? 'unknown',
      body: (row.body ?? '').slice(0, 2_000),
      createdAt: row.createdAt ?? '',
    }
  })
}

function extractJsonDraft(
  text: string,
): { readonly title: string; readonly body: string } | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const candidate = (fenced?.[1] ?? text).trim()
  if (!candidate) return undefined
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) return undefined
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as {
      readonly title?: unknown
      readonly body?: unknown
    }
    if (typeof parsed.title === 'string' && parsed.title.trim()) {
      return {
        title: parsed.title.trim().slice(0, 200),
        body: typeof parsed.body === 'string' ? parsed.body.trim().slice(0, 16_000) : '',
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

export function createGithubService(options: GithubServiceOptions): GithubService {
  const exec: ExecCommandFn =
    options.exec ??
    ((file, args, opts) => execFileAsync(file, [...args], { ...opts, maxBuffer: 2 * 1024 * 1024 }))
  const complete = options.complete ?? defaultComplete

  const requireWorkspace = (sessionId: string): string => {
    const session = options.storage.sessions.get(sessionId)
    if (!session) throw new RpcError(GithubErrorCode.SessionNotFound, { sessionId })
    return session.workspacePath
  }

  const runGit = async (cwd: string, args: readonly string[]): Promise<string | undefined> => {
    try {
      const { stdout } = await exec('git', args, { cwd, timeout: GH_TIMEOUT_MS })
      return stdout.trim()
    } catch {
      return undefined
    }
  }

  const readBranch = async (cwd: string): Promise<string | undefined> => {
    const branch = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
    return branch && branch !== 'HEAD' ? branch : undefined
  }

  const detectDefaultBranch = async (cwd: string): Promise<string> => {
    const sym = await runGit(cwd, ['symbolic-ref', 'refs/remotes/origin/HEAD'])
    if (sym) {
      const name = sym.replace(/^refs\/remotes\/origin\//, '').trim()
      if (name) return name
    }
    return 'main'
  }

  const runGh = async (cwd: string, args: readonly string[]): Promise<string> => {
    try {
      const { stdout } = await exec('gh', args, { cwd, timeout: GH_TIMEOUT_MS })
      return stdout.trim()
    } catch (error) {
      const err = error as {
        readonly code?: string
        readonly stderr?: string
        readonly message?: string
      }
      if (err.code === 'ENOENT') {
        throw new RpcError(GithubErrorCode.GhUnavailable, { reason: 'gh_not_installed' })
      }
      throw new RpcError(GithubErrorCode.CommandFailed, {
        message: err.stderr?.trim() || err.message || 'gh command failed',
      })
    }
  }

  const inspectStatus = async (cwd: string): Promise<GithubStatus> => {
    const remoteUrl = await runGit(cwd, ['remote', 'get-url', 'origin'])
    const branch = await readBranch(cwd)
    const defaultBranch = await detectDefaultBranch(cwd)
    const remote = remoteUrl ? parseGitRemote(remoteUrl) : undefined
    const repo = remoteUrl ? deriveRepoSlug(remoteUrl) : undefined
    if (!remote || remote.remote !== 'github' || !remote.remoteHost || !repo) {
      return {
        available: false,
        authenticated: false,
        remoteKind: remote?.remote ?? 'none',
        ...(remote?.remoteHost ? { host: remote.remoteHost } : {}),
        ...(branch ? { branch } : {}),
        defaultBranch,
        reason: 'not_github_repo',
      }
    }

    try {
      await exec('gh', ['--version'], { cwd, timeout: 4_000 })
    } catch {
      return {
        available: false,
        authenticated: false,
        remoteKind: 'github',
        host: remote.remoteHost,
        repo,
        ...(branch ? { branch } : {}),
        defaultBranch,
        reason: 'gh_not_installed',
      }
    }

    try {
      await exec('gh', ['auth', 'status', '--hostname', remote.remoteHost], {
        cwd,
        timeout: GH_TIMEOUT_MS,
      })
      if (!branch) {
        return {
          available: true,
          authenticated: true,
          remoteKind: 'github',
          host: remote.remoteHost,
          repo,
          defaultBranch,
          reason: 'detached_head',
        }
      }
      return {
        available: true,
        authenticated: true,
        remoteKind: 'github',
        host: remote.remoteHost,
        repo,
        branch,
        defaultBranch,
      }
    } catch {
      return {
        available: true,
        authenticated: false,
        remoteKind: 'github',
        host: remote.remoteHost,
        repo,
        ...(branch ? { branch } : {}),
        defaultBranch,
        reason: 'not_authenticated',
      }
    }
  }

  const countAhead = async (cwd: string, baseBranch: string): Promise<number> => {
    const raw =
      (await runGit(cwd, ['rev-list', '--count', `origin/${baseBranch}..HEAD`])) ??
      (await runGit(cwd, ['rev-list', '--count', `${baseBranch}..HEAD`]))
    const n = raw ? Number(raw) : 0
    return Number.isFinite(n) && n >= 0 ? n : 0
  }

  return {
    async status({ sessionId }) {
      const cwd = requireWorkspace(sessionId)
      return inspectStatus(cwd)
    },

    async prCurrent({ sessionId }) {
      const cwd = requireWorkspace(sessionId)
      if (!(await readBranch(cwd))) return { commitsAhead: 0 }
      const defaultBranch = await detectDefaultBranch(cwd)
      const commitsAhead = await countAhead(cwd, defaultBranch)

      try {
        const out = await runGh(cwd, [
          'pr',
          'view',
          '--json',
          'number,title,state,isDraft,url,baseRefName,headRefName,body,mergeable,reviewDecision,statusCheckRollup,comments',
        ])
        const data = JSON.parse(out) as {
          readonly number: number
          readonly title: string
          readonly state: 'OPEN' | 'CLOSED' | 'MERGED'
          readonly isDraft: boolean
          readonly url: string
          readonly baseRefName: string
          readonly headRefName: string
          readonly body?: string
          readonly mergeable?: string
          readonly reviewDecision?: string
          readonly statusCheckRollup?: readonly {
            readonly name?: string
            readonly context?: string
            readonly status?: string
            readonly conclusion?: string | null
            readonly state?: string
            readonly detailsUrl?: string
            readonly targetUrl?: string
          }[]
          readonly comments?: unknown
        }
        const checks: GithubCheckItem[] = (data.statusCheckRollup ?? []).map((item) => ({
          name: item.name ?? item.context ?? 'check',
          status: mapCheckStatus(item),
          ...(item.conclusion ? { conclusion: item.conclusion } : {}),
          ...((item.detailsUrl ?? item.targetUrl)
            ? { url: item.detailsUrl ?? item.targetUrl }
            : {}),
        }))
        const comments = mapComments(data.comments)
        const pr: GithubPrSummary = {
          number: data.number,
          title: data.title,
          state: data.state,
          isDraft: Boolean(data.isDraft),
          url: data.url,
          baseRef: data.baseRefName,
          headRef: data.headRefName,
          body: data.body ?? '',
          ...(data.mergeable ? { mergeable: data.mergeable } : {}),
          ...(data.reviewDecision ? { reviewDecision: data.reviewDecision } : {}),
          checks,
          comments,
          commentsCount: Array.isArray(data.comments) ? data.comments.length : comments.length,
        }
        return { pr, commitsAhead }
      } catch (error) {
        if (isNoPrFoundError(error)) {
          return { commitsAhead }
        }
        throw error
      }
    },

    async prDraft({ sessionId, baseRef }) {
      const cwd = requireWorkspace(sessionId)
      const base = baseRef ?? (await detectDefaultBranch(cwd))
      const range =
        (await runGit(cwd, ['rev-parse', '--verify', `origin/${base}`])) !== undefined
          ? `origin/${base}..HEAD`
          : `${base}..HEAD`
      const subjectsRaw = (await runGit(cwd, ['log', range, '--pretty=format:%s'])) ?? ''
      const subjects = subjectsRaw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      const diffStat = ((await runGit(cwd, ['diff', '--stat', range])) ?? '').slice(0, 3_000)

      const fallbackTitle =
        subjects[0] ?? (await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])) ?? 'Update'
      const fallbackBody =
        subjects.length > 0
          ? `## 概要\n${subjects
              .slice(0, 10)
              .map((s) => `- ${s}`)
              .join('\n')}`
          : ''

      const defaultModel = options.settings.get().defaultModel
      const resolved = defaultModel
        ? await resolveAuxiliaryModel(options.settings, options.credentials, defaultModel)
        : undefined
      if (resolved && (subjects.length > 0 || diffStat)) {
        try {
          const prompt = [
            'Generate a concise GitHub Pull Request title and markdown body in Chinese (or matching commit language).',
            'Return ONLY valid JSON: {"title": "...", "body": "..."}.',
            `Base branch: ${base}`,
            `Commits:\n${subjects.slice(0, 20).join('\n')}`,
            diffStat ? `Diff stat:\n${diffStat}` : '',
          ]
            .filter(Boolean)
            .join('\n\n')
          const res = await complete({
            model: resolved,
            systemPrompt:
              'You write concise, accurate GitHub PR titles and descriptions from git commits and diff stats.',
            messages: [{ role: 'user', content: prompt }],
            maxOutputTokens: PR_DRAFT_MAX_OUTPUT_TOKENS,
          })
          const parsed = res.ok ? extractJsonDraft(res.text) : undefined
          if (parsed) {
            return {
              title: parsed.title,
              body: parsed.body || fallbackBody,
              baseRef: base,
              generatedBy: 'ai',
            }
          }
        } catch {
          // 退回本地提交摘要
        }
      }

      return {
        title: fallbackTitle,
        body: fallbackBody,
        baseRef: base,
        generatedBy: 'fallback',
      }
    },

    async prCreate({ sessionId, title, body, baseRef, draft, pushBranch }) {
      const cwd = requireWorkspace(sessionId)
      if (pushBranch) {
        try {
          await exec('git', ['push', '-u', 'origin', 'HEAD'], { cwd, timeout: GH_TIMEOUT_MS })
        } catch (error) {
          const err = error as { readonly stderr?: string; readonly message?: string }
          throw new RpcError(GithubErrorCode.CommandFailed, {
            message: err.stderr?.trim() || err.message || 'git push failed',
          })
        }
      }

      const args = ['pr', 'create', '--title', title, '--body', body]
      if (baseRef) args.push('--base', baseRef)
      if (draft) args.push('--draft')

      const stdout = await runGh(cwd, args)
      const urlMatch = /(https?:\/\/\S+\/pull\/(\d+))/.exec(stdout)
      if (urlMatch) {
        return { url: urlMatch[1]!, number: Number(urlMatch[2]) }
      }
      const viewed = JSON.parse(await runGh(cwd, ['pr', 'view', '--json', 'number,url'])) as {
        readonly number: number
        readonly url: string
      }
      return { number: viewed.number, url: viewed.url }
    },

    async getItem({ sessionId, ref }) {
      const cwd = requireWorkspace(sessionId)
      const originUrl = await runGit(cwd, ['remote', 'get-url', 'origin'])
      const originRemote = originUrl ? parseGitRemote(originUrl) : undefined
      const allowedHost = originRemote?.remote === 'github' ? originRemote.remoteHost : undefined
      const parsed = parseGithubItemRef(ref, allowedHost)
      if (!parsed) throw new RpcError(GithubErrorCode.InvalidRef, { ref })
      if (!parsed.repo && originRemote && originRemote.remote !== 'github') {
        throw new RpcError(GithubErrorCode.InvalidRef, { ref, reason: 'not_github_repo' })
      }

      const repoArgs = parsed.repo ? ['--repo', parsed.repo] : []
      const fields = 'number,title,state,author,url,body,labels,comments'

      const fetchAs = async (kind: 'issue' | 'pr'): Promise<GithubItemContext> => {
        const out = await runGh(cwd, [
          kind,
          'view',
          String(parsed.number),
          ...repoArgs,
          '--json',
          fields,
        ])
        const data = JSON.parse(out) as {
          readonly number: number
          readonly title: string
          readonly state: string
          readonly author?: { readonly login?: string }
          readonly url: string
          readonly body?: string
          readonly labels?: readonly { readonly name?: string }[]
          readonly comments?: unknown
        }
        return {
          kind,
          number: data.number,
          title: data.title,
          state: data.state,
          author: data.author?.login ?? 'unknown',
          url: data.url,
          body: (data.body ?? '').slice(0, 8_000),
          labels: (data.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
          comments: mapComments(data.comments),
        }
      }

      if (parsed.kind) return fetchAs(parsed.kind)
      try {
        return await fetchAs('issue')
      } catch (error) {
        if (error instanceof RpcError && error.code === GithubErrorCode.GhUnavailable) throw error
        return fetchAs('pr')
      }
    },
  }
}
