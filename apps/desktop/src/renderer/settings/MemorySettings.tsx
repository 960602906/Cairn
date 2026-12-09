/**
 * 设置页“记忆”（M7-04，M10 补全，ADR-0019 / ADR-0062）：
 * - 概览与 6 KB 注入预算条：展示已生效、已钉选、待确认与覆盖项目数，以及 Core / Recall 占用估算。
 * - 双分段视图：「记忆库」（筛选、搜索、排序、批量通过待确认、按范围分组管理）与「提取与策略」。
 * - 新建记忆收进对话框，支持指定范围、项目、重要度与立即钉选。
 */
import { Brain, ChevronRight, PenLine, Plus, ShieldCheck } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MemoryEntry, MemoryScope } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { MemoryEntryCard } from '../MemoryEntryCard.js'
import { MemorySpine } from '../memory-visuals.js'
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
import { SettingsHeader } from './SettingsPage.js'
import { useSettingsData } from './settings-data-cache.js'

const SCOPE_ORDER: readonly MemoryScope[] = ['session', 'project', 'global']
const MAX_BUDGET_BYTES = 6 * 1024
const CORE_BUDGET_BYTES = 2 * 1024
const encoder = new TextEncoder()

type MemoryTab = 'library' | 'policy'
type ScopeFilter = 'all' | MemoryScope
type StatusChip = 'pinned' | 'proposed' | 'active' | null
type SortMode = 'priority' | 'updated' | 'used'

interface BudgetStats {
  readonly activeCount: number
  readonly pinnedCount: number
  readonly proposedCount: number
  readonly projectCount: number
  readonly coreKb: string
  readonly recallKb: string
  readonly corePct: number
  readonly recallPct: number
}

