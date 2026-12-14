/**
 * 右侧工作台「Git」面板容器（ADR-0060）：
 * - 统一承载「改动（工作区未提交文件）」与「提交图（分支历史轨道）」两种只读视图；
 * - 工作区存在未提交文件时默认落在「改动」视图（点击文件直开 `FileViewer` Diff），工作区干净时落在「提交图」；
 *   用户手动切换后保持当前选择；在提交图中点击顶部虚线节点也会直接切回「改动」视图。
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GitGraphPanel } from './GitGraphPanel.js'
import { GitWorkingChanges } from './GitWorkingChanges.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { useSessionStore } from './store-context.js'
import { SegmentedControl } from './ui/index.js'
import { useGitWorkingStatus } from './use-git-working-status.js'

export type GitPanelMode = 'changes' | 'graph'

export function GitPanel(context: SessionPanelContext) {
  const { t } = useTranslation('session')
  const {
    view,
    status: sessionStatus,
    sessionId,
    active,
    onOpenFile,
    panelExpanded,
    onToggleExpand,
  } = context
  const projectId = view?.info?.projectId
  const sessionChangesCount = useSessionStore((state) => state.changes[sessionId]?.length ?? 0)
  const refreshKey = `${sessionStatus}:${view?.messages.length ?? 0}:${sessionChangesCount}`

  const {
    status: workingStatus,
    loading,
    refresh,
  } = useGitWorkingStatus(projectId, {
    enabled: active && projectId !== undefined,
    refreshKey,
  })

  const workingCount = workingStatus?.isRepo ? workingStatus.files.length : 0
  const [userMode, setUserMode] = useState<GitPanelMode>()
  const [autoMode, setAutoMode] = useState<GitPanelMode>(() =>
    workingCount > 0 ? 'changes' : 'graph',
  )

  useEffect(() => {
    setUserMode(undefined)
  }, [projectId])

  useEffect(() => {
    if (userMode !== undefined || workingStatus === undefined) return
    setAutoMode(workingStatus.isRepo && workingStatus.files.length > 0 ? 'changes' : 'graph')
  }, [userMode, workingStatus])

  const mode = userMode ?? autoMode
  const changesLabel =
    workingCount > 0
      ? `${t('gitWorking.tab.changes')} · ${workingCount}`
      : t('gitWorking.tab.changes')

  const switcher = (
    <SegmentedControl
      className="shrink-0"
      value={mode}
      label={t('gitWorking.viewMode')}
      options={[
        { value: 'changes', label: changesLabel },
        { value: 'graph', label: t('gitWorking.tab.graph') },
      ]}
      onChange={(next) => setUserMode(next)}
    />
  )

  if (mode === 'changes') {
    return (
      <GitWorkingChanges
        projectId={projectId}
        status={workingStatus}
        loading={loading}
        onRefresh={() => void refresh()}
        onOpenFile={onOpenFile}
        panelExpanded={panelExpanded}
        onToggleExpand={onToggleExpand}
        headerLeading={switcher}
      />
    )
  }

  return (
    <GitGraphPanel
      {...context}
      headerLeading={switcher}
      onOpenWorkingChanges={() => setUserMode('changes')}
    />
  )
}
