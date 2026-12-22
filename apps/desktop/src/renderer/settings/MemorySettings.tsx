/**
 * 设置页“记忆”（极简重构版）：
 * - 去掉冗余的概览指标卡片与预算进度条，聚焦「记忆库」与「提取与策略」双视图；
 * - 单行工具栏（搜索 + 范围/项目/状态/排序）+ 发丝线分割的扁平列表；
 * - 待确认条目集中置顶提示，支持单条审批或一键全部通过；悬停显示钉选、编辑、删除。
 */
import {
  Brain,
  Check,
  Pencil,
  PenLine,
  Pin,
  PinOff,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MemoryEntry, MemoryScope } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTitle,
  SearchInput,
  SegmentedControl,
  Spinner,
  Switch,
  cn,
} from '../ui/index.js'
import {
  inputClass,
  selectClass,
  SettingsCard,
  SettingsEmpty,
  SettingsGroup,
  ToggleRow,
} from './Field.js'
import { preWrapBreakClass } from '../text-wrap.js'
import { SettingsHeader } from './SettingsPage.js'
import { MemoryEmbeddingSection } from './MemoryEmbeddingSection.js'
import { useSettingsData } from './settings-data-cache.js'

const SCOPE_ORDER: readonly MemoryScope[] = ['session', 'project', 'global']

type MemoryTab = 'library' | 'policy'
type ScopeFilter = 'all' | MemoryScope
type StatusFilter = 'all' | 'pinned' | 'proposed' | 'active'
type SortMode = 'priority' | 'updated' | 'used'

function sortMemories(list: readonly MemoryEntry[], mode: SortMode): MemoryEntry[] {
  return [...list].sort((a, b) => {
    if (mode === 'used') return b.useCount - a.useCount || b.updatedAt - a.updatedAt
    if (mode === 'updated') return b.updatedAt - a.updatedAt
    if (a.status !== b.status) return a.status === 'proposed' ? -1 : 1
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.importance !== b.importance) return b.importance - a.importance
    return b.useCount - a.useCount || b.updatedAt - a.updatedAt
  })
}

