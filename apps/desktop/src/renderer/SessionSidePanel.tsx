/**
 * 右侧会话信息栏：只负责标签栏、宽度与浮层行为；每个面板的内容都在 `SessionPanels.tsx`。
 *
 * 首页是一排紧凑入口，点卡片在标签栏打开完整页面。面板注册表集中管理标签与「+」菜单，
 * 「+」菜单只列 `addable` 的固定入口；改动、计划等从对话里打开。
 *
 * 视觉上它是对话纸面的延伸：和对话同一底色，只用一条发丝线分开，标签是一排安静的胶囊，
 * 不再有单独的标题栏和底色。常驻时由顶栏按钮开合，所以只在浮层模式下显示关闭按钮。
 */
import { House, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import {
  isArtifactVirtualPath,
  stripArtifactVirtualPrefix,
  type SessionStatus,
} from '@cairn/protocol'
import { ArtifactViewer } from './ArtifactViewer.js'
import type { FileDiffMode } from './file-changes.js'
import { FileTypeIcon } from './file-icons.js'
import { FileViewer } from './FileViewer.js'
import { ResizeHandle, useResizableWidth } from './layout/resize.js'
import { lastSegment } from './paths.js'
import { SessionHome } from './SessionHome.js'
import { unreadMessageCount } from './session-store/messages-slice.js'
import { useSessionStore } from './store-context.js'
import {
  fileTabId,
  fileTabPath,
  isFileTab,
  SESSION_PANEL_DEFINITIONS,
  SessionPanelContent,
  type SessionPanel,
  type SessionPanelTarget,
  type SessionPanelView,
  type SessionTab,
} from './SessionPanels.js'
import type { StructuredPayload } from './StructuredReviewResult.js'
import { useGitWorkingStatus } from './use-git-working-status.js'
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
} from './ui/index.js'

const HOME_TAB_ID = 'home' as const

export {
  fileTabId,
  fileTabPath,
  isFileTab,
  normalizeSessionPanel,
  SESSION_PANELS,
  type FileTabId,
  type LegacySessionPanel,
  type RunSection,
  type SessionPanel,
  type SessionPanelTarget,
  type SessionPanelView,
  type SessionTab,
} from './SessionPanels.js'