function computeBudgetStats(entries: readonly MemoryEntry[]): BudgetStats {
  let activeCount = 0
  let pinnedCount = 0
  let proposedCount = 0
  let coreBytes = 0
  let recallBytes = 0
  const projectIds = new Set<string>()

  for (const entry of entries) {
    if (entry.pinned) pinnedCount++
    if (entry.status === 'proposed') {
      proposedCount++
      continue
    }
    activeCount++
    if (entry.projectId) projectIds.add(entry.projectId)
    const bytes = encoder.encode(entry.content).length
    if (entry.pinned || entry.importance >= 0.75) {
      coreBytes += bytes
    } else {
      recallBytes += bytes
    }
  }

  const cappedCore = Math.min(CORE_BUDGET_BYTES, coreBytes)
  const remainingForRecall = Math.max(0, MAX_BUDGET_BYTES - cappedCore)
  const cappedRecall = Math.min(remainingForRecall, recallBytes)

  return {
    activeCount,
    pinnedCount,
    proposedCount,
    projectCount: projectIds.size,
    coreKb: (cappedCore / 1024).toFixed(1),
    recallKb: (remainingForRecall / 1024).toFixed(1),
    corePct: Math.round((cappedCore / MAX_BUDGET_BYTES) * 100),
    recallPct: Math.round((cappedRecall / MAX_BUDGET_BYTES) * 100),
  }
}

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
  const [statusChip, setStatusChip] = useState<StatusChip>(null)
  const [sortMode, setSortMode] = useState<SortMode>('priority')
  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string>()

  const all = useMemo(() => entries ?? [], [entries])
  const stats = useMemo(() => computeBudgetStats(all), [all])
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
      if (statusChip === 'pinned' && !entry.pinned) return false
      if (statusChip === 'proposed' && entry.status !== 'proposed') return false
      if (statusChip === 'active' && entry.status !== 'active') return false
      if (normalized === '') return true
      const projName = entry.projectId ? (projectMap.get(entry.projectId) ?? '') : ''
      return `${entry.content} ${projName} ${entry.sourceAgentId ?? ''}`
        .toLocaleLowerCase()
        .includes(normalized)
    })
    return sortMemories(filtered, sortMode)
  }, [all, scopeFilter, projectFilter, statusChip, query, sortMode, projectMap])

  const quickFilter = (target: 'active' | 'pinned' | 'proposed' | 'project') => {
    setTab('library')
    if (target === 'project') {
      setScopeFilter((prev) => (prev === 'project' ? 'all' : 'project'))
      setStatusChip(null)
    } else {
      setScopeFilter('all')
      setStatusChip((prev) => (prev === target ? null : target))
    }
  }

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

  const policySummary = t('section.memory.policySummary', {
    extract: t(
      generateFromChat ? 'section.memory.policySummary.on' : 'section.memory.policySummary.off',
    ),
    write: t(
      agentAutoMemory
        ? 'section.memory.policySummary.auto'
        : 'section.memory.policySummary.confirm',
    ),
    sensitive: t(
      allowSensitiveMemory
        ? 'section.memory.policySummary.allowed'
        : 'section.memory.policySummary.filtered',
    ),
  })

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

      {/* 概览与 6 KB 注入预算条 */}
      <SettingsCard className="grid gap-5 px-5 py-4 md:grid-cols-[1.25fr_1fr] md:items-center">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <MetricButton
            value={stats.activeCount}
            label={t('section.memory.overview.active')}
            active={tab === 'library' && scopeFilter === 'all' && statusChip === 'active'}
            onClick={() => quickFilter('active')}
          />
          <MetricButton
            value={stats.pinnedCount}
            label={t('section.memory.overview.pinned')}
            active={tab === 'library' && scopeFilter === 'all' && statusChip === 'pinned'}
            onClick={() => quickFilter('pinned')}
          />
          <MetricButton
            value={stats.proposedCount}
            label={t('section.memory.overview.proposed')}
            warnDot={stats.proposedCount > 0}
            active={tab === 'library' && scopeFilter === 'all' && statusChip === 'proposed'}
            onClick={() => quickFilter('proposed')}
          />
          <MetricButton
            value={stats.projectCount}
            label={t('section.memory.overview.projects')}
            active={tab === 'library' && scopeFilter === 'project' && statusChip === null}
            onClick={() => quickFilter('project')}
          />
        </div>
        <div className="flex flex-col gap-2 border-t-hairline border-hair pt-3 md:border-t-0 md:border-l-hairline md:pt-0 md:pl-5">
          <div className="flex items-baseline justify-between gap-2 text-note">
            <span className="font-medium text-fg2">{t('section.memory.budget.title')}</span>
            <span className="tabular text-caption text-muted">
              {t('section.memory.budget.summary', {
                core: stats.coreKb,
                recall: stats.recallKb,
              })}
            </span>
          </div>
          <div aria-hidden className="flex h-[7px] gap-0.5 overflow-hidden rounded-full bg-sunk2">
            <div
              className="rounded-full bg-accent transition-[width] duration-200"
              style={{ width: `${stats.corePct}%` }}
            />
            <div
              className="rounded-full bg-ok opacity-75 transition-[width] duration-200"
              style={{ width: `${stats.recallPct}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-micro text-muted">
            <span className="inline-flex items-center gap-1.5">
              <i aria-hidden className="size-1.5 rounded-micro bg-accent" />
              {t('section.memory.budget.core')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i aria-hidden className="size-1.5 rounded-micro bg-ok opacity-75" />
              {t('section.memory.budget.recall')}
            </span>
          </div>
        </div>
      </SettingsCard>

      {/* 顶层分段切换：记忆库 | 提取与策略 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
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
        {tab === 'library' && (
          <button
            type="button"
            onClick={() => setTab('policy')}
            className="inline-flex items-center gap-1.5 rounded-item bg-sunk px-2.5 py-1 text-note text-muted transition-colors hover:bg-sunk2 hover:text-fg2"
          >
            <span>{policySummary}</span>
            <ChevronRight aria-hidden className="size-3.5" />
          </button>
        )}
      </div>

      {message !== undefined && (
        <p role="status" className="text-note text-muted">
          {message}
        </p>
      )}

      {tab === 'library' ? (
        <div className="flex flex-col gap-4">
          {stats.proposedCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-warn-soft px-4 py-3 shadow-hair">
              <div className="flex items-start gap-2.5">
                <i aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-warn" />
                <div>
                  <p className="text-ui font-medium text-fg">
                    {t('section.memory.proposalBanner.title', { count: stats.proposedCount })}
                  </p>
                  <p className="text-note text-muted">{t('section.memory.proposalBanner.hint')}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => quickFilter('proposed')}>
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

          {/* 筛选与搜索栏 */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                label={t('section.memory.filter.scopeLabel')}
                value={scopeFilter}
                onChange={setScopeFilter}
                options={[
                  { value: 'all', label: t('section.memory.filter.all') },
                  { value: 'global', label: ts('memory.scope.global') },
                  { value: 'project', label: ts('memory.scope.project') },
                  { value: 'session', label: ts('memory.scope.session') },
                ]}
              />
              {(scopeFilter === 'all' || scopeFilter === 'project') && projects.length > 0 && (
                <select
                  aria-label={t('section.memory.filter.projectLabel')}
                  className={cn(selectClass, 'h-8 w-auto min-w-[132px] text-note')}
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
                aria-label={t('section.memory.sort.label')}
                className={cn(selectClass, 'ml-auto h-8 w-auto min-w-[132px] text-note')}
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as SortMode)}
              >
                <option value="priority">{t('section.memory.sort.priority')}</option>
                <option value="updated">{t('section.memory.sort.updated')}</option>
                <option value="used">{t('section.memory.sort.used')}</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-[220px] flex-1">
                <SearchInput
                  value={query}
                  onValueChange={setQuery}
                  label={ts('memory.manage.search')}
                  placeholder={ts('memory.manage.search')}
                  inputClassName={inputClass}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(['pinned', 'proposed', 'active'] as const).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    aria-pressed={statusChip === chip}
                    onClick={() => setStatusChip((prev) => (prev === chip ? null : chip))}
                    className={cn(
                      'h-7 rounded-full px-2.5 text-note transition-colors',
                      statusChip === chip
                        ? 'bg-accent-soft font-medium text-accent'
                        : 'bg-sunk text-fg2 hover:bg-sunk2',
                    )}
                  >
                    {t(`section.memory.filter.${chip}`)}
                  </button>
                ))}
              </div>
            </div>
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
                className="flex flex-col gap-2"
              >
                <h3 className="flex items-center gap-2 text-ui font-medium text-fg2">
                  <MemorySpine scope={scope} className="h-3.5 w-[2px]" />
                  {ts(`memory.scope.${scope}`)}
                  <span className="tabular ml-auto text-note font-normal text-muted">
                    {group.length}
                  </span>
                </h3>
                {group.map((entry) => (
                  <MemoryEntryCard
                    key={entry.memoryId}
                    entry={entry}
                    editable
                    projectName={entry.projectId ? projectMap.get(entry.projectId) : undefined}
                    onChanged={() => void load()}
                  />
                ))}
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

          <section className="flex flex-col gap-1.5 rounded-card bg-sunk px-4 py-3.5 text-note leading-relaxed text-fg2">
            <h4 className="font-semibold text-fg">{t('section.memory.policy.agentsMdTitle')}</h4>
            <p>{t('section.memory.policy.agentsMdMemory')}</p>
            <p>{t('section.memory.policy.agentsMdFile')}</p>
          </section>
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

function MetricButton({
  value,
  label,
  warnDot = false,
  active = false,
  onClick,
}: {
  readonly value: number
  readonly label: string
  readonly warnDot?: boolean
  readonly active?: boolean
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'flex flex-col items-start rounded-item px-2.5 py-2 text-left transition-colors',
        active ? 'bg-accent-soft shadow-field-selected' : 'bg-sunk hover:bg-sunk2',
      )}
    >
      <span className="tabular flex items-center gap-1.5 text-dialog font-semibold leading-tight text-fg">
        {warnDot && <i aria-hidden className="size-[7px] rounded-full bg-warn" />}
        {value}
      </span>
      <span className="mt-0.5 text-caption text-muted">{label}</span>
    </button>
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