export function MemorySettings() {
  const { t } = useTranslation('settings')
  const { t: ts } = useTranslation('session')
  const listMemories = useSessionStore((s) => s.listMemories)
  const createMemory = useSessionStore((s) => s.createMemory)
  const updateMemory = useSessionStore((s) => s.updateMemory)
  const deleteMemory = useSessionStore((s) => s.deleteMemory)
  const pinMemory = useSessionStore((s) => s.pinMemory)
  const respondMemory = useSessionStore((s) => s.respondMemory)
  const projects = useSessionStore((s) => s.projects)
  const settings = useSessionStore((s) => s.settings)
  const updateSettings = useSessionStore((s) => s.updateSettings)

  const generateFromChat = settings?.generateFromChat !== false
  const allowSensitiveMemory = settings?.allowSensitiveMemory === true
  const agentAutoMemory = settings?.agentAutoMemory === true

  const { value: entries, failed, reload: load } = useSettingsData('settings:memory', listMemories)
  const [tab, setTab] = useState<MemoryTab>('library')
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all')
  const [projectFilter, setProjectFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [sortMode, setSortMode] = useState<SortMode>('priority')
  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [busyId, setBusyId] = useState<string>()
  const [editingId, setEditingId] = useState<string>()
  const [editDraft, setEditDraft] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>()
  const [message, setMessage] = useState<string>()

  const all = useMemo(() => entries ?? [], [entries])
  const proposedCount = useMemo(
    () => all.filter((entry) => entry.status === 'proposed').length,
    [all],
  )
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.projectId, p.name])), [projects])

  const visible = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    const filtered = all.filter((entry) => {
      if (scopeFilter !== 'all' && entry.scope !== scopeFilter) return false
      if (
        entry.scope === 'project' &&
        projectFilter !== 'all' &&
        entry.projectId !== projectFilter
      ) {
        return false
      }
      if (statusFilter === 'pinned' && !entry.pinned) return false
      if (statusFilter === 'proposed' && entry.status !== 'proposed') return false
      if (statusFilter === 'active' && entry.status !== 'active') return false
      if (normalized === '') return true
      const projName = entry.projectId ? (projectMap.get(entry.projectId) ?? '') : ''
      return `${entry.content} ${projName} ${entry.sourceAgentId ?? ''}`
        .toLocaleLowerCase()
        .includes(normalized)
    })
    return sortMemories(filtered, sortMode)
  }, [all, scopeFilter, projectFilter, statusFilter, query, sortMode, projectMap])

  const acceptAllProposals = async () => {
    const pending = all.filter((entry) => entry.status === 'proposed')
    if (pending.length === 0) return
    setBusy(true)
    const results = await Promise.all(
      pending.map((entry) => respondMemory(entry.memoryId, 'accept', entry.sessionId)),
    )
    setBusy(false)
    const accepted = results.filter(Boolean).length
    if (accepted > 0) {
      setMessage(t('section.memory.proposalBanner.acceptedAll', { count: accepted }))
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
      setMessage(ts('memory.manage.saved'))
      await load()
    }
  }

  const handleDelete = async (entry: MemoryEntry) => {
    setBusyId(entry.memoryId)
    const removed = await deleteMemory(entry.memoryId, entry.sessionId)
    setBusyId(undefined)
    if (removed) {
      setConfirmDeleteId(undefined)
      setMessage(ts('memory.manage.deleted'))
      await load()
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <SettingsHeader
          icon={<Brain />}
          title={t('section.memory.title')}
          description={t('section.memory.description')}
        />
        <Button
          variant="primary"
          size="sm"
          className="mt-1 shrink-0"
          onClick={() => {
            setCreateOpen(true)
            setMessage(undefined)
          }}
        >
          <Plus aria-hidden className="size-3.5" />
          {t('section.memory.create')}
        </Button>
      </div>

      {/* 顶层分段切换：记忆库 | 提取与策略 */}
      <SegmentedControl
        label={t('section.memory.title')}
        value={tab}
        onChange={setTab}
        options={[
          {
            value: 'library',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <span>{t('section.memory.tab.library')}</span>
                {entries !== undefined && (
                  <span className="tabular rounded-full bg-sunk px-1.5 text-micro text-muted">
                    {all.length}
                  </span>
                )}
              </span>
            ),
          },
          { value: 'policy', label: t('section.memory.tab.policy') },
        ]}
      />

      {message !== undefined && (
        <p role="status" className="text-note text-muted">
          {message}
        </p>
      )}

      {tab === 'library' ? (
        <div className="flex flex-col gap-3">
          {proposedCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-warn-soft px-4 py-2.5 shadow-hair">
              <div className="flex items-center gap-2">
                <i aria-hidden className="size-2 shrink-0 rounded-full bg-warn" />
                <span className="text-ui font-medium text-fg">
                  {t('section.memory.proposalBanner.title', { count: proposedCount })}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    setStatusFilter((prev) => (prev === 'proposed' ? 'all' : 'proposed'))
                  }
                >
                  {t('section.memory.proposalBanner.review')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void acceptAllProposals()}
                >
                  {t('section.memory.proposalBanner.acceptAll')}
                </Button>
              </div>
            </div>
          )}

          {/* 单行工具栏：搜索 + 范围 / 项目 / 状态 / 排序 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[200px] flex-1">
              <SearchInput
                value={query}
                onValueChange={setQuery}
                label={ts('memory.manage.search')}
                placeholder={ts('memory.manage.search')}
                inputClassName={inputClass}
              />
            </div>
            <select
              aria-label={t('section.memory.filter.scopeLabel')}
              className={cn(selectClass, 'h-8 w-auto min-w-[112px] text-note')}
              value={scopeFilter}
              onChange={(event) => setScopeFilter(event.target.value as ScopeFilter)}
            >
              <option value="all">{t('section.memory.filter.all')}</option>
              <option value="global">{ts('memory.scope.global')}</option>
              <option value="project">{ts('memory.scope.project')}</option>
              <option value="session">{ts('memory.scope.session')}</option>
            </select>
            {(scopeFilter === 'all' || scopeFilter === 'project') && projects.length > 0 && (
              <select
                aria-label={t('section.memory.filter.projectLabel')}
                className={cn(selectClass, 'h-8 w-auto min-w-[120px] text-note')}
                value={projectFilter}
                onChange={(event) => setProjectFilter(event.target.value)}
              >
                <option value="all">{t('section.memory.filter.allProjects')}</option>
                {projects.map((project) => (
                  <option key={project.projectId} value={project.projectId}>
                    {project.name}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label={t('section.memory.filter.statusLabel')}
              className={cn(selectClass, 'h-8 w-auto min-w-[104px] text-note')}
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
            >
              <option value="all">{t('section.memory.filter.all')}</option>
              <option value="active">{t('section.memory.filter.active')}</option>
              <option value="pinned">{t('section.memory.filter.pinned')}</option>
              <option value="proposed">{t('section.memory.filter.proposed')}</option>
            </select>
            <select
              aria-label={t('section.memory.sort.label')}
              className={cn(selectClass, 'h-8 w-auto min-w-[112px] text-note')}
              value={sortMode}
              onChange={(event) => setSortMode(event.target.value as SortMode)}
            >
              <option value="priority">{t('section.memory.sort.priority')}</option>
              <option value="updated">{t('section.memory.sort.updated')}</option>
              <option value="used">{t('section.memory.sort.used')}</option>
            </select>
          </div>

          {failed && (
            <div
              role="alert"
              className="flex items-center gap-3 rounded-card bg-danger-soft px-4 py-3"
            >
              <p className="min-w-0 flex-1 text-ui text-fg">{ts('memory.manage.loadFailed')}</p>
              <Button size="sm" onClick={() => void load()}>
                {ts('memory.manage.retry')}
              </Button>
            </div>
          )}

          {entries === undefined && !failed && (
            <div className="flex items-center justify-center py-10 text-muted">
              <Spinner className="size-4" />
            </div>
          )}

          {entries !== undefined && all.length === 0 && (
            <SettingsEmpty
              icon={<Brain />}
              title={ts('memory.manage.empty')}
              description={ts('memory.manage.emptyHint')}
            />
          )}

          {entries !== undefined && all.length > 0 && visible.length === 0 && (
            <SettingsCard className="items-center gap-2 py-8 text-center">
              <p className="text-note text-muted">{ts('memory.manage.noResults')}</p>
            </SettingsCard>
          )}

          {SCOPE_ORDER.map((scope) => {
            const group = visible.filter((entry) => entry.scope === scope)
            if (group.length === 0) return null
            return (
              <section
                key={scope}
                aria-label={ts(`memory.scope.${scope}`)}
                className="flex flex-col gap-1.5"
              >
                <h3 className="flex items-center justify-between px-1 text-note font-medium text-muted">
                  <span>{ts(`memory.scope.${scope}`)}</span>
                  <span className="tabular">{group.length}</span>
                </h3>
                <SettingsCard className="gap-0 divide-y divide-hair overflow-hidden p-0">
                  {group.map((entry) => {
                    const rowBusy = busyId === entry.memoryId
                    const projName = entry.projectId ? projectMap.get(entry.projectId) : undefined
                    const isProposed = entry.status === 'proposed'

                    if (editingId === entry.memoryId) {
                      return (
                        <div key={entry.memoryId} className="space-y-2 bg-sunk/50 px-4 py-3">
                          <textarea
                            aria-label={ts('memory.manage.edit')}
                            value={editDraft}
                            onChange={(event) => setEditDraft(event.target.value)}
                            className={`${inputClass} min-h-16 w-full resize-y py-1.5`}
                          />
                          <div className="flex justify-end gap-1.5">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={rowBusy}
                              onClick={() => setEditingId(undefined)}
                            >
                              {ts('memory.manage.cancel')}
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={rowBusy || editDraft.trim() === ''}
                              onClick={() => void handleSaveEdit(entry)}
                            >
                              {ts('memory.manage.save')}
                            </Button>
                          </div>
                        </div>
                      )
                    }

                    if (confirmDeleteId === entry.memoryId) {
                      return (
                        <div
                          key={entry.memoryId}
                          className="flex items-center justify-between gap-2 bg-sunk/50 px-4 py-3"
                        >
                          <span className="min-w-0 truncate text-note text-muted">
                            {ts('memory.manage.deleteTitle')}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={rowBusy}
                              onClick={() => setConfirmDeleteId(undefined)}
                            >
                              {ts('memory.manage.cancel')}
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={rowBusy}
                              onClick={() => void handleDelete(entry)}
                            >
                              {ts('memory.manage.delete')}
                            </Button>
                          </div>
                        </div>
                      )
                    }

                    return (
                      <article
                        key={entry.memoryId}
                        aria-label={entry.content}
                        className="group flex items-start justify-between gap-3 px-4 py-3 transition hover:bg-sunk/40"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className={cn('text-ui leading-relaxed text-fg', preWrapBreakClass)}>
                            {entry.content}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 text-micro text-muted">
                            {isProposed && (
                              <span className="text-warn">{ts('memory.manage.proposed')}</span>
                            )}
                            {entry.pinned && (
                              <>
                                {isProposed && <span aria-hidden>·</span>}
                                <span className="text-accent">{ts('memory.manage.pinned')}</span>
                              </>
                            )}
                            {projName && (
                              <>
                                {(isProposed || entry.pinned) && <span aria-hidden>·</span>}
                                <span>{projName}</span>
                              </>
                            )}
                          </div>
                        </div>

                        {isProposed ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={ts('memory.accept')}
                              disabled={rowBusy}
                              onClick={() => void handleRespond(entry, 'accept')}
                            >
                              <Check aria-hidden className="size-3.5 text-ok" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={ts('memory.reject')}
                              disabled={rowBusy}
                              onClick={() => void handleRespond(entry, 'reject')}
                            >
                              <X aria-hidden className="size-3.5 text-muted" />
                            </Button>
                          </div>
                        ) : (
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={ts(
                                entry.pinned ? 'memory.manage.unpin' : 'memory.manage.pin',
                              )}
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
                              aria-label={ts('memory.manage.edit')}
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
                              aria-label={ts('memory.manage.delete')}
                              disabled={rowBusy}
                              onClick={() => {
                                setConfirmDeleteId(entry.memoryId)
                                setEditingId(undefined)
                              }}
                            >
                              <Trash2 aria-hidden className="size-3.5 text-muted" />
                            </Button>
                          </div>
                        )}
                      </article>
                    )
                  })}
                </SettingsCard>
              </section>
            )
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <SettingsGroup
            icon={<PenLine />}
            title={t('section.memory.policy.extractGroup')}
            description={t('section.memory.policy.extractGroupHint')}
          >
            <ToggleRow
              title={t('section.memory.generateFromChat.label')}
              hint={t('section.memory.generateFromChat.hint')}
            >
              <Switch
                checked={generateFromChat}
                aria-label={t('section.memory.generateFromChat.label')}
                onCheckedChange={(checked) => void updateSettings({ generateFromChat: checked })}
              />
            </ToggleRow>
            <ToggleRow
              title={t('section.memory.agentAutoMemory.label')}
              hint={t('section.memory.agentAutoMemory.hint')}
            >
              <Switch
                checked={agentAutoMemory}
                aria-label={t('section.memory.agentAutoMemory.label')}
                onCheckedChange={(checked) => void updateSettings({ agentAutoMemory: checked })}
              />
            </ToggleRow>
          </SettingsGroup>

          <SettingsGroup
            icon={<ShieldCheck />}
            title={t('section.memory.policy.privacyGroup')}
            description={t('section.memory.policy.privacyGroupHint')}
          >
            <ToggleRow
              title={t('section.memory.allowSensitiveMemory.label')}
              hint={t('section.memory.allowSensitiveMemory.hint')}
            >
              <Switch
                checked={allowSensitiveMemory}
                aria-label={t('section.memory.allowSensitiveMemory.label')}
                onCheckedChange={(checked) =>
                  void updateSettings({ allowSensitiveMemory: checked })
                }
              />
            </ToggleRow>
          </SettingsGroup>

          <MemoryEmbeddingSection />
        </div>
      )}

      <CreateMemoryDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        projects={projects}
        onCreate={async (input, pinAfterCreate) => {
          const saved = await createMemory(input)
          if (!saved) {
            setMessage(t('section.memory.createFailed'))
            return false
          }
          if (pinAfterCreate) {
            await pinMemory(saved.memoryId, true)
          }
          setMessage(t('section.memory.created'))
          await load()
          return true
        }}
      />
    </>
  )
}

function CreateMemoryDialog({
  open,
  onOpenChange,
  projects,
  onCreate,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly projects: readonly { readonly projectId: string; readonly name: string }[]
  readonly onCreate: (
    input: {
      scope: 'global' | 'project'
      content: string
      projectId?: string
      importance?: number
    },
    pinAfterCreate: boolean,
  ) => Promise<boolean>
}) {
  const { t } = useTranslation('settings')
  const { t: ts } = useTranslation('session')
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [projectId, setProjectId] = useState('')
  const [content, setContent] = useState('')
  const [importance, setImportance] = useState<number>(0.5)
  const [pinAfterCreate, setPinAfterCreate] = useState(false)
  const [busy, setBusy] = useState(false)

  const effectiveProjectId = projectId === '' ? (projects[0]?.projectId ?? '') : projectId
  const canCreate =
    content.trim() !== '' && (scope === 'global' || effectiveProjectId !== '') && !busy

  const save = async () => {
    setBusy(true)
    const ok = await onCreate(
      {
        scope,
        content: content.trim(),
        ...(scope === 'project' ? { projectId: effectiveProjectId } : {}),
        ...(importance !== 0.5 ? { importance } : {}),
      },
      pinAfterCreate,
    )
    setBusy(false)
    if (ok) {
      setContent('')
      setImportance(0.5)
      setPinAfterCreate(false)
      onOpenChange(false)
    } else {
      onOpenChange(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(520px,calc(100vw-32px))]">
        <DialogTitle>{t('section.memory.create')}</DialogTitle>
        <div className="mt-4 flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-note text-fg2">{t('section.memory.scope')}</span>
              <select
                aria-label={t('section.memory.scope')}
                className={selectClass}
                value={scope}
                onChange={(event) =>
                  setScope(event.target.value === 'project' ? 'project' : 'global')
                }
              >
                <option value="global">{ts('memory.scope.global')}</option>
                <option value="project">{ts('memory.scope.project')}</option>
              </select>
            </label>
            {scope === 'project' && (
              <label className="flex flex-col gap-1">
                <span className="text-note text-fg2">{t('section.memory.project')}</span>
                <select
                  aria-label={t('section.memory.project')}
                  className={selectClass}
                  value={effectiveProjectId}
                  onChange={(event) => setProjectId(event.target.value)}
                >
                  {projects.map((project) => (
                    <option key={project.projectId} value={project.projectId}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {scope === 'project' && projects.length === 0 && (
            <p className="text-note text-warn">{t('section.memory.noProjects')}</p>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-note text-fg2">{t('section.memory.content')}</span>
            <textarea
              aria-label={t('section.memory.content')}
              className={`${inputClass} min-h-24 resize-y py-2`}
              placeholder={t('section.memory.contentPlaceholder')}
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-note text-fg2">
              <Checkbox
                checked={pinAfterCreate}
                onChange={(event) => setPinAfterCreate(event.target.checked)}
              />
              <span>{t('section.memory.create.pin')}</span>
            </label>
            <label className="inline-flex items-center gap-2 text-note text-fg2">
              <span>{t('section.memory.create.importance')}</span>
              <select
                aria-label={t('section.memory.create.importance')}
                className={cn(selectClass, 'h-7 w-auto min-w-[104px] text-note')}
                value={String(importance)}
                onChange={(event) => setImportance(Number(event.target.value))}
              >
                <option value="0.5">{t('section.memory.create.importanceNormal')}</option>
                <option value="0.8">{t('section.memory.create.importanceHigh')}</option>
                <option value="1">{t('section.memory.create.importanceCore')}</option>
              </select>
            </label>
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
            {t('section.memory.cancel')}
          </Button>
          <Button variant="primary" size="sm" disabled={!canCreate} onClick={() => void save()}>
            {t('section.memory.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
