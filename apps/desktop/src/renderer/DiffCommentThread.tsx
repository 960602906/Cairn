/**
 * Diff 行内批注展示卡与内联编辑器（M14 D-03）。
 *
 * 从 `DiffCard.tsx` 独立拆出以控制单文件体积并隔离敲字状态：
 * 编辑中的草稿保存在局部 state，只有点击保存或按 `⌘/Ctrl + Enter` 时才写入 store。
 */
import { MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DIFF_COMMENT_MAX_BODY_CHARS,
  extractSnippet,
  isCommentAnchored,
  normalizeLineRange,
  type DiffCommentAnchor,
  type DiffCommentSide,
  type DiffInlineComment,
} from './diff-comments-model.js'
import type { DiffRow } from './diff-model.js'
import { Button, cn } from './ui/index.js'

export interface DiffInlineCommentsProp {
  readonly comments: readonly DiffInlineComment[]
  readonly onAdd: (anchor: DiffCommentAnchor, codeSnippet: string, body: string) => void
  readonly onUpdate: (id: string, body: string) => void
  readonly onDelete: (id: string) => void
}

export type LineTriggerHandler = (side: DiffCommentSide, line: number, shiftKey: boolean) => void

export interface DiffInlineRenderContext {
  readonly commentsByKey: ReadonlyMap<string, readonly DiffInlineComment[]>
  readonly draftAnchor: DiffCommentAnchor | undefined
  readonly onTriggerLine: LineTriggerHandler
  readonly onSaveDraft: (body: string) => void
  readonly onCancelDraft: () => void
  readonly onUpdate: (id: string, body: string) => void
  readonly onDelete: (id: string) => void
}

export function diffAnchorKey(side: DiffCommentSide, line: number): string {
  return `${side}:${line}`
}

export function isDiffLineSelected(
  anchor: DiffCommentAnchor | undefined,
  side: DiffCommentSide,
  line: number,
): boolean {
  return (
    anchor !== undefined &&
    anchor.side === side &&
    line >= anchor.startLine &&
    line <= anchor.endLine
  )
}

export const CommentGutterButton = memo(function CommentGutterButton({
  side,
  line,
  onTrigger,
}: {
  readonly side: DiffCommentSide
  readonly line: number
  readonly onTrigger: LineTriggerHandler
}) {
  const { t } = useTranslation('session')
  return (
    <button
      type="button"
      title={t('diff.comment.add')}
      aria-label={t('diff.comment.addAt', { line })}
      onClick={(e) => onTrigger(side, line, e.shiftKey)}
      className="absolute top-1/2 left-1 inline-flex size-4 -translate-y-1/2 items-center justify-center rounded-xs bg-accent text-accent-fg opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 [&_svg]:size-3"
    >
      <MessageSquarePlus aria-hidden />
    </button>
  )
})

export function useDiffInlineCommentsState(
  path: string,
  allRows: readonly DiffRow[],
  hasDiff: boolean,
  inlineComments: DiffInlineCommentsProp | undefined,
): {
  readonly inlineCtx: DiffInlineRenderContext | undefined
  readonly orphanedComments: readonly DiffInlineComment[]
} {
  const [draftAnchor, setDraftAnchor] = useState<DiffCommentAnchor>()

  useEffect(() => {
    setDraftAnchor(undefined)
  }, [path])

  const onTriggerLine = useCallback<LineTriggerHandler>((side, line, shiftKey) => {
    setDraftAnchor((prev) => {
      if (shiftKey && prev && prev.side === side) {
        const range = normalizeLineRange(prev.startLine, line)
        if (range) return { side, startLine: range.startLine, endLine: range.endLine }
      }
      return { side, startLine: line, endLine: line }
    })
  }, [])

  const onSaveDraft = useCallback(
    (body: string) => {
      if (!inlineComments || !draftAnchor) return
      inlineComments.onAdd(draftAnchor, extractSnippet(allRows, draftAnchor), body)
      setDraftAnchor(undefined)
    },
    [inlineComments, draftAnchor, allRows],
  )

  const onCancelDraft = useCallback(() => setDraftAnchor(undefined), [])

  const { commentsByKey, orphanedComments } = useMemo(() => {
    const map = new Map<string, DiffInlineComment[]>()
    const orphaned: DiffInlineComment[] = []
    if (!inlineComments) return { commentsByKey: map, orphanedComments: orphaned }
    for (const comment of inlineComments.comments) {
      if (hasDiff && !isCommentAnchored(allRows, comment)) {
        orphaned.push(comment)
        continue
      }
      const key = diffAnchorKey(comment.side, comment.endLine)
      const list = map.get(key)
      if (list) list.push(comment)
      else map.set(key, [comment])
    }
    return { commentsByKey: map, orphanedComments: orphaned }
  }, [inlineComments, hasDiff, allRows])

  const inlineCtx = useMemo<DiffInlineRenderContext | undefined>(
    () =>
      inlineComments
        ? {
            commentsByKey,
            draftAnchor,
            onTriggerLine,
            onSaveDraft,
            onCancelDraft,
            onUpdate: inlineComments.onUpdate,
            onDelete: inlineComments.onDelete,
          }
        : undefined,
    [inlineComments, commentsByKey, draftAnchor, onTriggerLine, onSaveDraft, onCancelDraft],
  )

  return { inlineCtx, orphanedComments }
}

