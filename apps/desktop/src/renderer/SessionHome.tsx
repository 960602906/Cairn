/**
 * 右侧工作台首页：当前项目文件树的紧凑预览，以及这一会话的后台任务概览。
 *
 * 上下文用量已移到输入框的圆环弹层，检查器和运行统计卡片不再占用右栏。
 */
import {
  Activity,
  ArrowUpRight,
  ChevronRight,
  FileStack,
  FolderTree,
  GitBranch,
  MoreHorizontal,
  Terminal,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import type { FileTreeEntry, ProjectSummary } from '@cairn/protocol'
import { getMainApi } from './api.js'
import { backgroundTaskTitle, useBackgroundTasks } from './BackgroundTasksPanel.js'
import { FileTypeIcon, FolderTypeIcon } from './file-icons.js'
import { lastSegment } from './paths.js'
import { projectDisplayName } from './project-name.js'
import { useSessionStore } from './store-context.js'

const TREE_PREVIEW_LIMIT = 6
const EMPTY_PROJECTS: readonly ProjectSummary[] = []

function HomeCard({
  icon,
  title,
  ariaLabel,
  trailing,
  disabled = false,
  onClick,
  children,
}: {
  readonly icon: ReactNode
  readonly title: string
  readonly ariaLabel?: string
  readonly trailing?: ReactNode
  readonly disabled?: boolean
  readonly onClick: () => void
  readonly children: ReactNode
}) {
  const { t } = useTranslation('session')
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel ?? t('sidePanel.openSection', { name: title })}
      onClick={onClick}
      className="group flex w-full flex-col gap-1.5 rounded-item px-3 py-2.5 text-left outline-none transition-colors enabled:hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-[7px] bg-sunk text-muted transition-colors group-enabled:group-hover:text-fg2 [&_svg]:size-3.5">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{title}</span>
        {trailing ?? (
          <ChevronRight
            aria-hidden
            className="size-3.5 shrink-0 text-faint transition-transform group-enabled:group-hover:translate-x-0.5"
          />
        )}
      </span>
      <span className="flex min-w-0 flex-col gap-1 pl-8 text-note">{children}</span>
    </button>
  )
}

