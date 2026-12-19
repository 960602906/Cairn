/**
 * 右侧工作台的面板内容与注册表。
 *
 * 每个面板是一个独立组件，只依赖 `SessionPanelContext`；新增面板（例如子 Agent 详情）时，
 * 写一个内容组件并在 `SESSION_PANEL_DEFINITIONS` 里追加一条定义即可。只有 `addable` 的面板
 * 会出现在「+」菜单；改动、概要、计划这类对话里点开的内容不主动列出来。
 */
import { ChevronRight, FileDiff, GitBranch, ListTodo } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import {
  planProgressSteps,
  resolvePlanPanelPlan,
  type SessionView,
  type TaskListView,
} from '@cairn/core'
import type { ChangeSetSummary, ProjectSummary, SessionStatus } from '@cairn/protocol'
import { ArtifactsPanel } from './ArtifactsPanel.js'
import { GitPanel } from './GitPanel.js'
import { ChangeSetReview, ChangeSetStatusBadge } from './ChangeSetReview.js'
import { DelegationPanel } from './DelegationPanel.js'
import { GoalSection } from './GoalPanel.js'
import { MemoryPanel } from './MemoryPanel.js'
import { MessagesPanel } from './MessagesPanel.js'
import { ChangeCounts } from './DiffCard.js'
import { RunPanel } from './RunPanel.js'
import { SessionChangesPanel } from './FileChanges.js'
import { FileTreeBrowser } from './FileTreeBrowser.js'
import { PlanDetails, planInProgress } from './PlanCard.js'
import { ProgressPanel, Spinner, StepRow } from './ProgressCard.js'
import { SessionBriefPanel } from './SessionBrief.js'
import { StructuredResultPanel } from './StructuredResultPanel.js'
import type { StructuredPayload } from './StructuredReviewResult.js'
import { useSessionStore } from './store-context.js'
import { Button, PanelEmpty, SegmentedControl } from './ui/index.js'

export type SessionPanel =
  | 'files'
  | 'artifacts'
  | 'git'
  | 'run'
  | 'progress'
  | 'diff'
  | 'brief'
  | 'delegation'
  | 'memory'
  | 'messages'
  | 'result'

/** 已合并为 `progress` 的旧面板标识，保留用于入口与持久化状态兼容。 */
export type LegacySessionPanel = 'plan' | 'goal'

export function normalizeSessionPanel(panel: SessionPanel | LegacySessionPanel): SessionPanel {
  return panel === 'plan' || panel === 'goal' ? 'progress' : panel
}

/** 「运行」标签里的两个分组：用户终端与受管后台命令。 */
export type RunSection = 'terminal' | 'background'

/** 文件预览标签的标识：`file:` + 相对项目根的路径。 */
export type FileTabId = `file:${string}`
/** 标签栏里的一项：固定面板或一个文件。 */
export type SessionTab = SessionPanel | FileTabId
export type SessionPanelView = SessionTab | 'home'

/** 打开面板时可以附带的选中项；面板据此显示对应的计划、改动集或子运行。 */
export interface SessionPanelTarget {
  readonly planId?: string
  readonly changeSetId?: string
  readonly runId?: string
  /** 改动集所属会话（历史后台会话的改动集不在主聊天会话下）。 */
  readonly changeSetSessionId?: string
  /** 对话列「在侧栏查看」打开的结构化结果。 */
  readonly structuredPayload?: StructuredPayload
}

export const fileTabId = (path: string): FileTabId => `file:${path}`
export const fileTabPath = (tab: FileTabId): string => tab.slice('file:'.length)
export const isFileTab = (tab: SessionPanelView): tab is FileTabId => tab.startsWith('file:')

