/**
 * 会话分支（Session Fork）确认弹窗与血缘徽章（M15-05）：
 * - `ForkSessionDialog`：选择「在独立 Worktree 中从该轮代码状态分叉（推荐）」或「仅分叉对话（留在当前工作区）」；
 * - `ForkLineageBadge`：在顶部/侧栏展示「派生自 <父会话名>」，点击可跳转回父会话，父会话删除后优雅降级。
 */
import { GitFork } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionForkLineage } from '@cairn/protocol'
import { getMainApi, type MainApi } from './api.js'
import { Button } from './ui/index.js'

export interface ForkSessionDialogProps {
  readonly sessionId: string
  readonly upToSeq: number
  readonly defaultTitle?: string | undefined
  readonly onClose: () => void
  readonly onForked: (newSessionId: string) => void
  readonly api?: MainApi
}

export function ForkSessionDialog({
  sessionId,
  upToSeq,
  defaultTitle,
  onClose,
  onForked,
  api,
}: ForkSessionDialogProps) {
  const { t } = useTranslation('session')
  const [mode, setMode] = useState<'worktree' | 'conversation'>('worktree')
  const [title, setTitle] = useState(defaultTitle ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  const handleSubmit = async () => {
    const client = api ?? getMainApi()
    if (!client) {
      setError(true)
      return
    }
    setBusy(true)
    setError(false)
    try {
      const trimmed = title.trim()
      const res = await client.request('session.fork', {
        sessionId,
        upToSeq,
        createWorktree: mode === 'worktree',
        ...(trimmed ? { title: trimmed } : {}),
      })
      onForked(res.sessionId)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('fork.dialog.title')}
      data-testid="fork-session-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
    >
      <div className="flex w-full max-w-md flex-col gap-4 rounded-card bg-raise p-5 shadow-raise">
        <div className="flex items-center gap-2">
          <GitFork className="size-4 text-fg2" />
          <h3 className="text-heading text-fg">{t('fork.dialog.title')}</h3>
        </div>
        <div className="flex flex-col gap-2">
          <label className="flex cursor-pointer items-start gap-2 rounded-item border border-line bg-paper p-3 text-ui">
            <input
              type="radio"
              name="fork-mode"
              checked={mode === 'worktree'}
              onChange={() => setMode('worktree')}
              className="mt-1"
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium text-fg">{t('fork.dialog.worktreeTitle')}</span>
              <span className="text-note text-muted">{t('fork.dialog.worktreeHint')}</span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 rounded-item border border-line bg-paper p-3 text-ui">
            <input
              type="radio"
              name="fork-mode"
              checked={mode === 'conversation'}
              onChange={() => setMode('conversation')}
              className="mt-1"
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium text-fg">{t('fork.dialog.conversationTitle')}</span>
              <span className="text-note text-muted">{t('fork.dialog.conversationHint')}</span>
            </span>
          </label>
        </div>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('fork.dialog.titlePlaceholder')}
          aria-label={t('fork.dialog.titleLabel')}
          className="h-9 rounded-item bg-paper px-2.5 text-ui text-fg shadow-field outline-none"
        />
        {error && (
          <p role="alert" className="text-note text-danger">
            {t('fork.dialog.failed')}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            {t('fork.dialog.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => void handleSubmit()}
            disabled={busy}
          >
            {busy ? t('fork.dialog.creating') : t('fork.dialog.confirm')}
          </Button>
        </div>
      </div>
    </div>
  )
}

export interface ForkLineageBadgeProps {
  readonly forkedFrom: SessionForkLineage
  readonly onSelectParent?: (sessionId: string) => void
}

export function ForkLineageBadge({ forkedFrom, onSelectParent }: ForkLineageBadgeProps) {
  const { t } = useTranslation('session')
  const label = forkedFrom.title
    ? t('fork.lineage.fromTitle', { title: forkedFrom.title })
    : t('fork.lineage.detached')

  if (forkedFrom.sessionId && onSelectParent) {
    return (
      <button
        type="button"
        data-testid="fork-lineage-badge"
        onClick={() => onSelectParent(forkedFrom.sessionId!)}
        className="inline-flex max-w-[200px] items-center gap-1 rounded-item bg-hover px-1.5 py-0.5 text-caption text-muted hover:text-fg"
        title={label}
      >
        <GitFork className="size-3 shrink-0" />
        <span className="truncate">{label}</span>
      </button>
    )
  }

  return (
    <span
      data-testid="fork-lineage-badge"
      className="inline-flex max-w-[200px] items-center gap-1 rounded-item bg-hover px-1.5 py-0.5 text-caption text-muted"
      title={label}
    >
      <GitFork className="size-3 shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  )
}
