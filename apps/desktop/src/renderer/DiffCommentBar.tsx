/**
 * Diff 行内批注汇总与批量回传条（M14 D-04）。
 *
 * - 当当前会话存在 ≥ 1 条待发送批注时显示；
 * - 支持展开按文件分组的总览、逐条删除、一键清空（带确认）、放入输入框（复用 `COMPOSER_INSERT_EVENT`）
 *   以及直接发送给当前会话（仅在 `sendPrompt` 明确成功时清空草稿，失败完整保留）。
 */
import { ChevronDown, ChevronRight, CornerDownLeft, Send, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { StoreApi } from 'zustand/vanilla'
import { formatDiffCommentsPrompt, type DiffInlineComment } from './diff-comments-model.js'
import {
  diffCommentsStore,
  useSessionDiffComments,
  type DiffCommentsState,
} from './diff-comments-store.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { PathLabel } from './PathLabel.js'
import { Button, cn, ConfirmDialog } from './ui/index.js'

export interface DiffCommentBarProps {
  readonly sessionId: string
  /** 会话是否处于可立即发送状态（空闲）；运行时禁用直接发送但仍允许放入输入框。 */
  readonly canSend: boolean
  readonly onSendPrompt: (prompt: string) => Promise<boolean>
  /** 点击总览中的文件名时可选回调（如展开对应文件卡片）。 */
  readonly onSelectFile?: ((path: string) => void) | undefined
  readonly store?: StoreApi<DiffCommentsState> | undefined
  readonly className?: string
}

export function DiffCommentBar({
  sessionId,
  canSend,
  onSendPrompt,
  onSelectFile,
  store = diffCommentsStore,
  className,
}: DiffCommentBarProps) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const comments = useSessionDiffComments(sessionId, store)
  const [expanded, setExpanded] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const grouped = useMemo(() => {
    const map = new Map<string, DiffInlineComment[]>()
    for (const c of comments) {
      const list = map.get(c.path)
      if (list) list.push(c)
      else map.set(c.path, [c])
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [comments])

  if (comments.length === 0) return null

  const fileCount = grouped.length

  const handleSend = async () => {
    const prompt = formatDiffCommentsPrompt(comments)
    setSending(true)
    setSendError(false)
    try {
      const ok = await onSendPrompt(prompt)
      if (ok) {
        store.getState().clearSessionComments(sessionId)
        setExpanded(false)
      } else {
        setSendError(true)
      }
    } catch {
      setSendError(true)
    } finally {
      setSending(false)
    }
  }

  const handleInsert = () => {
    const prompt = formatDiffCommentsPrompt(comments)
    window.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: prompt }))
    store.getState().clearSessionComments(sessionId)
    setExpanded(false)
    setSendError(false)
  }

  const handleConfirmClear = () => {
    store.getState().clearSessionComments(sessionId)
    setConfirmClear(false)
    setExpanded(false)
    setSendError(false)
  }

  return (
    <div
      data-testid="diff-comment-bar"
      className={cn('border-t border-hair2 bg-raise px-3 py-2 text-note text-fg', className)}
    >
      {expanded && (
        <div
          data-testid="diff-comment-bar-list"
          className="mb-2 max-h-48 space-y-2 overflow-auto rounded-item border border-hair2 bg-sunk p-2"
        >
          {grouped.map(([path, items]) => (
            <div key={path} className="space-y-1">
              {onSelectFile ? (
                <button
                  type="button"
                  onClick={() => onSelectFile(path)}
                  className="flex w-full items-center text-left text-caption font-medium text-accent hover:underline"
                >
                  <PathLabel path={path} />
                </button>
              ) : (
                <div className="text-caption font-medium text-muted">
                  <PathLabel path={path} />
                </div>
              )}
              {items.map((item) => {
                const side =
                  item.side === 'old' ? t('diff.comment.sideOld') : t('diff.comment.sideNew')
                const lineLabel =
                  item.startLine === item.endLine
                    ? t('diff.comment.lineSingle', { line: item.startLine, side })
                    : t('diff.comment.lineRange', {
                        start: item.startLine,
                        end: item.endLine,
                        side,
                      })
                return (
                  <div
                    key={item.id}
                    className="flex items-start gap-2 rounded-xs bg-raise px-2 py-1 text-caption"
                  >
                    <span className="shrink-0 text-muted">{lineLabel}</span>
                    <span className="min-w-0 flex-1 truncate text-fg">{item.body}</span>
                    <button
                      type="button"
                      aria-label={t('diff.comment.delete')}
                      onClick={() => store.getState().deleteComment(sessionId, item.path, item.id)}
                      className="inline-flex size-5 shrink-0 items-center justify-center rounded-xs text-muted hover:bg-hover hover:text-danger [&_svg]:size-3"
                    >
                      <Trash2 aria-hidden />
                    </button>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}

      {sendError && (
        <div role="alert" className="mb-1.5 text-caption text-danger">
          {t('diff.comment.bar.sendFailed')}
        </div>
      )}

      {!canSend && (
        <div className="mb-1.5 text-caption text-muted">{t('diff.comment.bar.busyHint')}</div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={t('diff.comment.bar.toggle')}
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 rounded-xs px-1 py-0.5 text-caption font-medium text-fg hover:bg-hover [&_svg]:size-3.5"
        >
          {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          <span>{t('diff.comment.bar.summary', { count: comments.length, files: fileCount })}</span>
        </button>

        <span className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={sending}
            onClick={() => setConfirmClear(true)}
          >
            {t('diff.comment.bar.clear')}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={handleInsert}>
            <CornerDownLeft aria-hidden className="size-3.5" />
            {t('diff.comment.bar.insert')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!canSend || sending}
            onClick={() => void handleSend()}
          >
            <Send aria-hidden className="size-3.5" />
            {sending
              ? t('diff.comment.bar.sending')
              : t('diff.comment.bar.send', { count: comments.length })}
          </Button>
        </span>
      </div>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={t('diff.comment.bar.clearTitle')}
        description={t('diff.comment.bar.clearMessage', { count: comments.length })}
        confirmLabel={t('diff.comment.bar.clear')}
        cancelLabel={tc('action.cancel')}
        tone="danger"
        onConfirm={handleConfirmClear}
      />
    </div>
  )
}