/** 面板内容共享的会话上下文；新增面板时从这里取需要的字段。 */
export interface SessionPanelContext {
  readonly sessionId: string
  readonly view: SessionView | undefined
  readonly status: SessionStatus
  /** 当前标签是否可见；文件树在后台隐藏时不再重新加载。 */
  readonly active: boolean
  /** 单击文件或终端路径链接时打开预览标签，可选定位到行号。 */
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  /** 文件树重命名后同步已打开的文件标签。 */
  readonly onFileRenamed?: ((from: string, to: string) => void) | undefined
  /** 文件树删除后关闭受影响的文件标签。 */
  readonly onFileDeleted?: ((path: string) => void) | undefined
  readonly selectedPlanId: string | undefined
  readonly selectedChangeSetId: string | undefined
  /** 子 Agent 详情面板当前查看的子运行。 */
  readonly selectedRunId: string | undefined
  readonly selectedChangeSetSessionId?: string | undefined
  /** 结构化结果详情（审查 / 探索等）。 */
  readonly structuredPayload?: StructuredPayload | undefined
  readonly onSelectChangeSet?: ((changeSetId: string | undefined) => void) | undefined
  /** 打开某个面板；可附带要选中的计划、改动集或子运行。 */
  readonly onOpenPanel: (panel: SessionPanel, target?: SessionPanelTarget) => void
  /** 从面板内部请求关闭自身标签（如终端的「结束终端」按钮）。 */
  readonly onClosePanel?: ((panel: SessionPanel) => void) | undefined
  /** 当前侧栏宽度（像素），供 Git 提交图等高密度面板做窄宽自适应。 */
  readonly panelWidth?: number | undefined
  /** 当前是否处于临时拉宽状态。 */
  readonly panelExpanded?: boolean | undefined
  /** 切换临时拉宽状态（仅在右侧常驻/浮层模式下提供）。 */
  readonly onToggleExpand?: (() => void) | undefined
}

export interface SessionPanelDefinition {
  readonly id: SessionPanel
  /** 标签栏里的短名字。 */
  readonly shortLabel: string
  /** 无障碍名称与关闭按钮使用的完整名字。 */
  readonly label: string
  /** 是否在标签栏的「+」菜单里主动列出；只能从对话打开的面板设为 `false`。 */
  readonly addable: boolean
  readonly content: ComponentType<SessionPanelContext>
}

const EMPTY_PROJECTS: readonly ProjectSummary[] = []
const EMPTY_CHANGE_SETS: readonly ChangeSetSummary[] = []

function FilesPanel({
  sessionId,
  view,
  status,
  active,
  onOpenFile,
  onFileRenamed,
  onFileDeleted,
}: SessionPanelContext) {
  const projects = useSessionStore((state) => state.projects ?? EMPTY_PROJECTS)
  const sessionChangesCount = useSessionStore((state) => state.changes[sessionId]?.length ?? 0)
  const projectPath = view?.info?.projectPath
  const project = projects.find(
    (item) => item.projectId === view?.info?.projectId || item.path === projectPath,
  )
  const refreshKey = `${status}:${view?.messages.length ?? 0}:${sessionChangesCount}`
  return (
    <FileTreeBrowser
      project={project}
      variant="panel"
      active={active}
      refreshKey={refreshKey}
      {...(onOpenFile === undefined ? {} : { onOpenFile })}
      {...(onFileRenamed === undefined ? {} : { onFileRenamed })}
      {...(onFileDeleted === undefined ? {} : { onFileDeleted })}
    />
  )
}