export function SessionSidePanel({
  sessionId,
  view,
  status,
  panel,
  selectedPlanId,
  selectedChangeSetId,
  selectedRunId,
  selectedChangeSetSessionId,
  structuredPayload,
  onSelectChangeSet,
  onOpenPanel,
  onActivateTab,
  onOpenFile,
  onFileRenamed,
  onFileDeleted,
  fileLines = {},
  fileModes = {},
  onFileModeChange,
  onHome,
  tabs,
  onCloseTab,
  open = true,
  placement = 'side',
  docked = false,
  onClose,
}: {
  readonly sessionId: string
  readonly view: SessionView | undefined
  readonly status: SessionStatus
  readonly panel: SessionPanelView
  readonly selectedPlanId: string | undefined
  /** 从委派卡片或活动中心打开的改动集。 */
  readonly selectedChangeSetId?: string | undefined
  /** 子 Agent 详情面板当前查看的子运行。 */
  readonly selectedRunId?: string | undefined
  readonly selectedChangeSetSessionId?: string | undefined
  /** 对话列打开的结构化结果详情。 */
  readonly structuredPayload?: StructuredPayload | undefined
  readonly onSelectChangeSet?: ((changeSetId: string | undefined) => void) | undefined
  /** 打开或切换到某个面板；首页卡片和「+」菜单使用，会回到该面板的概览状态。 */
  readonly onOpenPanel: (panel: SessionPanel, target?: SessionPanelTarget) => void
  /** 点击已打开的标签；保留当前选中项，不重置概览状态。 */
  readonly onActivateTab: (tab: SessionTab) => void
  /** 文件树或终端输出里点击文件路径：追加或激活一个文件标签，可选定位行号。 */
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  /** 文件树重命名后同步已打开的文件标签。 */
  readonly onFileRenamed?: ((from: string, to: string) => void) | undefined
  /** 文件树删除后关闭受影响的文件标签。 */
  readonly onFileDeleted?: ((path: string) => void) | undefined
  /** 从消息里的路径打开文件时要定位的行号，按路径记录。 */
  readonly fileLines?: Readonly<Record<string, number>> | undefined
  /** 用户显式选择的文件视图；缺省时按文件是否有改动自动决定。 */
  readonly fileModes?: Readonly<Record<string, FileDiffMode>> | undefined
  readonly onFileModeChange?: ((path: string, mode: FileDiffMode) => void) | undefined
  readonly onHome: () => void
  /** 已打开的标签；标签栏按这个顺序显示。 */
  readonly tabs: readonly SessionTab[]
  readonly onCloseTab: (tab: SessionTab) => void
  /** 由顶栏按钮控制；窄窗口为浮层，宽窗口占用布局宽度。 */
  readonly open?: boolean
  /** 叠层布局把工作台放在对话下方；`side` 保持原有的右侧浮层/侧栏。 */
  readonly placement?: 'side' | 'bottom'
  /** 宽屏时占用布局宽度；窄屏时作为右侧浮层。 */
  readonly docked?: boolean
  readonly onClose?: () => void
}) {
  const { t } = useTranslation('session')
  const bottom = placement === 'bottom'
  const projectId = view?.info?.projectId
  const { status: gitWorkingStatus } = useGitWorkingStatus(projectId, {
    enabled: open && projectId !== undefined,
    refreshKey: `${status}:${view?.messages.length ?? 0}`,
    sessionId,
  })
  const gitWorkingCount = gitWorkingStatus?.isRepo ? gitWorkingStatus.files.length : 0
  const messages = useSessionStore((state) => state.messages)
  const listMessages = useSessionStore((state) => state.listMessages)
  const unreadMessages = unreadMessageCount(messages, sessionId)
  useEffect(() => {
    if (listMessages !== undefined) void listMessages(sessionId)
  }, [listMessages, sessionId])
  const addablePanels = SESSION_PANEL_DEFINITIONS.filter((item) => item.addable)
  const availablePanels = addablePanels.filter(({ id }) => !tabs.includes(id))
  const panelRef = useRef<HTMLElement>(null)
  const tablistRef = useRef<HTMLDivElement>(null)
  const tabScrollRef = useRef<HTMLDivElement>(null)
  const [tabOverflow, setTabOverflow] = useState({ start: false, end: false })
  const tabRefs = useRef(new Map<string, HTMLButtonElement>())
  const closingTab = useRef(false)
  /** 从首页卡片打开的页面：卡片随即消失，焦点交给新标签。 */
  const pendingPanelFocus = useRef<SessionPanelView | null>(null)
  // Esc 关闭浮层时调用最新的 onClose，又不让它的身份变化重建焦点循环。
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])
  const { width, dragging, handleProps } = useResizableWidth({
    storageKey: 'cairn.sessionPanelWidth',
    // 改动审阅需要看清路径与 diff；默认略宽，仍可拖到更窄。
    initial: 420,
    min: 340,
    max: 720,
    edge: 'left',
  })
  const [expanded, setExpanded] = useState(false)
  const effectiveWidth = !bottom && expanded ? 720 : width
  const panelWidth = bottom ? 720 : effectiveWidth
  const toggleExpand = bottom ? undefined : () => setExpanded((current) => !current)
  // 拉宽按钮只在 Git 面板里：切换标签或收起侧栏时复位，避免停留在宽版却没有收起入口。
  useEffect(() => {
    setExpanded(false)
  }, [panel, open])
  // 浮层模式是模态的：把焦点收进面板，Tab 在面板内循环，关闭后还给原控件。
  useEffect(() => {
    if (!open || docked) return
    const panel = panelRef.current
    if (!panel) return
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const focusable = () =>
      [
        ...panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((element) => element.tabIndex >= 0 && element.getAttribute('aria-hidden') !== 'true')
    focusable()[0]?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      // 浮层是模态的，Esc 收起；正在输入或已有内层浮层处理时让给它。
      if (event.key === 'Escape') {
        const close = closeRef.current
        if (close === undefined || event.defaultPrevented) return
        const target = event.target
        if (
          target instanceof HTMLElement &&
          target.closest('input, textarea, select, [contenteditable="true"]') !== null
        )
          return
        event.preventDefault()
        close()
        return
      }
      if (event.key !== 'Tab') return
      if (
        document.querySelector(
          '[role="menu"], [role="listbox"], [role="dialog"]:not([data-side-panel-dialog]):not([aria-hidden="true"])',
        )
      )
        return
      const items = focusable()
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const index = items.indexOf(document.activeElement as HTMLElement)
      const next = event.shiftKey
        ? index <= 0
          ? items.length - 1
          : index - 1
        : index === items.length - 1
          ? 0
          : index + 1
      event.preventDefault()
      items[next]?.focus()
    }
    panel.addEventListener('keydown', onKeyDown)
    return () => {
      panel.removeEventListener('keydown', onKeyDown)
      previous?.focus()
    }
  }, [docked, open])
  // 文件标签追加在末尾时，把当前标签带进可见区域。
  useEffect(() => {
    const node = tabRefs.current.get(panel)
    // 滚动整个标签（连同关闭按钮），只滚动文字按钮会把关闭按钮留在可视区外。
    const target = node?.closest<HTMLElement>('[data-session-tab-wrapper]') ?? node
    if (typeof target?.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [panel, tabs.length])
  // 标签太多时横向滚动；两侧的渐隐提示还有没看到的标签，首页按钮始终留在最左边。
  useEffect(() => {
    const scroller = tabScrollRef.current
    if (!scroller) return
    const update = () => {
      const start = scroller.scrollLeft > 1
      const end = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1
      setTabOverflow((current) =>
        current.start === start && current.end === end ? current : { start, end },
      )
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    observer?.observe(scroller)
    scroller.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      scroller.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [tabs.length])
  // 关闭标签后，把焦点交给父组件新选中的标签；关掉最后一个时回到首页。
  useEffect(() => {
    if (!closingTab.current) return
    closingTab.current = false
    const target = tabRefs.current.get(panel) ?? tabRefs.current.get('home')
    target?.focus()
  }, [panel, tabs])
  // 从首页卡片打开的页面会顶掉卡片，把焦点交给刚打开的标签。
  useEffect(() => {
    if (pendingPanelFocus.current !== panel) return
    pendingPanelFocus.current = null
    tabRefs.current.get(panel)?.focus()
  }, [panel])
  // 标签栏按 WAI-ARIA 的 tabs 模式走：← / → 在标签间移动并选中，Home / End 跳到两端。
  const onTablistKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const buttons = [
      ...(tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []),
    ]
    if (buttons.length === 0) return
    event.preventDefault()
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const selected = buttons.findIndex((button) => button.getAttribute('aria-selected') === 'true')
    const from = current === -1 ? Math.max(selected, 0) : current
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : event.key === 'ArrowLeft'
            ? (from - 1 + buttons.length) % buttons.length
            : (from + 1) % buttons.length
    const target = buttons[next]
    target?.focus()
    const tab = target?.dataset.tab
    if (tab === HOME_TAB_ID) onHome()
    else if (tab !== undefined) onActivateTab(tab as SessionTab)
  }
  const closeTab = (id: SessionTab) => {
    // 只有关闭动作来自面板内部时才把焦点交给新选中的标签；中键关闭时焦点可能还在对话里。
    const active = document.activeElement
    closingTab.current =
      active instanceof HTMLElement && panelRef.current?.contains(active) === true
    onCloseTab(id)
  }
  const openFromHome = (target: SessionPanel) => {
    pendingPanelFocus.current = target
    onOpenPanel(target)
  }
  // 点开文件后文件树被藏起来，焦点交给对应的文件标签。
  const openFile = (path: string) => {
    pendingPanelFocus.current = fileTabId(path)
    onOpenFile?.(path)
  }
  return (
    <aside
      ref={panelRef}
      id="session-side-panel"
      role={docked ? 'complementary' : 'dialog'}
      aria-label={t('sidePanel.label')}
      aria-modal={docked ? undefined : true}
      aria-hidden={!open}
      inert={!open}
      data-side-panel-dialog={docked ? undefined : ''}
      style={bottom ? undefined : { width: open ? effectiveWidth : 0 }}
      className={cn(
        'flex shrink-0 flex-col bg-paper',
        bottom
          ? 'relative h-full min-h-0 w-full overflow-hidden border-t-hairline border-hair'
          : cn(
              docked
                ? 'relative z-auto border-l-hairline border-hair'
                : 'absolute inset-y-0 right-0 z-20 max-w-full shadow-3',
              !dragging &&
                'transition-[width,transform,opacity] duration-200 ease-out motion-reduce:transition-none',
              open
                ? 'translate-x-0 opacity-100'
                : 'pointer-events-none translate-x-full overflow-hidden opacity-0',
            ),
      )}
    >
      {open && !bottom && <ResizeHandle label={t('sidePanel.resize')} {...handleProps} />}
      <div
        style={bottom ? undefined : { width: effectiveWidth }}
        className={cn(
          'flex h-full max-w-full shrink-0 flex-col overflow-hidden',
          bottom && 'w-full',
        )}
      >
        <div className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-2">
          <div
            ref={tablistRef}
            role="tablist"
            aria-label={t('sidePanel.tabs')}
            onKeyDown={onTablistKeyDown}
            className="relative flex min-w-0 flex-1 items-center gap-1"
          >
            <button
              ref={(node) => {
                if (node) tabRefs.current.set('home', node)
                else tabRefs.current.delete('home')
              }}
              type="button"
              role="tab"
              data-tab="home"
              aria-label={t('sidePanel.home')}
              aria-selected={panel === 'home'}
              tabIndex={panel === 'home' ? 0 : -1}
              onClick={onHome}
              className={cn(
                'grid size-7 shrink-0 place-items-center rounded-item outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent',
                panel === 'home' ? 'bg-sunk text-fg' : 'text-muted hover:bg-hover hover:text-fg2',
              )}
            >
              <House aria-hidden className="size-3.5" />
            </button>
            <div
              ref={tabScrollRef}
              data-session-tabs-scroll=""
              className="flex min-w-0 flex-1 scroll-px-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {tabs.map((id) => {
                const definition = SESSION_PANEL_DEFINITIONS.find((item) => item.id === id)
                const filePath = isFileTab(id) ? fileTabPath(id) : undefined
                const name =
                  filePath === undefined ? t(definition?.label ?? '') : lastSegment(filePath)
                const short =
                  filePath === undefined ? t(definition?.shortLabel ?? '') : lastSegment(filePath)
                const ariaLabel = filePath ?? name
                const closeLabel = t('sidePanel.closeTab', { name })
                const selected = panel === id
                return (
                  <div
                    key={id}
                    data-session-tab-wrapper={id}
                    // 和桌面浏览器的标签一样，鼠标中键直接关闭，不切换过去。
                    onAuxClick={(event) => {
                      if (event.button !== 1) return
                      event.preventDefault()
                      closeTab(id)
                    }}
                    onMouseDown={(event) => {
                      // 中键按下会触发自动滚动，拦截掉。
                      if (event.button === 1) event.preventDefault()
                    }}
                    className={cn(
                      'group/tab flex h-7 min-w-0 shrink-0 items-center rounded-item transition-colors',
                      selected ? 'bg-sunk text-fg' : 'text-muted hover:bg-hover hover:text-fg2',
                    )}
                  >
                    <button
                      ref={(node) => {
                        if (node) tabRefs.current.set(id, node)
                        else tabRefs.current.delete(id)
                      }}
                      type="button"
                      role="tab"
                      data-tab={id}
                      aria-label={ariaLabel}
                      title={filePath}
                      aria-selected={selected}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => onActivateTab(id)}
                      className={cn(
                        'flex h-7 min-w-0 items-center gap-1 rounded-item pr-1 pl-2.5 text-note outline-none focus-visible:ring-1 focus-visible:ring-accent',
                        selected && 'font-medium',
                      )}
                    >
                      {filePath !== undefined && <FileTypeIcon name={lastSegment(filePath)} />}
                      <span className="max-w-[72px] truncate">{short}</span>
                      {id === 'git' && gitWorkingCount > 0 && (
                        <span
                          aria-hidden
                          className="rounded-full bg-warn-soft px-1.5 font-mono text-micro font-medium text-warn tabular-nums"
                        >
                          {gitWorkingCount}
                        </span>
                      )}
                      {id === 'messages' && unreadMessages > 0 && (
                        <span
                          aria-hidden
                          data-unread-count={unreadMessages}
                          className="rounded-full bg-accent-soft px-1.5 font-mono text-micro font-medium text-accent tabular-nums"
                        >
                          {unreadMessages}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={closeLabel}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => closeTab(id)}
                      className={cn(
                        'mr-1 grid size-4 shrink-0 place-items-center rounded-xs text-faint outline-none transition-opacity hover:bg-press hover:text-fg focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-accent',
                        selected ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100',
                      )}
                    >
                      <X aria-hidden className="size-3" />
                    </button>
                  </div>
                )
              })}
            </div>
            {tabOverflow.start && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0.5 left-8 w-7 bg-[linear-gradient(to_right,var(--paper)_0,var(--paper)_30%,transparent_100%)]"
              />
            )}
            {tabOverflow.end && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0.5 right-0 w-7 bg-[linear-gradient(to_left,var(--paper)_0,var(--paper)_30%,transparent_100%)]"
              />
            )}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={availablePanels.length === 0}>
              <IconButton
                label={t('sidePanel.addTab')}
                size="icon-sm"
                disabled={availablePanels.length === 0}
              >
                <Plus />
              </IconButton>
            </DropdownMenuTrigger>
            {availablePanels.length > 0 && (
              <DropdownMenuContent align="start" className="min-w-[140px]">
                {availablePanels.map(({ id, shortLabel }) => (
                  <DropdownMenuItem key={id} onSelect={() => onOpenPanel(id)}>
                    {t(shortLabel)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            )}
          </DropdownMenu>
          {onClose && !docked && (
            <IconButton label={t('sidePanel.close')} size="icon-sm" onClick={onClose}>
              <X />
            </IconButton>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {panel === 'home' && (
            <SessionHome
              view={view}
              sessionId={sessionId}
              onOpenFiles={() => openFromHome('files')}
              onOpenArtifacts={() => openFromHome('artifacts')}
              onOpenGit={() => openFromHome('git')}
              onOpenRun={() => openFromHome('run')}
            />
          )}
          {panel !== 'home' && !isFileTab(panel) && panel !== 'files' && panel !== 'run' && (
            <SessionPanelContent
              panel={panel}
              sessionId={sessionId}
              view={view}
              status={status}
              active
              panelWidth={panelWidth}
              panelExpanded={expanded}
              {...(toggleExpand === undefined ? {} : { onToggleExpand: toggleExpand })}
              {...(onOpenFile === undefined ? {} : { onOpenFile: openFile })}
              {...(onFileRenamed === undefined ? {} : { onFileRenamed })}
              {...(onFileDeleted === undefined ? {} : { onFileDeleted })}
              selectedPlanId={selectedPlanId}
              selectedChangeSetId={selectedChangeSetId}
              selectedRunId={selectedRunId}
              selectedChangeSetSessionId={selectedChangeSetSessionId}
              structuredPayload={structuredPayload}
              onOpenPanel={onOpenPanel}
              {...(onSelectChangeSet === undefined ? {} : { onSelectChangeSet })}
            />
          )}
          {panel !== 'home' &&
            isFileTab(panel) &&
            (isArtifactVirtualPath(fileTabPath(panel)) ? (
              <ArtifactViewer
                sessionId={sessionId}
                path={stripArtifactVirtualPrefix(fileTabPath(panel)) ?? ''}
                view={view}
              />
            ) : (
              <FileViewer
                path={fileTabPath(panel)}
                view={view}
                sessionId={sessionId}
                {...(fileLines[fileTabPath(panel)] !== undefined
                  ? { line: fileLines[fileTabPath(panel)] }
                  : {})}
                {...(fileModes[fileTabPath(panel)] !== undefined
                  ? { mode: fileModes[fileTabPath(panel)] }
                  : {})}
                {...(onFileModeChange === undefined ? {} : { onModeChange: onFileModeChange })}
                onOpenChangeSet={(changeSetId) => onOpenPanel('diff', { changeSetId })}
              />
            ))}
          {tabs.includes('files') && (
            <div hidden={panel !== 'files'} className="h-full min-h-0">
              <SessionPanelContent
                panel="files"
                sessionId={sessionId}
                view={view}
                status={status}
                active={panel === 'files'}
                {...(onOpenFile === undefined ? {} : { onOpenFile: openFile })}
                {...(onFileRenamed === undefined ? {} : { onFileRenamed })}
                {...(onFileDeleted === undefined ? {} : { onFileDeleted })}
                selectedPlanId={selectedPlanId}
                selectedChangeSetId={selectedChangeSetId}
                selectedRunId={selectedRunId}
                selectedChangeSetSessionId={selectedChangeSetSessionId}
                structuredPayload={structuredPayload}
                onOpenPanel={onOpenPanel}
                {...(onSelectChangeSet === undefined ? {} : { onSelectChangeSet })}
              />
            </div>
          )}
          {tabs.includes('run') && (
            <div hidden={panel !== 'run'} className="h-full min-h-0">
              <SessionPanelContent
                panel="run"
                sessionId={sessionId}
                view={view}
                status={status}
                active={open && panel === 'run'}
                selectedPlanId={selectedPlanId}
                selectedChangeSetId={selectedChangeSetId}
                selectedRunId={selectedRunId}
                selectedChangeSetSessionId={selectedChangeSetSessionId}
                structuredPayload={structuredPayload}
                onOpenPanel={onOpenPanel}
                onClosePanel={() => closeTab('run')}
                {...(onSelectChangeSet === undefined ? {} : { onSelectChangeSet })}
              />
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}
