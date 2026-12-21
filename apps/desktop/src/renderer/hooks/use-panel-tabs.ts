/**
 * 会话工作台的标签与选中项状态机（从 `ChatPanel.tsx` 抽出，行为不变）。
 *
 * 负责：打开/激活/关闭标签、文件视图与行号、计划/改动集/委派/结构化结果的选中项，
 * 以及会话切换与初始改动集入口带来的重置。副作用只有面板偏好与终端关闭。
 */
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { SessionView } from '@cairn/core'
import { proposedPlan } from '@cairn/core'
import { pickDelegationRunId } from '../DelegationPanel.js'
import { type FileDiffMode, type FileOpenOrigin } from '../file-changes.js'
import type { StructuredPayload } from '../StructuredReviewResult.js'
import {
  fileTabId,
  fileTabPath,
  isFileTab,
  normalizeSessionPanel,
  type LegacySessionPanel,
  type SessionPanel,
  type SessionPanelTarget,
  type SessionPanelView,
  type SessionTab,
} from '../SessionSidePanel.js'
import { closeSessionTerminal } from '../TerminalPanel.js'

export interface PanelTabsOptions {
  readonly view: SessionView | undefined
  readonly sessionId: string | undefined
  /** 工作台是否打开；状态机只负责切换它，不决定它。 */
  readonly setPanelPreference: Dispatch<SetStateAction<boolean | undefined>>
  /** 宽屏常驻；切换断点时恢复默认（窄屏收起）。 */
  readonly docked: boolean
  /** 从活动中心等入口直接打开的改动集。 */
  readonly initialChangeSetId?: string | undefined
  readonly initialChangeSetSessionId?: string | undefined
  readonly onInitialChangeSetOpened?: (() => void) | undefined
}

