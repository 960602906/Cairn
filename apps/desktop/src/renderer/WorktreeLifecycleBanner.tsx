/**
 * Worktree 生命周期初始化状态与信任审查条（M15-04）：
 * 在独立 Worktree 会话顶部展示复制/初始化进度、折叠日志、失败重试，以及 `.cairn/worktree.json`
 * 未信任或哈希变更时的审查确认。
 */
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, ShieldAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorktreeLifecycleState, WorktreeScriptStatusResult } from '@cairn/protocol'
import { getMainApi, type MainApi } from './api.js'

export interface WorktreeLifecycleBannerProps {
  readonly projectId: string
  readonly sessionId?: string | undefined
  readonly api?: MainApi
}

export function WorktreeLifecycleBanner({
  projectId,
  sessionId,
  api,
}: WorktreeLifecycleBannerProps) {
  const { t } = useTranslation('session')
  const [status, setStatus] = useState<WorktreeScriptStatusResult | null>(null)
  const [state, setState] = useState<WorktreeLifecycleState | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [logsOpen, setLogsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState(false)

  useEffect(() => {
    setDismissed(false)
    setActionError(false)
    if (!sessionId) {
      setStatus(null)
      setState(null)
      return
    }
    const client = api ?? getMainApi()
    if (!client) return
    let alive = true
    void client
      .request('worktree.script.status', { projectId, sessionId })
      .then((res) => {
        if (!alive) return
        setStatus(res)
        setState(res.sessionState ?? null)
      })
      .catch(() => {
        // 不可用时静默隐藏
      })
    const unsub = client.on('worktree.lifecycle.changed', (next) => {
      if (next.sessionId !== sessionId) return
      setState(next)
      setDismissed(false)
    })
    return () => {
      alive = false
      unsub()
    }
  }, [api, projectId, sessionId])

  if (!sessionId || dismissed || !state) return null
  if (state.stage === 'idle' || state.stage === 'ready' || state.stage === 'skipped_safe_mode') {
    return null
  }

  const handleTrustAndRun = async () => {
    const client = api ?? getMainApi()
    const sha256 = state.sha256 ?? status?.sha256
    if (!client || !sha256) return
    setBusy(true)
    setActionError(false)
    try {
      await client.request('worktree.script.trust', { projectId, sha256 })
      const next = await client.request('worktree.script.retry', { sessionId })
      setState(next)
    } catch {
      setActionError(true)
    } finally {
      setBusy(false)
    }
  }

  const handleRetry = async () => {
    const client = api ?? getMainApi()
    if (!client) return
    setBusy(true)
    setActionError(false)
    try {
      const next = await client.request('worktree.script.retry', { sessionId })
      setState(next)
    } catch {
      setActionError(true)
    } finally {
      setBusy(false)
    }
  }

  const isRunning = state.stage === 'copying' || state.stage === 'running_setup'
  const isUntrusted = state.stage === 'skipped_untrusted'
  const isFailed = state.stage === 'failed'
  const hasOutput = Boolean(state.output?.trim())

  const summary = actionError
    ? t('worktree.lifecycle.actionFailed')
    : isRunning
      ? state.stage === 'copying'
        ? t('worktree.lifecycle.copying')
        : t('worktree.lifecycle.runningSetup')
      : isUntrusted
        ? t('worktree.lifecycle.untrusted', {
            hash: (state.sha256 ?? status?.sha256 ?? '').slice(0, 10),
          })
        : t('worktree.lifecycle.failed', { error: state.error ?? '' })

  return (
    <div
      role="region"
      aria-label={t('worktree.lifecycle.label')}
      data-testid="worktree-lifecycle-banner"
      className="flex shrink-0 flex-col gap-1.5 border-b border-warn/30 bg-warn-soft px-4 py-1.5 text-note text-fg"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-item bg-warn/15 text-warn [&_svg]:size-3.5">
            {isRunning ? (
              <Loader2 className="animate-spin" />
            ) : isUntrusted ? (
              <ShieldAlert />
            ) : (
              <AlertTriangle />
            )}
          </span>
          <span className="min-w-0 truncate" title={summary}>
            {summary}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {hasOutput && (
            <button
              type="button"
              onClick={() => setLogsOpen((prev) => !prev)}
              className="inline-flex h-7 items-center gap-1 rounded-item px-2 text-note text-muted hover:bg-hover hover:text-fg"
            >
              {logsOpen ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              {t('worktree.lifecycle.logs')}
            </button>
          )}
          {isUntrusted && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTrustAndRun()}
              className="inline-flex h-7 items-center rounded-item bg-ink px-2.5 text-note font-medium text-ink-fg hover:opacity-90 disabled:opacity-60"
            >
              {t('worktree.lifecycle.trustAndRun')}
            </button>
          )}
          {isFailed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRetry()}
              className="inline-flex h-7 items-center rounded-item bg-ink px-2.5 text-note font-medium text-ink-fg hover:opacity-90 disabled:opacity-60"
            >
              {t('worktree.lifecycle.retry')}
            </button>
          )}
          {!isRunning && (
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="inline-flex h-7 items-center rounded-item px-2 text-note text-muted hover:bg-hover hover:text-fg"
            >
              {t('worktree.lifecycle.skip')}
            </button>
          )}
        </div>
      </div>
      {hasOutput && logsOpen && (
        <pre className="max-h-36 overflow-auto rounded-item bg-paper/80 p-2 font-mono text-caption text-fg2">
          {state.output}
        </pre>
      )}
    </div>
  )
}
