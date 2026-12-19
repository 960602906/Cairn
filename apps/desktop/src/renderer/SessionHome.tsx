/**
 * 右侧工作台首页：当前项目文件树的紧凑预览，以及这一会话的后台任务概览。
 *
 * 上下文用量已移到输入框的圆环弹层，检查器和运行统计卡片不再占用右栏。
 */
import { ChevronRight, FileStack, FolderTree, GitBranch, Mail, SquareTerminal } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import type { FileTreeEntry, ProjectSummary } from '@cairn/protocol'
import { getMainApi } from './api.js'
import { useBackgroundTasks } from './BackgroundTasksPanel.js'
import { FileTypeIcon, FolderTypeIcon } from './file-icons.js'
import { lastSegment } from './paths.js'
import { projectDisplayName } from './project-name.js'
import { useSessionStore } from './store-context.js'
import { unreadMessageCount } from './session-store/messages-slice.js'
import { useGitWorkingStatus } from './use-git-working-status.js'

const TREE_PREVIEW_LIMIT = 6
const EMPTY_PROJECTS: readonly ProjectSummary[] = []

function SectionLabel({ children }: { readonly children: ReactNode }) {
  return (
    <p className="px-2 pb-1.5 text-micro font-medium tracking-[0.04em] text-faint uppercase">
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
      <span className="grid size-7 shrink-0 place-items-center rounded-item bg-sunk text-muted [&_svg]:size-3.5">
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
  onOpenRun,
  onOpenMessages,
}: {
  readonly view: SessionView | undefined
  readonly sessionId?: string
  readonly onOpenFiles: () => void
  readonly onOpenArtifacts?: () => void
  readonly onOpenGit?: () => void
  readonly onOpenRun?: () => void
  readonly onOpenMessages?: () => void
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const projects = useSessionStore((state) => state.projects ?? EMPTY_PROJECTS)
  const unreadMessages = useSessionStore((state) =>
    sessionId === '' ? 0 : unreadMessageCount(state.messages, sessionId),
  )
  const [entries, setEntries] = useState<readonly FileTreeEntry[]>([])
  const [treeTruncated, setTreeTruncated] = useState(false)
  const [treeLoading, setTreeLoading] = useState(false)
  const [treeError, setTreeError] = useState(false)
  const [gitBranch, setGitBranch] = useState<string | undefined>()
  const projectPath = view?.info?.projectPath
  const project = useMemo<ProjectSummary | undefined>(
    () =>
      projectPath === undefined
        ? undefined
        : projects.find(
            (item) => item.projectId === view?.info?.projectId || item.path === projectPath,
          ),
    [projectPath, projects, view?.info?.projectId],
  )
  const { status: gitWorkingStatus } = useGitWorkingStatus(
    view?.info?.projectId ?? project?.projectId,
    { sessionId: sessionId === '' ? undefined : sessionId },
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
  }, [onOpenArtifacts, sessionId])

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

  const activeBranch = gitWorkingStatus?.currentBranch ?? gitBranch
  const gitSubtitle =
    activeBranch === undefined ? (
      <span className="text-faint">{t('sidePanel.home.gitHint')}</span>
    ) : (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-fg2">
        <GitBranch aria-hidden className="size-3 shrink-0 text-muted" />
        <span className="truncate">
          {gitWorkingStatus?.isRepo
            ? gitWorkingStatus.files.length > 0
              ? t('sidePanel.home.gitSummary', {
                  branch: activeBranch,
                  changes: gitWorkingStatus.files.length,
                })
              : t('sidePanel.home.gitClean', { branch: activeBranch })
            : activeBranch}
        </span>
      </span>
    )

  const backgroundRunning = background.running.length
  const backgroundFinished = background.finished.length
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
          <div className="rounded-card bg-sunk px-3 py-2.5 shadow-field">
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
            {onOpenMessages !== undefined && (
              <ToolRow
                icon={<Mail />}
                title={t('sidePanel.messagesShort')}
                onClick={onOpenMessages}
                subtitle={
                  unreadMessages > 0 ? (
                    <span className="text-accent">
                      {t('messages.homeUnread', { count: unreadMessages })}
                    </span>
                  ) : (
                    <span className="text-faint">{t('messages.homeHint')}</span>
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
            {onOpenRun !== undefined && (
              <ToolRow
                icon={<SquareTerminal />}
                title={t('sidePanel.run')}
                onClick={onOpenRun}
                subtitle={
                  backgroundRunning + backgroundFinished === 0 ? (
                    <span className="text-faint">{t('sidePanel.home.runHint')}</span>
                  ) : (
                    backgroundSummary
                  )
                }
              />
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