export function SessionHome({
  view,
  sessionId = '',
  onOpenFiles,
  onOpenArtifacts,
  onOpenGit,
  onOpenBackground,
}: {
  readonly view: SessionView | undefined
  readonly sessionId?: string
  readonly onOpenFiles: () => void
  readonly onOpenArtifacts?: () => void
  readonly onOpenGit?: () => void
  readonly onOpenBackground?: () => void
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const projects = useSessionStore((state) => state.projects ?? EMPTY_PROJECTS)
  const storeOpenTerminal = useSessionStore(
    (state) => (state as { openTerminal?: (projectId: string) => Promise<boolean> }).openTerminal,
  )
  const [entries, setEntries] = useState<readonly FileTreeEntry[]>([])
  const [treeTruncated, setTreeTruncated] = useState(false)
  const [treeLoading, setTreeLoading] = useState(false)
  const [treeError, setTreeError] = useState(false)
  const projectPath = view?.info?.projectPath
  const project = useMemo<ProjectSummary | undefined>(
    () =>
      projectPath === undefined ? undefined : projects.find((item) => item.path === projectPath),
    [projectPath, projects],
  )
  const projectName = projectDisplayName(
    project,
    tc('project.defaultName'),
    projectPath === undefined ? '' : lastSegment(projectPath),
  )
  const background = useBackgroundTasks(view, sessionId)
  const [artifactCounts, setArtifactCounts] = useState<{
    readonly artifacts: number
    readonly attachments: number
  }>()

  const fallbackCounts = useMemo(() => {
    const artifacts = view?.artifacts?.length ?? 0
    let attachments = 0
    for (const msg of view?.messages ?? []) {
      if (msg.role !== 'user') continue
      for (const part of msg.content) {
        if (part.type === 'image' || part.type === 'file') attachments += 1
      }
    }
    return { artifacts, attachments }
  }, [view?.artifacts, view?.messages])

  useEffect(() => {
    if (onOpenArtifacts === undefined || sessionId === '') return
    const api = getMainApi()
    if (!api) return
    let alive = true
    const loadCounts = () => {
      void api
        .request('artifact.list', { sessionId })
        .then((res) => {
          if (alive && Array.isArray(res?.artifacts) && Array.isArray(res?.attachments)) {
            setArtifactCounts({
              artifacts: res.artifacts.length,
              attachments: res.attachments.length,
            })
          }
        })
        .catch(() => undefined)
    }
    loadCounts()
    const off = api.on('artifact.changed', (ev) => {
      if (ev.sessionId === sessionId) loadCounts()
    })
    return () => {
      alive = false
      off()
    }
  }, [onOpenArtifacts, sessionId, fallbackCounts.artifacts, fallbackCounts.attachments])

  const counts = artifactCounts ?? fallbackCounts

  useEffect(() => {
    if (project === undefined) {
      setEntries([])
      setTreeTruncated(false)
      setTreeLoading(false)
      setTreeError(false)
      return
    }
    const api = getMainApi()
    if (!api) {
      setEntries([])
      setTreeTruncated(false)
      setTreeLoading(false)
      setTreeError(false)
      return
    }
    let alive = true
    setTreeLoading(true)
    setTreeError(false)
    void api
      .request('fs.list', { projectId: project.projectId, limit: TREE_PREVIEW_LIMIT })
      .then((result) => {
        if (!alive) return
        setEntries(result?.entries ?? [])
        setTreeTruncated(result?.truncated ?? false)
      })
      .catch(() => {
        if (alive) setTreeError(true)
      })
      .finally(() => {
        if (alive) setTreeLoading(false)
      })
    return () => {
      alive = false
    }
  }, [project])

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <header className="flex shrink-0 items-start gap-2 px-4 pt-3 pb-2">
        <span className="min-w-0 flex-1">
          <h2 className="truncate text-ui font-semibold text-fg">{t('sidePanel.title')}</h2>
          <p className="mt-0.5 truncate text-note text-faint" title={projectPath}>
            {projectName === '' ? t('sidePanel.home.noProjectLabel') : projectName}
          </p>
        </span>
      </header>

      <div className="flex flex-col gap-0.5 px-2 pb-4">
        <HomeCard icon={<FolderTree />} title={t('sidePanel.files')} onClick={onOpenFiles}>
          {project === undefined ? (
            <span className="text-faint">{t('fileTree.noProject')}</span>
          ) : treeLoading ? (
            <span className="text-muted">{t('fileTree.loading')}</span>
          ) : treeError ? (
            <span className="text-faint">{t('sidePanel.home.treeError')}</span>
          ) : entries.length === 0 ? (
            <span className="text-faint">{t('fileTree.empty')}</span>
          ) : (
            <>
              {entries.slice(0, TREE_PREVIEW_LIMIT).map((entry) => (
                <span key={entry.path} className="flex items-center gap-1.5 text-fg2">
                  {entry.kind === 'dir' ? (
                    <FolderTypeIcon name={entry.name} />
                  ) : (
                    <FileTypeIcon name={entry.name} />
                  )}
                  <span className="min-w-0 truncate">{entry.name}</span>
                </span>
              ))}
              {treeTruncated && (
                <span className="flex items-center gap-1.5 text-faint">
                  <MoreHorizontal aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">{t('sidePanel.home.moreFiles')}</span>
                </span>
              )}
            </>
          )}
        </HomeCard>
        <HomeCard
          icon={<Terminal />}
          title={t('sidePanel.home.terminal')}
          ariaLabel={t('sidePanel.home.terminalOpen')}
          disabled={project === undefined}
          trailing={
            <ArrowUpRight
              aria-hidden
              className="size-3.5 shrink-0 text-faint transition-transform group-enabled:group-hover:translate-x-0.5 group-enabled:group-hover:-translate-y-0.5"
            />
          }
          onClick={() => {
            if (!project) return
            if (typeof storeOpenTerminal === 'function') {
              void storeOpenTerminal(project.projectId)
            } else {
              void getMainApi()?.request('fs.openTerminal', { projectId: project.projectId })
            }
          }}
        >
          {project === undefined ? (
            <span className="text-faint">{t('sidePanel.home.terminalDisabled')}</span>
          ) : (
            <span className="truncate text-muted">{t('sidePanel.home.terminalHint')}</span>
          )}
        </HomeCard>
        {onOpenArtifacts !== undefined && (
          <HomeCard
            icon={<FileStack />}
            title={t('sidePanel.artifactsShort')}
            onClick={onOpenArtifacts}
          >
            {counts.artifacts + counts.attachments === 0 ? (
              <span className="text-faint">{t('sidePanel.home.artifactsEmpty')}</span>
            ) : (
              <span className="text-muted">
                {t('sidePanel.home.artifactsSummary', {
                  artifacts: counts.artifacts,
                  attachments: counts.attachments,
                })}
              </span>
            )}
          </HomeCard>
        )}
        {onOpenGit !== undefined && (
          <HomeCard icon={<GitBranch />} title={t('sidePanel.git')} onClick={onOpenGit}>
            <span className="truncate text-muted">{t('sidePanel.home.gitHint')}</span>
          </HomeCard>
        )}
        {onOpenBackground !== undefined && (
          <HomeCard
            icon={<Activity />}
            title={t('sidePanel.background')}
            onClick={onOpenBackground}
          >
            {background.running.length + background.finished.length === 0 ? (
              <span className="text-faint">{t('background.empty')}</span>
            ) : (
              <>
                <span className="text-muted">
                  {t('background.summary', {
                    running: background.running.length,
                    finished: background.finished.length,
                  })}
                </span>
                {background.running.slice(0, 2).map((task) => (
                  <span key={task.key} className="flex min-w-0 items-center gap-1.5 text-fg2">
                    <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />
                    <span className="min-w-0 truncate">{backgroundTaskTitle(task)}</span>
                  </span>
                ))}
                {background.running.length > 2 && (
                  <span className="text-faint">
                    {t('sidePanel.home.moreRunning', { count: background.running.length - 2 })}
                  </span>
                )}
              </>
            )}
          </HomeCard>
        )}
      </div>
    </div>
  )
}