export function usePanelTabs({
  view,
  sessionId,
  setPanelPreference,
  docked,
  initialChangeSetId,
  initialChangeSetSessionId,
  onInitialChangeSetOpened,
}: PanelTabsOptions) {
  const [panel, setPanelState] = useState<SessionPanelView>('home')
  /** 右侧已打开的标签；空数组表示只看首页。 */
  const [tabs, setTabs] = useState<readonly SessionTab[]>([])
  const [selectedPlanId, setSelectedPlanId] = useState<string | undefined>()
  const [structuredPayload, setStructuredPayload] = useState<StructuredPayload | undefined>()
  const [selectedChangeSetId, setSelectedChangeSetId] = useState<string | undefined>()
  /** 子 Agent 详情面板当前查看的子运行。 */
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>()
  const [selectedChangeSetSessionId, setSelectedChangeSetSessionId] = useState<string | undefined>()
  /** 从消息里的路径打开文件时要定位的行号；按路径记住，换标签时仍生效。 */
  const [fileLines, setFileLines] = useState<Readonly<Record<string, number>>>({})
  /** 用户显式选择的文件视图；缺省时由文件是否有改动自动决定。 */
  const [fileModes, setFileModes] = useState<Readonly<Record<string, FileDiffMode>>>({})
  /** 从改动列表打开的文件标签：显示记录下来的改动，不因当前分支没有该文件改去预览。 */
  const [fileOrigins, setFileOrigins] = useState<Readonly<Record<string, FileOpenOrigin>>>({})

  /** 点击已打开标签：只切换，不重置当前选中项。 */
  const activateTab = useCallback((next: SessionTab) => {
    setTabs((current) => (current.includes(next) ? current : [...current, next]))
    setPanelState(next)
  }, [])

  /** 从首页、对话卡片或「+」菜单打开：必要时补标签，并回到该面板的概览状态。 */
  const openPanel = useCallback(
    (next: SessionPanel | LegacySessionPanel, target?: SessionPanelTarget) => {
      const normalized = normalizeSessionPanel(next)
      if (normalized === 'diff') {
        setSelectedChangeSetId(target?.changeSetId)
        setSelectedChangeSetSessionId(target?.changeSetSessionId)
      }
      if (normalized === 'progress' && target?.planId !== undefined) {
        setSelectedPlanId(target.planId)
      }
      if (normalized === 'delegation') {
        // `/delegation` 不带 runId：有委派时自动选中当前/最近一条，避免空白「未选择」。
        const delegations = view?.delegations
        setSelectedRunId((current) => pickDelegationRunId(delegations, target?.runId ?? current))
      }
      if (normalized === 'result') setStructuredPayload(target?.structuredPayload)
      activateTab(normalized)
      setPanelPreference(true)
    },
    [activateTab, setPanelPreference, view?.delegations],
  )

  const openStructuredDetail = useCallback(
    (payload: StructuredPayload) => {
      openPanel('result', { structuredPayload: payload })
    },
    [openPanel],
  )

  /** 单击文件：追加标签；已经打开时只激活。带行号时打开后定位到那一行。 */
  const openFile = useCallback(
    (path: string, line?: number) => {
      activateTab(fileTabId(path))
      setPanelPreference(true)
      setFileLines((current) => {
        const next = { ...current }
        if (line === undefined) delete next[path]
        else next[path] = line
        return next
      })
      // 带行号的打开是“去看这一行”，保持预览；普通打开回到自动判断。
      setFileModes((current) => {
        const next = { ...current }
        if (line === undefined) delete next[path]
        else next[path] = 'preview'
        return next
      })
      // 从文件树或其他入口打开当前文件：不再沿用改动列表的来源。
      setFileOrigins((current) => {
        if (current[path] === undefined) return current
        const next = { ...current }
        delete next[path]
        return next
      })
    },
    [activateTab, setPanelPreference],
  )

  /** 从改动列表打开文件：标记来源为改动并回到自动视图，默认显示记录下来的 diff。 */
  const openChangeFile = useCallback(
    (path: string) => {
      activateTab(fileTabId(path))
      setPanelPreference(true)
      setFileLines((current) => {
        if (current[path] === undefined) return current
        const next = { ...current }
        delete next[path]
        return next
      })
      setFileModes((current) => {
        if (current[path] === undefined) return current
        const next = { ...current }
        delete next[path]
        return next
      })
      setFileOrigins((current) =>
        current[path] === 'changes' ? current : { ...current, [path]: 'changes' },
      )
    },
    [activateTab, setPanelPreference],
  )

  /** 用户在文件标签里显式切换视图。 */
  const setFileMode = useCallback((path: string, mode: FileDiffMode) => {
    setFileModes((current) => ({ ...current, [path]: mode }))
  }, [])

  /** 重命名：同步这个文件及子路径下已打开的标签。 */
  const renameFileTabs = useCallback(
    (from: string, to: string) => {
      const mapped = tabs.map((tab) => {
        if (!isFileTab(tab)) return tab
        const path = fileTabPath(tab)
        if (path !== from && !path.startsWith(`${from}/`)) return tab
        return fileTabId(`${to}${path.slice(from.length)}`)
      })
      const next = [...new Set(mapped)]
      setTabs(next)
      setFileLines((current) => {
        const lines: Record<string, number> = {}
        for (const [path, line] of Object.entries(current)) {
          if (path !== from && !path.startsWith(`${from}/`)) lines[path] = line
          else lines[`${to}${path.slice(from.length)}`] = line
        }
        return lines
      })
      setFileModes((current) => {
        const modes: Record<string, FileDiffMode> = {}
        for (const [path, mode] of Object.entries(current)) {
          if (path !== from && !path.startsWith(`${from}/`)) modes[path] = mode
          else modes[`${to}${path.slice(from.length)}`] = mode
        }
        return modes
      })
      setFileOrigins((current) => {
        const origins: Record<string, FileOpenOrigin> = {}
        for (const [path, origin] of Object.entries(current)) {
          if (path !== from && !path.startsWith(`${from}/`)) origins[path] = origin
          else origins[`${to}${path.slice(from.length)}`] = origin
        }
        return origins
      })
      setPanelState((current) => {
        if (!isFileTab(current)) return current
        const path = fileTabPath(current)
        if (path !== from && !path.startsWith(`${from}/`)) return current
        return fileTabId(`${to}${path.slice(from.length)}`)
      })
    },
    [tabs],
  )

  /** 删除：关闭这个文件或目录下已打开的标签。 */
  const deleteFileTabs = useCallback(
    (path: string) => {
      const matches = (tab: SessionTab) =>
        isFileTab(tab) && (fileTabPath(tab) === path || fileTabPath(tab).startsWith(`${path}/`))
      const index = tabs.findIndex((tab) => tab === panel)
      const next = tabs.filter((tab) => !matches(tab))
      setTabs(next)
      setFileLines((current) => {
        const lines: Record<string, number> = {}
        for (const [key, line] of Object.entries(current)) {
          if (key !== path && !key.startsWith(`${path}/`)) lines[key] = line
        }
        return lines
      })
      setFileModes((current) => {
        const modes: Record<string, FileDiffMode> = {}
        for (const [key, mode] of Object.entries(current)) {
          if (key !== path && !key.startsWith(`${path}/`)) modes[key] = mode
        }
        return modes
      })
      setFileOrigins((current) => {
        const origins: Record<string, FileOpenOrigin> = {}
        for (const [key, origin] of Object.entries(current)) {
          if (key !== path && !key.startsWith(`${path}/`)) origins[key] = origin
        }
        return origins
      })
      if (isFileTab(panel) && matches(panel)) {
        setPanelState(next[Math.min(Math.max(index, 0), next.length - 1)] ?? 'home')
      }
    },
    [panel, tabs],
  )

  const closeTab = (id: SessionTab) => {
    if (id === 'run' && sessionId !== undefined) {
      closeSessionTerminal(sessionId)
    }
    const remaining = tabs.filter((item) => item !== id)
    if (remaining.length === 0) {
      // 关掉最后一个标签回到首页，工作台本身保持打开。
      setTabs([])
      setPanelState('home')
      return
    }
    setTabs(remaining)
    if (panel === id) {
      const index = tabs.indexOf(id)
      setPanelState(remaining[Math.min(index, remaining.length - 1)]!)
    }
  }

  useEffect(() => {
    if (!view || panel !== 'progress' || selectedPlanId === undefined) return
    const selected = view.plans.find((plan) => plan.planId === selectedPlanId)
    const pending = proposedPlan(view)
    if (
      selected?.status === 'rejected' &&
      pending !== undefined &&
      pending.planId !== selectedPlanId
    ) {
      setSelectedPlanId(pending.planId)
    }
  }, [view, panel, selectedPlanId])

  useEffect(() => {
    setSelectedPlanId(undefined)
    setSelectedChangeSetId(undefined)
    setSelectedRunId(undefined)
    setSelectedChangeSetSessionId(undefined)
    setStructuredPayload(undefined)
    setFileModes({})
    setFileOrigins({})
    setTabs([])
    setPanelState('home')
    // 窄屏浮层打开时主聊天区是 inert；切会话后旧浮层没有意义，恢复成窄屏默认收起
    // （宽屏 docked 仍由 `panelPreference ?? docked` 保持常驻）。
    setPanelPreference(undefined)
  }, [sessionId, setPanelPreference])

  // 跨断点时恢复默认：宽屏常驻，窄屏收起，避免缩窗后浮层突然盖住对话。
  // 必须排在「初始改动集入口」之前：后者会把工作台打开，不能被这里的重置盖掉。
  useEffect(() => {
    setPanelPreference(undefined)
  }, [docked, setPanelPreference])

  useEffect(() => {
    if (initialChangeSetId === undefined) return
    if (initialChangeSetSessionId !== undefined && initialChangeSetSessionId !== sessionId) return
    openPanel('diff', { changeSetId: initialChangeSetId })
    onInitialChangeSetOpened?.()
  }, [
    initialChangeSetId,
    initialChangeSetSessionId,
    onInitialChangeSetOpened,
    openPanel,
    sessionId,
  ])

  return {
    panel,
    setPanelState,
    tabs,
    selectedPlanId,
    structuredPayload,
    selectedChangeSetId,
    setSelectedChangeSetId,
    selectedRunId,
    selectedChangeSetSessionId,
    fileLines,
    fileModes,
    fileOrigins,
    activateTab,
    openPanel,
    openStructuredDetail,
    openFile,
    openChangeFile,
    setFileMode,
    renameFileTabs,
    deleteFileTabs,
    closeTab,
  } as const
}
