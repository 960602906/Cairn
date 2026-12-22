/**
 * 右侧工作台「Git → PR」视图（docs/design/github-integration.md）：
 * - 复用本机 `gh` CLI，未安装或未登录时显示清晰引导；
 * - 已有 PR 时展示状态、CI Checks 与审阅评论，支持一键带入对话；
 * - 尚无 PR 时自动调用 AI 生成标题与说明草稿，经用户显式确认后推送分支并创建 PR。
 */
import { ExternalLink, GitPullRequest, RefreshCw, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { translateError } from '@cairn/i18n'
import {
  RpcError,
  type GithubPrDraft,
  type GithubPrSummary,
  type GithubStatus,
} from '@cairn/protocol'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { useSessionStore } from './store-context.js'
import { preWrapBreakClass } from './text-wrap.js'
import { Badge, Button, Checkbox, PanelEmpty, Spinner, cn } from './ui/index.js'

const CHECK_DOT_CLASS = {
  pass: 'bg-ok',
  fail: 'bg-danger',
  pending: 'bg-warn',
  skipped: 'bg-faint',
} as const

function formatPrForChat(pr: GithubPrSummary): string {
  const failedChecks = pr.checks
    .filter((item) => item.status === 'fail')
    .map((item) => `- ${item.name} (${item.conclusion ?? 'fail'})`)
  const comments = pr.comments.slice(-5).map((c) => `- @${c.author}: ${c.body}`)
  return [
    `<github-pr number="${pr.number}" url="${pr.url}">`,
    `Title: ${pr.title}`,
    `Branch: ${pr.headRef} -> ${pr.baseRef}`,
    ...(failedChecks.length > 0 ? ['Failed checks:', ...failedChecks] : []),
    ...(comments.length > 0 ? ['Recent comments:', ...comments] : []),
    '</github-pr>',
  ].join('\n')
}

export function GitPrPanel({
  sessionId,
  active,
}: {
  readonly sessionId: string
  readonly active: boolean
}) {
  const { t, i18n } = useTranslation('session')
  const getGithubStatus = useSessionStore((s) => s.getGithubStatus)
  const getCurrentGithubPr = useSessionStore((s) => s.getCurrentGithubPr)
  const draftGithubPr = useSessionStore((s) => s.draftGithubPr)
  const createGithubPr = useSessionStore((s) => s.createGithubPr)
  const formatError = useCallback(
    (err: unknown) =>
      err instanceof RpcError
        ? translateError(i18n, { code: err.code, ...(err.params ? { params: err.params } : {}) })
        : err instanceof Error
          ? err.message
          : String(err),
    [i18n],
  )

  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<GithubStatus>()
  const [pr, setPr] = useState<GithubPrSummary>()
  const [commitsAhead, setCommitsAhead] = useState(0)
  const [draft, setDraft] = useState<GithubPrDraft>()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [pushBranch, setPushBranch] = useState(true)
  const [isDraftPr, setIsDraftPr] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [creating, setCreating] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    if (typeof getGithubStatus !== 'function') return
    setLoading(true)
    setLoadError(undefined)
    setError(undefined)
    try {
      const nextStatus = await getGithubStatus(sessionId)
      setStatus(nextStatus)
      if (
        !nextStatus?.available ||
        !nextStatus.authenticated ||
        nextStatus.reason === 'detached_head'
      ) {
        setPr(undefined)
        setCommitsAhead(0)
        return
      }
      const current = await getCurrentGithubPr(sessionId)
      setPr(current?.pr)
      setCommitsAhead(current?.commitsAhead ?? 0)
      if (!current?.pr && (current?.commitsAhead ?? 0) > 0) {
        setGenerating(true)
        const nextDraft = await draftGithubPr(sessionId, nextStatus.defaultBranch)
        if (nextDraft) {
          setDraft(nextDraft)
          setTitle(nextDraft.title)
          setBody(nextDraft.body)
        }
        setGenerating(false)
      }
    } catch (err) {
      setLoadError(t('github.pr.loadError', { error: formatError(err) }))
    } finally {
      setLoading(false)
    }
  }, [sessionId, getGithubStatus, getCurrentGithubPr, draftGithubPr, formatError, t])

  useEffect(() => {
    if (!active) return
    void load()
  }, [active, load])

  const handleRegenerate = async () => {
    if (typeof draftGithubPr !== 'function') return
    setGenerating(true)
    setError(undefined)
    try {
      const nextDraft = await draftGithubPr(sessionId, status?.defaultBranch)
      if (nextDraft) {
        setDraft(nextDraft)
        setTitle(nextDraft.title)
        setBody(nextDraft.body)
      }
    } catch (err) {
      setError(t('github.pr.draftError', { error: formatError(err) }))
    } finally {
      setGenerating(false)
    }
  }

  const handleCreate = async () => {
    if (typeof createGithubPr !== 'function') return
    setCreating(true)
    setError(undefined)
    try {
      const created = await createGithubPr({
        sessionId,
        title: title.trim(),
        body,
        ...(status?.defaultBranch ? { baseRef: status.defaultBranch } : {}),
        ...(isDraftPr ? { draft: true } : {}),
        pushBranch,
      })
      if (!created) {
        setError(t('github.pr.createError', { error: 'Request failed' }))
        return
      }
      await load()
    } catch (err) {
      setError(t('github.pr.createError', { error: formatError(err) }))
    } finally {
      setCreating(false)
    }
  }

  const handleBringToChat = (target: GithubPrSummary) => {
    window.dispatchEvent(
      new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: formatPrForChat(target) } }),
    )
  }

  if (loading && !status) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-note text-muted">
        <Spinner />
        <span>{t('github.loading')}</span>
      </div>
    )
  }

  if (status && (!status.available || !status.authenticated || status.reason === 'detached_head')) {
    const emptyMessage =
      status.reason === 'detached_head'
        ? t('github.detachedHead')
        : status.reason === 'gh_not_installed'
          ? t('github.notInstalled')
          : status.reason === 'not_authenticated'
            ? t('github.notAuthenticated')
            : status.remoteKind === 'gitee'
              ? t('github.notGithubRepoGitee', { host: status.host ?? 'gitee.com' })
              : status.remoteKind === 'git' && status.host
                ? t('github.notGithubRepoPrivate', { host: status.host })
                : t('github.notGithubRepo')
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-4">
        <PanelEmpty icon={<GitPullRequest />}>{emptyMessage}</PanelEmpty>
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          <RefreshCw className="size-3.5" />
          {t('github.refresh')}
        </Button>
      </div>
    )
  }

  if (loadError && !pr) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-4">
        <PanelEmpty icon={<GitPullRequest />}>{loadError}</PanelEmpty>
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          <RefreshCw className="size-3.5" />
          {t('github.refresh')}
        </Button>
      </div>
    )
  }

  if (pr) {
    const stateTone = pr.state === 'OPEN' ? 'ok' : pr.state === 'MERGED' ? 'accent' : 'neutral'
    return (
      <div className="flex h-full flex-col gap-3.5 overflow-y-auto px-4 pt-2 pb-5">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-heading leading-snug text-fg">
              #{pr.number} {pr.title}
            </h3>
            <Badge tone={stateTone}>{pr.isDraft ? 'Draft' : pr.state}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
            <code className="rounded-xs bg-sunk px-1.5 py-px font-mono text-fg2">{pr.headRef}</code>
            <span>→</span>
            <code className="rounded-xs bg-sunk px-1.5 py-px font-mono text-fg2">{pr.baseRef}</code>
          </div>
        </div>

        <section className="overflow-hidden rounded-card border-hairline border-hair bg-sunk">
          <header className="flex items-center justify-between border-b-hairline border-hair px-3 py-2 text-note font-medium text-fg2">
            <span>{t('github.checks.title')}</span>
            <button
              type="button"
              onClick={() => void load()}
              className="text-caption text-muted hover:text-fg"
            >
              {t('github.refresh')}
            </button>
          </header>
          {pr.checks.length === 0 ? (
            <p className="px-3 py-2.5 text-caption text-muted">{t('github.checks.empty')}</p>
          ) : (
            <ul className="divide-y divide-hair">
              {pr.checks.map((item) => (
                <li
                  key={item.name}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-note"
                >
                  <span className="flex min-w-0 items-center gap-2 truncate text-fg">
                    <span
                      className={cn('size-2 shrink-0 rounded-full', CHECK_DOT_CLASS[item.status])}
                    />
                    <span className="truncate">{item.name}</span>
                  </span>
                  <span className="shrink-0 text-caption text-muted">
                    {t(`github.checks.${item.status}`)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="overflow-hidden rounded-card border-hairline border-hair bg-sunk">
          <header className="border-b-hairline border-hair px-3 py-2 text-note font-medium text-fg2">
            {t('github.comments.title', { count: pr.commentsCount })}
          </header>
          {pr.comments.length === 0 ? (
            <p className="px-3 py-2.5 text-caption text-muted">{t('github.comments.empty')}</p>
          ) : (
            <ul className="divide-y divide-hair">
              {pr.comments.map((comment, idx) => (
                <li key={`${comment.author}-${idx}`} className="px-3 py-2 text-note">
                  <p className="font-medium text-fg">@{comment.author}</p>
                  <p className={cn('mt-0.5 text-fg2', preWrapBreakClass)}>{comment.body}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={() => handleBringToChat(pr)}>
            {t('github.pr.bringToChat')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => window.open(pr.url, '_blank')}>
            <ExternalLink className="size-3.5" />
            {t('github.pr.openInGithub')}
          </Button>
        </div>
      </div>
    )
  }

  const branch = status?.branch ?? 'HEAD'
  const base = status?.defaultBranch ?? 'main'

  return (
    <div className="flex h-full flex-col gap-3.5 overflow-y-auto px-4 pt-2 pb-5">
      <div className="flex items-center justify-between gap-2 text-caption text-muted">
        <span>
          {commitsAhead > 0
            ? t('github.pr.ahead', { branch, base, count: commitsAhead })
            : t('github.pr.noAhead', { branch, base })}
        </span>
        <button
          type="button"
          onClick={() => void load()}
          className="shrink-0 text-caption text-muted hover:text-fg"
        >
          {t('github.refresh')}
        </button>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="github-pr-title" className="text-caption font-medium text-muted">
            {t('github.pr.titleLabel')}
          </label>
          {draft?.generatedBy === 'ai' && (
            <Badge tone="accent">
              <Sparkles className="size-3" />
              {t('github.pr.aiBadge')}
            </Badge>
          )}
        </div>
        <input
          id="github-pr-title"
          aria-label={t('github.pr.titleLabel')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="h-9 w-full rounded-item border-hairline border-hair2 bg-paper px-2.5 text-ui text-fg outline-none focus:border-accent"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="github-pr-body" className="text-caption font-medium text-muted">
          {t('github.pr.bodyLabel')}
        </label>
        <textarea
          id="github-pr-body"
          aria-label={t('github.pr.bodyLabel')}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={5}
          className="w-full resize-y rounded-item border-hairline border-hair2 bg-paper p-2.5 text-ui text-fg outline-none focus:border-accent"
        />
      </div>

      <label className="flex items-center justify-between gap-2 rounded-item border-hairline border-hair bg-sunk px-3 py-2 text-note text-fg2">
        <span>{t('github.pr.pushBranch')}</span>
        <Checkbox checked={pushBranch} onChange={(e) => setPushBranch(e.target.checked)} />
      </label>

      <label className="flex items-center justify-between gap-2 rounded-item border-hairline border-hair bg-sunk px-3 py-2 text-note text-fg2">
        <span>{t('github.pr.draft')}</span>
        <Checkbox checked={isDraftPr} onChange={(e) => setIsDraftPr(e.target.checked)} />
      </label>

      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={creating || title.trim() === ''}
          onClick={() => void handleCreate()}
        >
          {creating ? t('github.pr.creating') : t('github.pr.createConfirm')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={generating}
          onClick={() => void handleRegenerate()}
        >
          <Sparkles className="size-3.5" />
          {generating ? t('github.pr.regenerating') : t('github.pr.regenerateAi')}
        </Button>
      </div>
    </div>
  )
}
