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
import { cn } from './ui/index.js'

const TREE_PREVIEW_LIMIT = 6
const EMPTY_PROJECTS: readonly ProjectSummary[] = []

function SectionLabel({ children }: { readonly children: ReactNode }) {
  return (
    <p className="px-2 pb-1.5 text-[11px] font-medium tracking-[0.04em] text-faint uppercase">
      {children}
    </p>
  )
}

function ToolRow({
  icon,
  title,
  subtitle,
  ariaLabel,
  disabled = false,
  trailing,
  onClick,
}: {
  readonly icon: ReactNode
  readonly title: string
  readonly subtitle: ReactNode
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly trailing?: ReactNode
  readonly onClick: () => void
}) {
  const { t } = useTranslation('session')
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel ?? t('sidePanel.openSection', { name: title })}
      onClick={onClick}
      className="group flex w-full items-center gap-2.5 rounded-item px-2 py-2 text-left outline-none transition-colors enabled:hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default disabled:opacity-70"
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-[8px] bg-sunk text-muted [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-medium text-fg">{title}</span>
        <span className="mt-0.5 block truncate text-note text-muted">{subtitle}</span>
      </span>
      {trailing ?? (
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 text-faint transition-transform group-enabled:group-hover:translate-x-0.5"
        />
      )}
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
  const [gitBranch, setGitBranch] = useState<string | undefined>()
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
    if (projectPath === undefined) {
      setGitBranch(undefined)
      return
    }
    const api = getMainApi()
    if (!api) {
      setGitBranch(undefined)
      return
    }
    let alive = true
    void api
      .request('project.gitInfo', { path: projectPath })
      .then((result) => {
        if (alive) setGitBranch(result?.branch)
      })
      .catch(() => {
        if (alive) setGitBranch(undefined)
      })
    return () => {
      alive = false
    }
  }, [projectPath])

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

  const openTerminal = () => {
    if (!project) return
    if (typeof storeOpenTerminal === 'function') {
      void storeOpenTerminal(project.projectId)
    } else {
      void getMainApi()?.request('fs.openTerminal', { projectId: project.projectId })
    }
  }

  const gitSubtitle =
    gitBranch === undefined ? (
      <span className="text-faint">{t('sidePanel.home.gitHint')}</span>
    ) : (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-fg2">
        <GitBranch aria-hidden className="size-3 shrink-0 text-muted" />
        <span className="truncate">{gitBranch}</span>
      </span>
    )

  // 自动修复任务也算后台工作（运行中 + 空闲监视 + 已完成）。
  const backgroundRunning =
    background.running.length + background.autoFixRunning.length + background.autoFixIdle.length
  const backgroundFinished = background.finished.length + background.autoFixFinished.length
  const backgroundSummary =
    backgroundRunning + backgroundFinished === 0 ? (
      <span className="text-faint">{t('background.empty')}</span>
    ) : (
      <span className="text-ui font-medium text-fg">
        {t('background.summary', {
          running: backgroundRunning,
          finished: backgroundFinished,
        })}
      </span>
    )

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <header className="flex shrink-0 items-start gap-2 px-4 pt-3 pb-3">
        <span className="min-w-0 flex-1">
          <h2 className="truncate text-ui font-semibold text-fg">{t('sidePanel.title')}</h2>
          <p className="mt-0.5 truncate text-note text-faint" title={projectPath}>
            {projectName === '' ? t('sidePanel.home.noProjectLabel') : projectName}
          </p>
        </span>
      </header>

      <div className="flex flex-col gap-4 px-2 pb-4">
        <section>
          <SectionLabel>{t('sidePanel.home.sectionProject')}</SectionLabel>
          <div className="rounded-card bg-sunk px-3 py-2.5 shadow-[inset_0_0_0_0.5px_var(--hair2)]">
            <div className="mb-2 flex items-center gap-2">
              <span className="grid size-6 shrink-0 place-items-center text-muted [&_svg]:size-3.5">
                <FolderTree aria-hidden />
              </span>
              <span className="min-w-0 flex-1 truncate text-ui font-medium text-fg">
                {t('sidePanel.files')}
              </span>
              {treeTruncated && (
                <button
                  type="button"
                  onClick={onOpenFiles}
                  className="shrink-0 text-note text-muted outline-none transition-colors hover:text-fg2 focus-visible:underline"
                >
                  {t('sidePanel.home.viewAll')}
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label={t('sidePanel.openSection', { name: t('sidePanel.files') })}
              onClick={onOpenFiles}
              className="flex w-full flex-col gap-1 text-left text-note outline-none transition-colors hover:opacity-90 focus-visible:ring-1 focus-visible:ring-accent"
            >
              {project === undefined ? (
                <span className="text-faint">{t('fileTree.noProject')}</span>
              ) : treeLoading ? (
                <span className="text-muted">{t('fileTree.loading')}</span>
              ) : treeError ? (
                <span className="text-faint">{t('sidePanel.home.treeError')}</span>
              ) : entries.length === 0 ? (
                <span className="text-faint">{t('fileTree.empty')}</span>
              ) : (
                entries.slice(0, TREE_PREVIEW_LIMIT).map((entry) => (
                  <span key={entry.path} className="flex items-center gap-1.5 text-fg2">
                    {entry.kind === 'dir' ? (
                      <FolderTypeIcon name={entry.name} />
                    ) : (
                      <FileTypeIcon name={entry.name} />
                    )}
                    <span className="min-w-0 truncate">{entry.name}</span>
                  </span>
                ))
              )}
            </button>
          </div>
        </section>

        <section>
          <SectionLabel>{t('sidePanel.home.sectionTools')}</SectionLabel>
          <div className="flex flex-col gap-0.5">
            <ToolRow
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
              onClick={openTerminal}
              subtitle={
                project === undefined ? (
                  <span className="text-faint">{t('sidePanel.home.terminalDisabled')}</span>
                ) : (
                  <span className="truncate text-muted">{t('sidePanel.home.terminalHint')}</span>
                )
              }
            />
            {onOpenArtifacts !== undefined && (
              <ToolRow
                icon={<FileStack />}
                title={t('sidePanel.artifactsShort')}
                onClick={onOpenArtifacts}
                subtitle={
                  counts.artifacts + counts.attachments === 0 ? (
                    <span className="text-faint">{t('sidePanel.home.artifactsEmpty')}</span>
                  ) : (
                    <span className="text-muted">
                      {t('sidePanel.home.artifactsSummary', {
                        artifacts: counts.artifacts,
                        attachments: counts.attachments,
                      })}
                    </span>
                  )
                }
              />
            )}
            {onOpenGit !== undefined && (
              <ToolRow
                icon={<GitBranch />}
                title={t('sidePanel.git')}
                onClick={onOpenGit}
                subtitle={gitSubtitle}
              />
            )}
          </div>
        </section>

        {onOpenBackground !== undefined && (
          <section>
            <SectionLabel>{t('sidePanel.home.sectionBackground')}</SectionLabel>
            <button
              type="button"
              aria-label={t('sidePanel.openSection', { name: t('sidePanel.background') })}
              onClick={onOpenBackground}
              className={cn(
                'group flex w-full flex-col gap-2 rounded-card bg-sunk px-3 py-2.5 text-left shadow-[inset_0_0_0_0.5px_var(--hair2)] outline-none transition-colors hover:bg-sunk2 focus-visible:ring-1 focus-visible:ring-accent',
              )}
            >
              <span className="flex items-center gap-2">
                <span className="grid size-6 shrink-0 place-items-center rounded-[7px] bg-paper text-muted [&_svg]:size-3.5">
                  <Activity aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate text-ui font-medium text-fg">
                  {t('sidePanel.background')}
                </span>
                <ChevronRight
                  aria-hidden
                  className="size-3.5 shrink-0 text-faint transition-transform group-hover:translate-x-0.5"
                />
              </span>
              {backgroundSummary}
              {background.running.slice(0, 2).map((task) => (
                <span
                  key={task.key}
                  className="flex min-w-0 items-center gap-1.5 text-note text-fg2"
                >
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />
                  <span className="min-w-0 truncate">{backgroundTaskTitle(task)}</span>
                </span>
              ))}
              {background.running.length > 2 && (
                <span className="text-note text-faint">
                  {t('sidePanel.home.moreRunning', { count: background.running.length - 2 })}
                </span>
              )}
            </button>
          </section>
        )}
      </div>
    </div>
  )
}