function ChangeSetList({
  sessionId,
  view,
  onSelect,
}: {
  readonly sessionId: string
  readonly view: SessionView | undefined
  readonly onSelect: (changeSetId: string) => void
}) {
  const { t } = useTranslation('session')
  const changeSets = useSessionStore((state) => state.changeSets?.[sessionId] ?? EMPTY_CHANGE_SETS)
  const loading = useSessionStore((state) => state.changeSetsLoading?.[sessionId] === true)
  const delegations = new Map(
    (view?.delegations ?? []).flatMap((delegation) =>
      delegation.completed?.changeSetId === undefined
        ? []
        : [[delegation.completed.changeSetId, delegation] as const],
    ),
  )
  if (loading && changeSets.length === 0) {
    return (
      <p role="status" className="px-4 py-3 text-ui text-muted">
        {t('changeset.loading')}
      </p>
    )
  }
  // 列表为空且不在加载时，上层不显示这个标签页（见 hasChangeSets）。
  return (
    <ul aria-label={t('changeset.list')} className="flex flex-col gap-0.5 px-2 pb-2">
      {changeSets.map((changeSet) => {
        const delegation = delegations.get(changeSet.changeSetId)
        return (
          <li key={changeSet.changeSetId}>
            <button
              type="button"
              onClick={() => onSelect(changeSet.changeSetId)}
              className="flex w-full items-start gap-2 rounded-item px-2 py-2 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
            >
              <FileDiff aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-note font-medium text-fg2">
                    {delegation?.task ?? changeSet.changeSetId.slice(0, 8)}
                  </span>
                  <ChangeSetStatusBadge status={changeSet.status} />
                </span>
                <span className="mt-0.5 flex flex-wrap items-center gap-2 text-note text-muted">
                  <span>{t('changeset.fileCount', { count: changeSet.files })}</span>
                  <ChangeCounts added={changeSet.added} removed={changeSet.removed} />
                  {changeSet.conflicts > 0 && (
                    <span className="text-warn">
                      {t('changeset.conflictCount', { count: changeSet.conflicts })}
                    </span>
                  )}
                </span>
              </span>
              <ChevronRight aria-hidden className="mt-1 size-3.5 shrink-0 text-faint" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function DiffPanel({
  sessionId,
  view,
  selectedChangeSetId,
  selectedChangeSetSessionId,
  onSelectChangeSet,
  onOpenFile,
}: SessionPanelContext) {
  const { t } = useTranslation('session')
  const effectiveSessionId = selectedChangeSetSessionId ?? sessionId
  const changeSets = useSessionStore(
    (state) => state.changeSets?.[effectiveSessionId] ?? EMPTY_CHANGE_SETS,
  )
  const changeSetsLoading = useSessionStore(
    (state) => state.changeSetsLoading?.[effectiveSessionId] === true,
  )
  const createChangeSet = useSessionStore((state) => state.createChangeSet)
  const [creatingChangeSet, setCreatingChangeSet] = useState(false)
  const isIsolatedSession =
    view?.info !== undefined &&
    view.info.workspacePath !== '' &&
    view.info.projectPath !== '' &&
    view.info.workspacePath !== view.info.projectPath
  // 改动集在委派子运行或隔离 worktree 会话下才有；没有时不显示这层切换，直接列出文件改动。
  const hasChangeSets = changeSets.length > 0 || changeSetsLoading || isIsolatedSession
  const [diffTab, setDiffTab] = useState<'changesets' | 'files'>('files')
  const autoSwitched = useRef(false)
  const delegation =
    selectedChangeSetId === undefined
      ? undefined
      : view?.delegations.find((item) => item.completed?.changeSetId === selectedChangeSetId)
  useEffect(() => {
    autoSwitched.current = false
    setDiffTab('files')
  }, [effectiveSessionId, sessionId])
  useEffect(() => {
    if (!autoSwitched.current && changeSets.length > 0) {
      autoSwitched.current = true
      setDiffTab('changesets')
    }
  }, [changeSets.length])
  if (selectedChangeSetId !== undefined) {
    return (
      <ChangeSetReview
        sessionId={effectiveSessionId}
        changeSetId={selectedChangeSetId}
        {...(delegation === undefined ? {} : { delegation })}
        {...(onSelectChangeSet === undefined ? {} : { onBack: () => onSelectChangeSet(undefined) })}
      />
    )
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      {isIsolatedSession && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-note text-fg2">
            <GitBranch aria-hidden className="size-3.5 shrink-0 text-accent" />
            <span className="truncate">{t('changeset.worktreeBadge')}</span>
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={creatingChangeSet}
            onClick={async () => {
              setCreatingChangeSet(true)
              try {
                const changeSetId = await createChangeSet(effectiveSessionId)
                if (changeSetId !== undefined) onSelectChangeSet?.(changeSetId)
              } finally {
                setCreatingChangeSet(false)
              }
            }}
          >
            {creatingChangeSet ? t('changeset.creating') : t('changeset.createFromWorktree')}
          </Button>
        </div>
      )}
      {hasChangeSets && (
        <div className="flex shrink-0 items-center px-3 pt-1 pb-2">
          <SegmentedControl
            value={diffTab}
            label={t('changeset.view')}
            options={[
              { value: 'changesets', label: t('changeset.tab.changesets') },
              { value: 'files', label: t('changeset.tab.files') },
            ]}
            onChange={setDiffTab}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        {hasChangeSets && diffTab === 'changesets' ? (
          <div className="h-full overflow-y-auto">
            <ChangeSetList
              sessionId={effectiveSessionId}
              view={view}
              onSelect={(changeSetId) => onSelectChangeSet?.(changeSetId)}
            />
          </div>
        ) : (
          <SessionChangesPanel
            sessionId={effectiveSessionId}
            {...(onOpenFile === undefined ? {} : { onOpenFile })}
          />
        )}
      </div>
    </div>
  )
}

function BriefPanel({ sessionId }: SessionPanelContext) {
  return <SessionBriefPanel sessionId={sessionId} />
}

function TaskListSection({
  list,
  running,
}: {
  readonly list: TaskListView
  readonly running: boolean
}) {
  const { t } = useTranslation('session')
  const finished = list.items.filter(
    (item) => item.status === 'done' || item.status === 'skipped',
  ).length
  const listRunning =
    running && !list.closed && list.items.some((item) => item.status === 'in_progress')
  return (
    <section aria-label={list.title || t('taskList.progress.label')} className="px-4 pt-3 pb-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ListTodo aria-hidden className="size-3.5 shrink-0 text-muted" />
          <h3 className="truncate text-ui font-medium text-fg">
            {list.title || t('taskList.progress.label')}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {listRunning && (
            <span className="flex items-center gap-1 text-micro text-accent">
              <Spinner size={10} />
              {t('plan.progress.running')}
            </span>
          )}
          <span className="tabular text-caption text-muted">
            {t('plan.progress.count', { done: finished, total: list.items.length })}
          </span>
        </div>
      </div>
      <ol className="mt-2.5 flex flex-col gap-2">
        {list.items.map((item) => (
          <StepRow
            key={item.itemId}
            status={item.status}
            title={item.title}
            {...(item.note !== undefined ? { note: item.note } : {})}
            running={listRunning}
          />
        ))}
      </ol>
    </section>
  )
}

function UnifiedProgressPanel(context: SessionPanelContext) {
  const { t } = useTranslation('session')
  const { view, selectedPlanId, status } = context
  const hasGoal = (view?.goalOrder.length ?? 0) > 0
  const plans = view?.plans ?? []
  const plan = resolvePlanPanelPlan(plans, selectedPlanId)
  const steps = view && plan ? planProgressSteps(view, plan) : undefined
  const planRunning =
    plan !== undefined &&
    status === 'running' &&
    plan.status === 'approved' &&
    planInProgress(plan, steps ?? plan.steps)

  // 已被当前展示的计划吸收的任务列表不再重复渲染。
  const standaloneLists = (view?.taskLists ?? []).filter(
    (list) => !(plan !== undefined && list.source === 'plan' && list.planId === plan.planId),
  )
  const activeStandalone = standaloneLists.filter((list) => !list.closed)
  const latestStandalone = standaloneLists[standaloneLists.length - 1]
  const visibleLists =
    activeStandalone.length > 0
      ? activeStandalone
      : !hasGoal && plan === undefined && latestStandalone !== undefined
        ? [latestStandalone]
        : []

  if (!hasGoal && plan === undefined && visibleLists.length === 0) {
    return (
      <PanelEmpty icon={<ListTodo />} hint={t('sidePanel.emptyProgressHint')}>
        {t('sidePanel.emptyProgress')}
      </PanelEmpty>
    )
  }

  return (
    <ProgressPanel label={t('sidePanel.progress')}>
      <div className="divide-y divide-hair">
        {hasGoal && (
          <div>
            <GoalSection {...context} />
          </div>
        )}
        {plan !== undefined && (
          <div className={hasGoal ? 'pt-2' : undefined}>
            <PlanDetails
              key={plan.planId}
              plan={plan}
              {...(steps ? { steps } : {})}
              running={planRunning}
            />
          </div>
        )}
        {visibleLists.map((list) => (
          <div key={list.listId}>
            <TaskListSection list={list} running={status === 'running'} />
          </div>
        ))}
      </div>
    </ProgressPanel>
  )
}

/**
 * 面板注册表：顺序就是标签栏与「+」菜单里的顺序。
 * 子 Agent 详情等新面板追加到这里即可，不需要再改 `SessionSidePanel`。
 */
export const SESSION_PANEL_DEFINITIONS: readonly SessionPanelDefinition[] = [
  {
    id: 'files',
    shortLabel: 'sidePanel.filesShort',
    label: 'sidePanel.files',
    addable: true,
    content: FilesPanel,
  },
  {
    id: 'artifacts',
    shortLabel: 'sidePanel.artifactsShort',
    label: 'sidePanel.artifacts',
    addable: true,
    content: ArtifactsPanel,
  },
  {
    id: 'git',
    shortLabel: 'sidePanel.gitShort',
    label: 'sidePanel.git',
    addable: true,
    content: GitPanel,
  },
  {
    id: 'run',
    shortLabel: 'sidePanel.runShort',
    label: 'sidePanel.run',
    addable: true,
    content: RunPanel,
  },
  {
    id: 'progress',
    shortLabel: 'sidePanel.progressShort',
    label: 'sidePanel.progress',
    addable: true,
    content: UnifiedProgressPanel,
  },
  {
    id: 'diff',
    shortLabel: 'sidePanel.diff',
    label: 'sidePanel.diff',
    addable: false,
    content: DiffPanel,
  },
  {
    id: 'brief',
    shortLabel: 'sidePanel.briefShort',
    label: 'sidePanel.brief',
    addable: false,
    content: BriefPanel,
  },
  {
    id: 'delegation',
    shortLabel: 'sidePanel.delegationShort',
    label: 'sidePanel.delegation',
    addable: false,
    content: DelegationPanel,
  },
  {
    id: 'result',
    shortLabel: 'sidePanel.resultShort',
    label: 'sidePanel.result',
    addable: false,
    content: ResultPanel,
  },
  {
    id: 'memory',
    shortLabel: 'sidePanel.memoryShort',
    label: 'sidePanel.memory',
    addable: true,
    content: MemoryPanel,
  },
  {
    id: 'messages',
    shortLabel: 'sidePanel.messagesShort',
    label: 'sidePanel.messages',
    addable: false,
    content: MessagesPanel,
  },
]

function ResultPanel({ structuredPayload }: SessionPanelContext) {
  return <StructuredResultPanel payload={structuredPayload} />
}

export const SESSION_PANELS: readonly SessionPanel[] = SESSION_PANEL_DEFINITIONS.map(
  (item) => item.id,
)

export function SessionPanelContent({
  panel,
  ...context
}: SessionPanelContext & { readonly panel: SessionPanel }) {
  const definition = SESSION_PANEL_DEFINITIONS.find((item) => item.id === panel)
  if (!definition) return null
  const Content = definition.content
  return <Content {...context} />
}