function useAnchorLabel(anchor: DiffCommentAnchor): string {
  const { t } = useTranslation('session')
  const side = anchor.side === 'old' ? t('diff.comment.sideOld') : t('diff.comment.sideNew')
  if (anchor.startLine === anchor.endLine) {
    return t('diff.comment.lineSingle', { line: anchor.startLine, side })
  }
  return t('diff.comment.lineRange', { start: anchor.startLine, end: anchor.endLine, side })
}

export interface DiffCommentEditorProps {
  readonly anchor: DiffCommentAnchor
  readonly initialBody?: string
  readonly onSave: (body: string) => void
  readonly onCancel: () => void
}

export function DiffCommentEditor({
  anchor,
  initialBody = '',
  onSave,
  onCancel,
}: DiffCommentEditorProps) {
  const { t } = useTranslation('session')
  const [body, setBody] = useState(initialBody)
  const label = useAnchorLabel(anchor)
  const trimmed = body.trim()
  const canSave = trimmed.length > 0

  const submit = () => {
    if (!canSave) return
    onSave(trimmed)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      submit()
    }
  }

  return (
    <div
      data-testid="diff-comment-editor"
      className="mx-3 my-2 rounded-item border border-hair2 bg-raise p-2.5 font-sans text-fg shadow-1"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-caption text-muted">
        <span>{label}</span>
        {body.length >= DIFF_COMMENT_MAX_BODY_CHARS - 200 && (
          <span className="tabular">
            {body.length}/{DIFF_COMMENT_MAX_BODY_CHARS}
          </span>
        )}
      </div>
      <textarea
        autoFocus
        rows={2}
        maxLength={DIFF_COMMENT_MAX_BODY_CHARS}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t('diff.comment.placeholder')}
        aria-label={label}
        className="w-full resize-y rounded-xs border border-hair2 bg-sunk px-2.5 py-1.5 text-note text-fg placeholder:text-faint focus:border-accent focus:outline-none"
      />
      <div className="mt-2 flex items-center justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('diff.comment.cancel')}
        </Button>
        <Button type="button" variant="primary" size="sm" disabled={!canSave} onClick={submit}>
          {t('diff.comment.save')}
        </Button>
      </div>
    </div>
  )
}

function CommentItem({
  comment,
  orphaned,
  onUpdate,
  onDelete,
}: {
  readonly comment: DiffInlineComment
  readonly orphaned: boolean
  readonly onUpdate: (id: string, body: string) => void
  readonly onDelete: (id: string) => void
}) {
  const { t } = useTranslation('session')
  const [editing, setEditing] = useState(false)
  const label = useAnchorLabel(comment)

  if (editing) {
    return (
      <DiffCommentEditor
        anchor={comment}
        initialBody={comment.body}
        onSave={(nextBody) => {
          onUpdate(comment.id, nextBody)
          setEditing(false)
        }}
        onCancel={() => setEditing(false)}
      />
    )
  }

  return (
    <div
      data-testid="diff-comment-item"
      className="mx-3 my-1.5 rounded-item border border-hair2 bg-raise px-3 py-2 font-sans text-fg"
    >
      <div className="mb-1 flex items-center gap-2 text-caption text-muted">
        <span>{label}</span>
        {orphaned && (
          <span className="rounded-xs bg-warn-soft px-1.5 py-px text-micro text-warn">
            {t('diff.comment.orphaned')}
          </span>
        )}
        <span className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            aria-label={t('diff.comment.edit')}
            title={t('diff.comment.edit')}
            onClick={() => setEditing(true)}
            className="inline-flex size-6 items-center justify-center rounded-xs text-muted hover:bg-hover hover:text-fg [&_svg]:size-3.5"
          >
            <Pencil aria-hidden />
          </button>
          <button
            type="button"
            aria-label={t('diff.comment.delete')}
            title={t('diff.comment.delete')}
            onClick={() => onDelete(comment.id)}
            className="inline-flex size-6 items-center justify-center rounded-xs text-muted hover:bg-hover hover:text-danger [&_svg]:size-3.5"
          >
            <Trash2 aria-hidden />
          </button>
        </span>
      </div>
      <p className="m-0 text-note break-words whitespace-pre-wrap text-fg">{comment.body}</p>
    </div>
  )
}

export interface DiffCommentListProps {
  readonly comments: readonly DiffInlineComment[]
  readonly orphaned?: boolean
  readonly onUpdate: (id: string, body: string) => void
  readonly onDelete: (id: string) => void
  readonly className?: string
}

export function DiffCommentList({
  comments,
  orphaned = false,
  onUpdate,
  onDelete,
  className,
}: DiffCommentListProps) {
  const { t } = useTranslation('session')
  if (comments.length === 0) return null
  return (
    <div
      className={cn(
        'border-y border-hair2 bg-sunk/70 py-1 font-sans',
        orphaned && 'border-b-0',
        className,
      )}
    >
      {orphaned && (
        <div className="px-3 pt-1 text-caption text-warn">{t('diff.comment.orphanedSection')}</div>
      )}
      {comments.map((comment) => (
        <CommentItem
          key={comment.id}
          comment={comment}
          orphaned={orphaned}
          onUpdate={onUpdate}
          onDelete={onDelete}
        />
      ))}
    </div>
  )
}
