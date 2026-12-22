/**
 * 会话信息面板里的“记忆”标签（极简重构版）：
 * - 顶部一行筛选（全部 / 待审批 / 本项目 / 所有项目）+ 快速新建；
 * - 待审批区置顶，支持单条通过/忽略或一键全部记住；
 * - 生效条目采用发丝线分割的扁平列表，悬停显示钉选、编辑、删除（行内二次确认）。
 */
import { Brain, Check, Pencil, Pin, PinOff, Plus, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import type { MemoryEntry, MemoryScope, SessionStatus } from '@cairn/protocol'
import { useSessionStore } from './store-context.js'
import { preWrapBreakClass } from './text-wrap.js'
import { Button, Checkbox, PanelEmpty, SegmentedControl, cn } from './ui/index.js'

type PanelTab = 'all' | 'pending' | 'project' | 'global'

/** 按注入与处理优先级排序：待确认置顶，其次已钉选、高重要度、常用与最近更新。 */
export function sortPanelMemories(list: readonly MemoryEntry[]): MemoryEntry[] {
  return [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'proposed' ? -1 : 1
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.importance !== b.importance) return b.importance - a.importance
    return b.useCount - a.useCount || b.updatedAt - a.updatedAt
  })
}

export function MemoryPanel({
  sessionId,
  view,
  status,
  active = true,
}: {
  readonly sessionId: string
  readonly view: SessionView | undefined
  readonly status?: SessionStatus | undefined
  readonly active?: boolean | undefined
}) {
  const { t } = useTranslation('session')
  const listMemories = useSessionStore((s) => s.listMemories)
  const createMemory = useSessionStore((s) => s.createMemory)
  const updateMemory = useSessionStore((s) => s.updateMemory)
  const deleteMemory = useSessionStore((s) => s.deleteMemory)
  const pinMemory = useSessionStore((s) => s.pinMemory)
  const respondMemory = useSessionStore((s) => s.respondMemory)
  const projectId = view?.info?.projectId

  const [entries, setEntries] = useState<readonly MemoryEntry[]>()
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState<PanelTab>('all')
  const [creating, setCreating] = useState(false)
  const [createScope, setCreateScope] = useState<MemoryScope>('session')
  const [createContent, setCreateContent] = useState('')
  const [pinAfterCreate, setPinAfterCreate] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState<string>()
  const [acceptAllBusy, setAcceptAllBusy] = useState(false)
  const [busyId, setBusyId] = useState<string>()
  const [editingId, setEditingId] = useState<string>()
  const [editDraft, setEditDraft] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>()

  const load = useCallback(async () => {
    const result = await listMemories()
    if (result === undefined) {
      setFailed(true)
      return
    }
    setFailed(false)
    setEntries(
      result.filter(
        (entry) =>
          entry.scope === 'global' ||
          (entry.scope === 'session' && entry.sessionId === sessionId) ||
          (entry.scope === 'project' && entry.projectId === projectId),
      ),
    )
  }, [listMemories, projectId, sessionId])

  useEffect(() => {
    setEntries(undefined)
    setFailed(false)
    setTab('all')
    setCreating(false)
    setCreateScope('session')
    setCreateError(undefined)
    setEditingId(undefined)
    setConfirmDeleteId(undefined)
    void load()
  }, [load])

  // 会话内新增/处理记忆提议、轮次从运行切回空闲（后台提取落库）或重新切回记忆标签时静默刷新。
  const proposalSignature = useMemo(
    () => (view?.memoryProposals ?? []).map((item) => item.memoryId).join('|'),
    [view?.memoryProposals],
  )
  const prevProposalSignature = useRef(proposalSignature)
  const prevStatus = useRef(status)
  const prevActive = useRef(active)

  useEffect(() => {
    const proposalChanged = prevProposalSignature.current !== proposalSignature
    const turnFinished = prevStatus.current === 'running' && status !== 'running'
    const tabActivated = !prevActive.current && active
    prevProposalSignature.current = proposalSignature
    prevStatus.current = status
    prevActive.current = active
    if ((proposalChanged || turnFinished || tabActivated) && active) {
      void load()
    }
  }, [active, load, proposalSignature, status])

  const sortedEntries = useMemo(() => sortPanelMemories(entries ?? []), [entries])
  const proposedEntries = useMemo(
    () => sortedEntries.filter((entry) => entry.status === 'proposed'),
    [sortedEntries],
  )
  const activeEntries = useMemo(
    () => sortedEntries.filter((entry) => entry.status === 'active'),
    [sortedEntries],
  )
  const effectiveTab: PanelTab = tab === 'pending' && proposedEntries.length === 0 ? 'all' : tab
  const visibleActive = useMemo(() => {
    if (effectiveTab === 'pending') return []
    if (effectiveTab === 'all') return activeEntries
    return activeEntries.filter((entry) => entry.scope === effectiveTab)
  }, [activeEntries, effectiveTab])
  const pinnedCount = useMemo(
    () => activeEntries.filter((entry) => entry.pinned).length,
    [activeEntries],
  )

  const scopeOptions = useMemo(() => {
    const scopes: MemoryScope[] =
      projectId !== undefined ? ['session', 'project', 'global'] : ['session', 'global']
    return scopes.map((scope) => ({
      value: scope,
      label: t(`memory.scope.${scope}`),
    }))
  }, [projectId, t])

  const tabs = useMemo(
    () => [
      { id: 'all' as const, label: t('memory.manage.tabAll') },
      ...(proposedEntries.length > 0
        ? [
            {
              id: 'pending' as const,
              label: t('memory.manage.tabPending', { count: proposedEntries.length }),
            },
          ]
        : []),
      ...(projectId !== undefined
        ? [{ id: 'project' as const, label: t('memory.scope.project') }]
        : []),
      { id: 'global' as const, label: t('memory.scope.global') },
    ],
    [projectId, proposedEntries.length, t],
  )

  const openCreator = () => {
    setCreateScope('session')
    setCreateError(undefined)
    setCreating(true)
  }

  const cancelCreator = () => {
    setCreating(false)
    setCreateContent('')
    setPinAfterCreate(false)
    setCreateError(undefined)
  }

  const submitCreate = async () => {
    const content = createContent.trim()
    setCreateBusy(true)
    setCreateError(undefined)
    const saved = await createMemory({
      scope: createScope,
      content,
      ...(createScope === 'session' ? { sessionId } : {}),
      ...(createScope === 'project' && projectId !== undefined ? { projectId } : {}),
    })
    if (saved && pinAfterCreate) {
      await pinMemory(saved.memoryId, true)
    }
    setCreateBusy(false)
    if (!saved) {
      setCreateError(t('memory.manage.createFailed'))
      return
    }
    cancelCreator()
    await load()
  }

  const handleAcceptAll = async () => {
    setAcceptAllBusy(true)
    const results = await Promise.all(
      proposedEntries.map((entry) => respondMemory(entry.memoryId, 'accept', entry.sessionId)),
    )
    setAcceptAllBusy(false)
    if (results.some(Boolean)) {
      await load()
    }
  }

  const handleRespond = async (entry: MemoryEntry, action: 'accept' | 'reject') => {
    setBusyId(entry.memoryId)
    const ok = await respondMemory(entry.memoryId, action, entry.sessionId)
    setBusyId(undefined)
    if (ok) await load()
  }

  const handleTogglePin = async (entry: MemoryEntry) => {
    setBusyId(entry.memoryId)
    const saved = await pinMemory(entry.memoryId, !entry.pinned)
    setBusyId(undefined)
    if (saved) await load()
  }

  const handleSaveEdit = async (entry: MemoryEntry) => {
    const trimmed = editDraft.trim()
    if (trimmed === '' || trimmed === entry.content) {
      setEditingId(undefined)
      return
    }
    setBusyId(entry.memoryId)
    const saved = await updateMemory(entry.memoryId, trimmed)
    setBusyId(undefined)
    if (saved) {
      setEditingId(undefined)
      await load()
    }
  }

  const handleDelete = async (entry: MemoryEntry) => {
    setBusyId(entry.memoryId)
    const removed = await deleteMemory(entry.memoryId, sessionId)
    setBusyId(undefined)
    if (removed) {
      setConfirmDeleteId(undefined)
      await load()
    }
  }

  if (failed) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 px-4 py-6">
        <p className="text-ui text-fg">{t('memory.manage.loadFailed')}</p>
        <Button size="sm" onClick={() => void load()}>
          {t('memory.manage.retry')}
        </Button>
      </div>
    )
  }

  const renderCreator = () => (
    <div className="flex flex-col gap-2.5 border-b-hairline border-hair bg-raise px-3 py-2.5">
      <SegmentedControl
        value={createScope}
        label={t('memory.manage.create')}
        options={scopeOptions}
        onChange={setCreateScope}
      />
      <textarea
        aria-label={t('memory.manage.create')}
        placeholder={t('memory.manage.createPlaceholder')}
        value={createContent}
        onChange={(event) => setCreateContent(event.target.value)}
        className="min-h-16 w-full resize-y rounded-item bg-sunk px-2.5 py-2 text-ui text-fg shadow-field outline-none placeholder:text-faint focus:shadow-field-focus"
      />
      {createError !== undefined && (
        <p role="alert" className="text-note text-danger">
          {createError}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-note text-fg2">
          <Checkbox
            checked={pinAfterCreate}
            onChange={(event) => setPinAfterCreate(event.target.checked)}
          />
          <span>{t('memory.manage.createPin')}</span>
        </label>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="ghost" disabled={createBusy} onClick={cancelCreator}>
            {t('memory.manage.cancel')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={createBusy || createContent.trim() === ''}
            onClick={() => void submitCreate()}
          >
            {t('memory.manage.save')}
          </Button>
        </div>
      </div>
    </div>
  )

  if (entries !== undefined && entries.length === 0 && !creating) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-end border-b-hairline border-hair px-3 py-1.5">
          <Button size="sm" variant="ghost" onClick={openCreator}>
            <Plus aria-hidden className="size-3.5" />
            {t('memory.manage.create')}
          </Button>
        </div>
        <PanelEmpty icon={<Brain />} hint={t('memory.manage.emptyHint')}>
          {t('memory.manage.empty')}
        </PanelEmpty>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶部一行：极简筛选 Tab + 新建按钮 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b-hairline border-hair px-3 py-2">
        <div
          role="tablist"
          aria-label={t('sidePanel.memory')}
          className="flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap"
        >
          {tabs.map((item) => {
            const selected = effectiveTab === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setTab(item.id)}
                className={cn(
                  'rounded-item px-2 py-1 text-note transition',
                  selected
                    ? 'bg-raise font-medium text-fg shadow-raise'
                    : 'text-muted hover:text-fg',
                )}
              >
                {item.label}
              </button>
            )
          })}
        </div>
        {!creating && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('memory.manage.create')}
            onClick={openCreator}
          >
            <Plus aria-hidden className="size-3.5" />
          </Button>
        )}
      </div>

      {creating && renderCreator()}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto divide-y divide-hair">
        {/* 待审批区：静默提取需要确认的条目集中置顶 */}
        {(effectiveTab === 'all' || effectiveTab === 'pending') && proposedEntries.length > 0 && (
          <section aria-label={t('memory.manage.proposed')} className="bg-raise/50">
            <div className="flex items-center justify-between border-b-hairline border-hair px-3 py-2">
              <span className="text-note font-medium text-warn">
                {t('memory.manage.pendingTitle', { count: proposedEntries.length })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={acceptAllBusy}
                onClick={() => void handleAcceptAll()}
              >
                <Check aria-hidden className="size-3.5 text-ok" />
                {t('memory.manage.acceptAll', { count: proposedEntries.length })}
              </Button>
            </div>
            <div className="divide-y divide-hair">
              {proposedEntries.map((entry) => {
                const rowBusy = busyId === entry.memoryId
                return (
                  <div
                    key={entry.memoryId}
                    className="flex items-start justify-between gap-2.5 px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className={cn('text-ui leading-relaxed text-fg', preWrapBreakClass)}>
                        {entry.content}
                      </p>
                      <p className="text-micro text-muted">{t(`memory.scope.${entry.scope}`)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('memory.accept')}
                        disabled={rowBusy}
                        onClick={() => void handleRespond(entry, 'accept')}
                      >
                        <Check aria-hidden className="size-3.5 text-ok" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('memory.reject')}
                        disabled={rowBusy}
                        onClick={() => void handleRespond(entry, 'reject')}
                      >
                        <X aria-hidden className="size-3.5 text-muted" />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}

        {/* 生效记忆扁平列表 */}
        {effectiveTab !== 'pending' &&
          (visibleActive.length === 0 && entries !== undefined ? (
            <div className="px-3 py-10 text-center text-note text-muted">
              {t('memory.manage.empty')}
            </div>
          ) : (
            <div className="divide-y divide-hair">
              {visibleActive.map((entry) => {
                const rowBusy = busyId === entry.memoryId
                if (editingId === entry.memoryId) {
                  return (
                    <div key={entry.memoryId} className="space-y-2 bg-raise/40 px-3 py-2.5">
                      <textarea
                        aria-label={t('memory.manage.edit')}
                        value={editDraft}
                        onChange={(event) => setEditDraft(event.target.value)}
                        className="min-h-16 w-full resize-y rounded-item bg-sunk px-2.5 py-1.5 text-ui text-fg shadow-field outline-none focus:shadow-field-focus"
                      />
                      <div className="flex justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={rowBusy}
                          onClick={() => setEditingId(undefined)}
                        >
                          {t('memory.manage.cancel')}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={rowBusy || editDraft.trim() === ''}
                          onClick={() => void handleSaveEdit(entry)}
                        >
                          {t('memory.manage.save')}
                        </Button>
                      </div>
                    </div>
                  )
                }

                if (confirmDeleteId === entry.memoryId) {
                  return (
                    <div
                      key={entry.memoryId}
                      className="flex items-center justify-between gap-2 bg-raise/40 px-3 py-2.5"
                    >
                      <span className="min-w-0 truncate text-note text-muted">
                        {t('memory.manage.deleteTitle')}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={rowBusy}
                          onClick={() => setConfirmDeleteId(undefined)}
                        >
                          {t('memory.manage.cancel')}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={rowBusy}
                          onClick={() => void handleDelete(entry)}
                        >
                          {t('memory.manage.delete')}
                        </Button>
                      </div>
                    </div>
                  )
                }

                return (
                  <div
                    key={entry.memoryId}
                    className="group flex items-start justify-between gap-2 px-3 py-2.5 transition hover:bg-raise/40"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className={cn('text-ui leading-relaxed text-fg', preWrapBreakClass)}>
                        {entry.content}
                      </p>
                      <div className="flex items-center gap-1.5 text-micro text-muted">
                        {entry.pinned && (
                          <>
                            <span className="text-accent">{t('memory.manage.pinned')}</span>
                            <span aria-hidden>·</span>
                          </>
                        )}
                        <span>{t(`memory.scope.${entry.scope}`)}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t(entry.pinned ? 'memory.manage.unpin' : 'memory.manage.pin')}
                        disabled={rowBusy}
                        onClick={() => void handleTogglePin(entry)}
                      >
                        {entry.pinned ? (
                          <PinOff aria-hidden className="size-3.5 text-accent" />
                        ) : (
                          <Pin aria-hidden className="size-3.5 text-muted" />
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('memory.manage.edit')}
                        disabled={rowBusy}
                        onClick={() => {
                          setEditingId(entry.memoryId)
                          setEditDraft(entry.content)
                          setConfirmDeleteId(undefined)
                        }}
                      >
                        <Pencil aria-hidden className="size-3.5 text-muted" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('memory.manage.delete')}
                        disabled={rowBusy}
                        onClick={() => {
                          setConfirmDeleteId(entry.memoryId)
                          setEditingId(undefined)
                        }}
                      >
                        <Trash2 aria-hidden className="size-3.5 text-muted" />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          ))}

        {entries === undefined && (
          <p role="status" className="px-3 py-4 text-ui text-muted">
            {t('memory.manage.loading')}
          </p>
        )}
      </div>

      {/* 极简底栏 */}
      <div className="flex shrink-0 items-center justify-between border-t-hairline border-hair px-3 py-2 text-micro text-muted">
        <span>
          {t('memory.manage.footerStats', {
            active: activeEntries.length,
            pinned: pinnedCount,
          })}
        </span>
        <span>{t('memory.manage.silentBadge')}</span>
      </div>
    </div>
  )
}
