/**
 * 右侧工作台的面板内容与注册表。
 *
 * 每个面板是一个独立组件，只依赖 `SessionPanelContext`；新增面板（例如子 Agent 详情）时，
 * 写一个内容组件并在 `SESSION_PANEL_DEFINITIONS` 里追加一条定义即可。只有 `addable` 的面板
 * 会出现在「+」菜单；改动、概要、计划这类对话里点开的内容不主动列出来。
 */
import { ChevronRight, FileDiff, ListTodo } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { planProgressSteps, resolvePlanPanelPlan, type SessionView } from '@cairn/core'
import type { ChangeSetSummary, ProjectSummary, SessionStatus } from '@cairn/protocol'
import { BackgroundTasksPanel } from './BackgroundTasksPanel.js'
import { ArtifactsPanel } from './ArtifactsPanel.js'
import { GitGraphPanel } from './GitGraphPanel.js'
import { ChangeSetReview, ChangeSetStatusBadge } from './ChangeSetReview.js'
import { AutoFixPanel } from './AutoFixPanel.js'
import { DelegationPanel } from './DelegationPanel.js'
import { GoalPanel } from './GoalPanel.js'
import { MemoryPanel } from './MemoryPanel.js'
import { ChangeCounts } from './DiffCard.js'
import { SessionChangesPanel } from './FileChanges.js'
import { FileTreeBrowser } from './FileTreeBrowser.js'
import { PlanDetails, planInProgress } from './PlanCard.js'
import { SessionBriefPanel } from './SessionBrief.js'
import { StructuredResultPanel } from './StructuredResultPanel.js'
import type { StructuredPayload } from './StructuredReviewResult.js'
import { useSessionStore } from './store-context.js'
import { PanelEmpty, SegmentedControl } from './ui/index.js'

export type SessionPanel =
  | 'files'
  | 'artifacts'
  | 'git'
  | 'background'
  | 'diff'
  | 'brief'
  | 'plan'
  | 'goal'
  | 'delegation'
  | 'autofix'
  | 'memory'
  | 'result'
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
  /** 自动修复侧栏当前查看的修复会话与任务。 */
  readonly autoFixSessionId?: string | undefined
  readonly autoFixJobId?: string | undefined
  /** 仅监视、尚无修复任务时用于打开等待态面板。 */
  readonly autoFixWatchId?: string | undefined
  readonly autoFixRepo?: string | undefined
  readonly autoFixPrNumber?: number | undefined
  /** 改动集所属会话（自动修复会话的改动集不在主聊天会话下）。 */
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
  /** 单击文件时打开预览标签。 */
  readonly onOpenFile?: ((path: string) => void) | undefined
  /** 文件树重命名后同步已打开的文件标签。 */
  readonly onFileRenamed?: ((from: string, to: string) => void) | undefined
  /** 文件树删除后关闭受影响的文件标签。 */
  readonly onFileDeleted?: ((path: string) => void) | undefined
  readonly selectedPlanId: string | undefined
  readonly selectedChangeSetId: string | undefined
  /** 子 Agent 详情面板当前查看的子运行。 */
  readonly selectedRunId: string | undefined
  readonly selectedAutoFixSessionId?: string | undefined
  readonly selectedAutoFixJobId?: string | undefined
  readonly selectedAutoFixWatchId?: string | undefined
  readonly selectedAutoFixRepo?: string | undefined
  readonly selectedAutoFixPrNumber?: number | undefined
  readonly selectedChangeSetSessionId?: string | undefined
  /** 结构化结果详情（审查 / 探索等）。 */
  readonly structuredPayload?: StructuredPayload | undefined
  readonly onSelectChangeSet?: ((changeSetId: string | undefined) => void) | undefined
  /** 打开某个面板；可附带要选中的计划、改动集或子运行。 */
  readonly onOpenPanel: (panel: SessionPanel, target?: SessionPanelTarget) => void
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
  view,
  active,
  onOpenFile,
  onFileRenamed,
  onFileDeleted,
}: SessionPanelContext) {
  const projects = useSessionStore((state) => state.projects ?? EMPTY_PROJECTS)
  const projectPath = view?.info?.projectPath
  const project = projects.find((item) => item.path === projectPath)
  return (
    <FileTreeBrowser
      project={project}
      variant="panel"
      active={active}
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
  // 改动集只在委派子运行后才有；没有时不显示这层切换，直接列出文件改动。
  const hasChangeSets = changeSets.length > 0 || changeSetsLoading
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

function PlanPanel({ view, selectedPlanId, status }: SessionPanelContext) {
  const { t } = useTranslation('session')
  const plans = view?.plans ?? []
  const plan = resolvePlanPanelPlan(plans, selectedPlanId)
  const steps = view && plan ? planProgressSteps(view, plan) : undefined
  const running =
    plan !== undefined &&
    status === 'running' &&
    plan.status === 'approved' &&
    planInProgress(plan, steps ?? plan.steps)
  return (
    <div className="h-full overflow-y-auto">
      {plan ? (
        <PlanDetails
          key={plan.planId}
          plan={plan}
          {...(steps ? { steps } : {})}
          running={running}
        />
      ) : (
        <PanelEmpty icon={<ListTodo />}>{t('sidePanel.emptyPlan')}</PanelEmpty>
      )}
    </div>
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
    content: GitGraphPanel,
  },
  {
    id: 'background',
    shortLabel: 'sidePanel.backgroundShort',
    label: 'sidePanel.background',
    addable: true,
    content: BackgroundTasksPanel,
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
    id: 'plan',
    shortLabel: 'sidePanel.plan',
    label: 'sidePanel.plan',
    addable: false,
    content: PlanPanel,
  },
  {
    id: 'goal',
    shortLabel: 'sidePanel.goalShort',
    label: 'sidePanel.goal',
    addable: false,
    content: GoalPanel,
  },
  {
    id: 'delegation',
    shortLabel: 'sidePanel.delegationShort',
    label: 'sidePanel.delegation',
    addable: false,
    content: DelegationPanel,
  },
  {
    id: 'autofix',
    shortLabel: 'sidePanel.autofixShort',
    label: 'sidePanel.autofix',
    addable: false,
    content: AutoFixPanel,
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
