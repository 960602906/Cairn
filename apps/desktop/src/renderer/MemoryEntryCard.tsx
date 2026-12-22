/**
 * 一条记忆（M7-04）：设置页与会话信息面板共用。
 *
 * - 正文较长时默认折叠，可展开；编辑只在设置页开放。
 * - 删除要二次确认；会话面板里传入 `sessionId`，删除后该会话里的提议卡片会一起消失。
 * - 来源显示写入它的 Agent 与时间；没有来源（早期条目或手工写入）时显示时间。
 */
import { FileText, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MemoryEntry } from '@cairn/protocol'
import { resolveAgentName } from './agents/model.js'
import { MemoryImportance, MemorySpine } from './memory-visuals.js'
import { useSessionStore } from './store-context.js'
import { preWrapBreakClass } from './text-wrap.js'
import { Button, ConfirmDialog, cn } from './ui/index.js'
import { MemorySources } from '@cairn/protocol/runtime'

const COLLAPSED_LENGTH = 180
const COLLAPSED_LINES = 4

export function MemoryEntryCard({
  entry,
  editable = false,
  projectName,
  sessionId,
  onChanged,
}: {
  readonly entry: MemoryEntry
  /** 允许编辑正文；会话信息面板里只允许删除。 */
  readonly editable?: boolean
  /** 设置页展示多项目记忆时附带项目名。 */
  readonly projectName?: string | undefined
  /** 删除时附带会话 id，让该会话里的提议卡片一起消失。 */
  readonly sessionId?: string
  readonly onChanged?: (() => void) | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const updateMemory = useSessionStore((s) => s.updateMemory)
  const deleteMemory = useSessionStore((s) => s.deleteMemory)
  const pinMemory = useSessionStore((s) => s.pinMemory)
  const respondMemory = useSessionStore((s) => s.respondMemory)
  const agents = useSessionStore((s) => s.agents) ?? []
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(entry.content)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [message, setMessage] = useState<string>()
  const collapsible =
    entry.content.length > COLLAPSED_LENGTH || entry.content.split('\n').length > COLLAPSED_LINES
  const hidden = collapsible && !expanded
  const time = new Date(entry.updatedAt).toLocaleDateString(i18n.language, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
  const origin = entry.sourceAgentId
    ? resolveAgentName(
        agents,
        entry.sourceAgentId,
        i18n.language,
        entry.sourceAgentId === 'builtin.coder' ? t('composer.agent.default') : entry.sourceAgentId,
      )
    : entry.source === 'user'
      ? t('memory.manage.sourceUser')
      : entry.source === 'extract' || entry.source === MemorySources.COMPACTION_EXTRACT
        ? t('memory.manage.sourceExtract')
        : t('memory.manage.sourceUnknownName')
  const proposed = entry.status === 'proposed'

  const save = async () => {
    const content = draft.trim()
    if (content === '' || content === entry.content) {
      setEditing(false)
      return
    }
    setBusy(true)
    const saved = await updateMemory(entry.memoryId, content)
    setBusy(false)
    if (saved) {
      setEditing(false)
      setMessage(t('memory.manage.saved'))
      onChanged?.()
    }
  }

  const remove = async () => {
    setBusy(true)
    const removed = await deleteMemory(entry.memoryId, sessionId)
    setBusy(false)
    if (removed) {
      setConfirming(false)
      setMessage(t('memory.manage.deleted'))
      onChanged?.()
    }
  }

  const respond = async (action: 'accept' | 'reject') => {
    setBusy(true)
    setMessage(undefined)
    const ok = await respondMemory(entry.memoryId, action, entry.sessionId)
    setBusy(false)
    if (ok) onChanged?.()
    else setMessage(t('memory.manage.respondFailed'))
  }

  const togglePin = async () => {
    setBusy(true)
    const pinned = !entry.pinned
    const saved = await pinMemory(entry.memoryId, pinned)
    setBusy(false)
    if (saved) {
      setMessage(t(pinned ? 'memory.manage.pinnedDone' : 'memory.manage.unpinnedDone'))
      onChanged?.()
    }
  }

  /** AGENTS.md 建议（M10 可选收尾）：只复制一条 Markdown 列表项，不直接改项目文件。 */
  const suggestAgentsMd = async () => {
    try {
      await navigator.clipboard.writeText(`- ${entry.content}`)
      setMessage(t('memory.manage.suggestAgentsMdDone'))
    } catch {
      setMessage(t('memory.manage.suggestAgentsMdFailed'))
    }
  }

  return (
    <article
      aria-label={entry.content}
      className={cn(
        'group relative rounded-card bg-raise py-3.5 pr-3.5 pl-6 shadow-raise transition-shadow',
        proposed && 'border-hairline border-dashed border-hair2 shadow-none',
      )}
      style={
        entry.pinned
          ? {
              background:
                'linear-gradient(90deg, var(--accent-soft), transparent 30%), var(--raise)',
            }
          : undefined
      }
    >
      <MemorySpine scope={entry.scope} className="absolute top-3.5 bottom-3.5 left-0" />
      <header className="flex min-h-5 flex-wrap items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-micro text-muted">
          <MemorySpine scope={entry.scope} className="h-3 w-[2px]" />
          {t(`memory.scope.${entry.scope}`)}
        </span>
        {projectName && (
          <span className="inline-flex shrink-0 items-center rounded-xs bg-sunk px-1.5 py-0.5 text-micro text-fg2 shadow-hair">
            {projectName}
          </span>
        )}
        {entry.pinned && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-accent-soft px-1.5 py-0.5 text-micro text-accent">
            <Pin aria-hidden className="size-2.5" />
            {t('memory.manage.pinned')}
          </span>
        )}
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 text-micro text-muted',
            proposed && 'text-warn',
          )}
        >
          <i aria-hidden className={cn('size-1.5 rounded-full', proposed ? 'bg-warn' : 'bg-ok')} />
          {proposed ? t('memory.manage.proposed') : t('memory.manage.active')}
        </span>
        <div className="ml-auto flex items-center gap-0.5 opacity-[0.55] transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={entry.pinned ? t('memory.manage.unpin') : t('memory.manage.pin')}
            title={entry.pinned ? t('memory.manage.unpin') : t('memory.manage.pin')}
            aria-pressed={entry.pinned}
            disabled={busy}
            className={cn(entry.pinned && 'text-accent')}
            onClick={() => void togglePin()}
          >
            {entry.pinned ? <PinOff /> : <Pin />}
          </Button>
          {editable && !editing && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('memory.manage.edit')}
              title={t('memory.manage.edit')}
              disabled={busy}
              onClick={() => {
                setDraft(entry.content)
                setEditing(true)
                setMessage(undefined)
              }}
            >
              <Pencil />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('memory.manage.delete')}
            title={t('memory.manage.delete')}
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            <Trash2 />
          </Button>
        </div>
      </header>

      {editing ? (
        <div className="mt-2 flex flex-col gap-2">
          <textarea
            aria-label={t('memory.manage.edit')}
            className="min-h-24 w-full resize-y rounded-input bg-sunk px-3 py-2 text-ui leading-relaxed text-fg outline-none placeholder:text-faint"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" disabled={busy} onClick={() => setEditing(false)}>
              {t('memory.manage.cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busy || draft.trim() === ''}
              onClick={() => void save()}
            >
              {t('memory.manage.save')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className={cn('mt-2 text-body text-fg', preWrapBreakClass, hidden && 'line-clamp-4')}>
            {entry.content}
          </p>
          {collapsible && (
            <button
              type="button"
              aria-expanded={expanded}
              className="mt-1 text-note text-accent hover:underline"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? t('memory.manage.collapse') : t('memory.manage.expand')}
            </button>
          )}
          <footer className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-micro text-faint">
            <span className="max-w-[16rem] truncate" title={origin}>
              {origin}
            </span>
            <i aria-hidden className="size-0.5 rounded-full bg-faint opacity-60" />
            <span>{time}</span>
            {entry.useCount > 0 && (
              <>
                <i aria-hidden className="size-0.5 rounded-full bg-faint opacity-60" />
                <span>{t('memory.manage.used', { count: entry.useCount })}</span>
              </>
            )}
            {!proposed && (
              <>
                <i aria-hidden className="size-0.5 rounded-full bg-faint opacity-60" />
                <MemoryImportance value={entry.importance} />
              </>
            )}
          </footer>
        </>
      )}

      {proposed && (
        <div className="mt-2 flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => void respond('accept')}
          >
            {t('memory.accept')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void respond('reject')}>
            {t('memory.reject')}
          </Button>
        </div>
      )}

      {entry.scope === 'project' && entry.status === 'active' && (
        <button
          type="button"
          className="mt-2 inline-flex items-center gap-1 text-micro text-muted hover:text-accent"
          onClick={() => void suggestAgentsMd()}
        >
          <FileText aria-hidden className="size-3" />
          {t('memory.manage.suggestAgentsMd')}
        </button>
      )}

      {message !== undefined && (
        <p role="status" className="mt-1.5 text-note text-muted">
          {message}
        </p>
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        tone="danger"
        icon={<Trash2 />}
        title={t('memory.manage.deleteTitle')}
        description={t('memory.manage.deleteDescription')}
        cancelLabel={t('memory.manage.cancel')}
        confirmLabel={t('memory.manage.delete')}
        confirmDisabled={busy}
        onConfirm={remove}
      >
        <p className="mt-3 line-clamp-3 rounded-item bg-sunk px-2.5 py-1.5 text-note text-fg2">
          {entry.content}
        </p>
      </ConfirmDialog>
    </article>
  )
}
