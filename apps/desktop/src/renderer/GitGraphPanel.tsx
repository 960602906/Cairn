/**
 * 右侧工作台只读「Git 提交图」面板（ADR-0060）：
 * - 仿 GitLens Commit Graph：泳道保持到目标父提交行，正交轨道只在节点中心水平进出，拐角用 6px
 *   圆弧（╭ ╮ ╰ ╯）；分支/远端/标签徽章、顶部「工作区未提交改动」虚线节点与主干同色衔接；
 * - 宽度自适应：窄于 480px 只显示轨道 + 徽章 + 标题，宽时补充作者头像与相对时间，并提供一键拉宽按钮；
 * - 隐私优先：默认使用按邮箱哈希着色的本地首字母头像，不发起任何联网请求；开启 `gitGravatars` 设置后才由
 *   主进程按 Gravatar 哈希下载并以 `data:` 返回（界面的 CSP 不允许远程图片）；
 * - 与 Cairn 会话联动：提交发生在某会话轮次运行期间时显示会话徽章，点击可跳回该会话；
 * - 点击任意提交或工作区改动可查看变更文件列表，按需展开复用 `DiffCard` 查看单文件前后对比。
 */
import {
  ArrowLeft,
  Bot,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  GitCommitHorizontal,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  MoreHorizontal,
  RefreshCw,
  Search,
} from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { translateError } from '@cairn/i18n'
import {
  GIT_LOG_PAGE_SIZE_DEFAULT,
  GIT_WORKING_TREE_REF,
  RpcError,
  type GitChangedFile,
  type GitCommitDetail,
  type GitCommitItem,
  type GitLogResult,
} from '@cairn/protocol'
import {
  AuthorAvatar,
  CommitGraphSvg,
  formatRelativeTime,
  RefBadgePill,
  ROW_HEIGHT,
  WIDE_THRESHOLD_PX,
  WorkingGraphSvg,
} from './git-graph-parts.js'
export { gitGraphEdgePath } from './git-graph-parts.js'
import { getMainApi } from './api.js'
import { ChangeCounts, DiffCard, type DiffContent } from './DiffCard.js'
import { FileTypeIcon } from './file-icons.js'
import { languageForPath } from './languages.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { useSessionStore } from './store-context.js'
import { refreshGitWorkingStatus } from './use-git-working-status.js'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  PanelEmpty,
} from './ui/index.js'

/** 搜索框自己保存草稿并防抖提交：打字只重渲染输入框，不重绘整张提交图。 */
const GitGraphSearch = memo(function GitGraphSearch({
  label,
  onQueryChange,
}: {
  readonly label: string
  readonly onQueryChange: (query: string) => void
}) {
  const [draft, setDraft] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => onQueryChange(draft.trim()), 200)
    return () => clearTimeout(timer)
  }, [draft, onQueryChange])
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={label}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      className="h-7 w-full min-w-0 rounded-sm bg-sunk pr-2 pl-7 text-note text-fg outline-none placeholder:text-faint focus:shadow-focus"
    />
  )
})

export interface GitGraphPanelExtraProps {
  /** 顶栏最左侧注入的视图切换器（由 `GitPanel` 提供）。 */
  readonly headerLeading?: ReactNode | undefined
  /** 点击顶部「工作区未提交改动」节点时的跳转回调；未提供时打开内嵌文件详情。 */
  readonly onOpenWorkingChanges?: (() => void) | undefined
}

export function GitGraphPanel({
  sessionId,
  view,
  active,
  panelWidth = 420,
  panelExpanded = false,
  onToggleExpand,
  headerLeading,
  onOpenWorkingChanges,
}: SessionPanelContext & GitGraphPanelExtraProps) {
  const { t, i18n } = useTranslation('session')
  const gitGravatars = useSessionStore((state) => state.settings?.gitGravatars === true)
  const selectSession = useSessionStore((state) => state.selectSession)

  // 会话信息里直接带项目 id：按路径反查项目在符号链接或大小写不同的情况下会误报“未关联”。
  const projectId = view?.info?.projectId

  const [branchFilter, setBranchFilter] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [logData, setLogData] = useState<GitLogResult>()
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string>()

  const [selectedSha, setSelectedSha] = useState<string>()
  const [detail, setDetail] = useState<GitCommitDetail>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [expandedFiles, setExpandedFiles] = useState<Readonly<Record<string, DiffContent>>>({})

  // 筛选或连续点击提交时，较早发出的请求可能后到；只接受最新一次的响应。
  const logSeq = useRef(0)
  const detailSeq = useRef(0)

  const wide = panelWidth >= WIDE_THRESHOLD_PX

  const formatError = useCallback(
    (err: unknown) =>
      err instanceof RpcError
        ? translateError(i18n, { code: err.code, ...(err.params ? { params: err.params } : {}) })
        : err instanceof Error
          ? err.message
          : String(err),
    [i18n],
  )

  const loadLog = useCallback(
    async (appendSkip = 0) => {
      if (!projectId) return
      const api = getMainApi()
      if (!api) return
      const seq = ++logSeq.current
      if (appendSkip === 0) setLoading(true)
      else setLoadingMore(true)
      setError(undefined)
      try {
        const res = await api.request('project.gitLog', {
          projectId,
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(branchFilter !== '' ? { branch: branchFilter } : {}),
          ...(searchQuery !== '' ? { search: searchQuery } : {}),
          skip: appendSkip,
          limit: GIT_LOG_PAGE_SIZE_DEFAULT,
        })
        if (seq !== logSeq.current) return
        setLogData((prev) =>
          appendSkip === 0 || !prev ? res : { ...res, commits: [...prev.commits, ...res.commits] },
        )
      } catch (err) {
        if (seq === logSeq.current) setError(formatError(err))
      } finally {
        if (seq === logSeq.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [branchFilter, formatError, projectId, searchQuery, sessionId],
  )

  useEffect(() => {
    if (!active || !projectId) return
    void loadLog(0)
  }, [active, loadLog, projectId])

  useEffect(() => {
    setSelectedSha(undefined)
    setDetail(undefined)
    setExpandedFiles({})
  }, [projectId, sessionId])

  const openCommitDetail = useCallback(
    async (sha: string) => {
      if (!projectId) return
      const api = getMainApi()
      if (!api) return
      const seq = ++detailSeq.current
      setSelectedSha(sha)
      setDetail(undefined)
      setExpandedFiles({})
      setDetailLoading(true)
      setError(undefined)
      try {
        const res = await api.request('project.gitCommitDetail', {
          projectId,
          ...(sessionId === undefined ? {} : { sessionId }),
          sha,
        })
        if (seq !== detailSeq.current) return
        setDetail(res)
      } catch (err) {
        if (seq === detailSeq.current) setError(formatError(err))
      } finally {
        if (seq === detailSeq.current) setDetailLoading(false)
      }
    },
    [formatError, projectId, sessionId],
  )

  const toggleFileDiff = async (file: GitChangedFile) => {
    if (!projectId || !selectedSha) return
    if (expandedFiles[file.path] !== undefined) {
      setExpandedFiles((prev) => {
        const next = { ...prev }
        delete next[file.path]
        return next
      })
      return
    }
    if (file.binary) {
      setExpandedFiles((prev) => ({ ...prev, [file.path]: { state: 'binary' } }))
      return
    }
    setExpandedFiles((prev) => ({ ...prev, [file.path]: { state: 'loading' } }))
    const api = getMainApi()
    if (!api) return
    try {
      const diff = await api.request('project.gitFileDiff', {
        projectId,
        ...(sessionId === undefined ? {} : { sessionId }),
        sha: selectedSha,
        path: file.path,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      })
      setExpandedFiles((prev) => ({ ...prev, [file.path]: diff }))
    } catch {
      setExpandedFiles((prev) => ({ ...prev, [file.path]: { state: 'error' } }))
    }
  }

  const copySha = (sha: string) => {
    void navigator.clipboard?.writeText(sha)
  }

  const insertCommitToChat = (shortSha: string, subject: string) => {
    const snippet = `\`${shortSha}\` (${subject})`
    window.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: snippet } }))
  }

  if (!projectId) {
    return <PanelEmpty>{t('gitGraph.noProject')}</PanelEmpty>
  }

  if (selectedSha !== undefined) {
    const isWorking = selectedSha === GIT_WORKING_TREE_REF
    const selectedCommit = logData?.commits.find((c) => c.sha === selectedSha)
    const remoteUrl =
      !isWorking && logData?.remoteCommitUrlPrefix
        ? `${logData.remoteCommitUrlPrefix}${selectedSha}`
        : undefined

    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-1.5 border-b-hairline border-hair px-3 py-1.5">
          <IconButton
            label={t('gitGraph.backToGraph')}
            title={t('gitGraph.backToGraph')}
            size="icon-sm"
            onClick={() => {
              detailSeq.current += 1
              setSelectedSha(undefined)
              setDetail(undefined)
              setExpandedFiles({})
            }}
          >
            <ArrowLeft />
          </IconButton>
          <span className="min-w-0 flex-1 truncate font-mono text-note font-medium text-fg">
            {isWorking
              ? t('gitGraph.workingChanges')
              : (selectedCommit?.shortSha ?? selectedSha.slice(0, 8))}
          </span>
          {!isWorking && (
            <>
              <IconButton
                label={t('gitGraph.copySha')}
                title={t('gitGraph.copySha')}
                size="icon-sm"
                onClick={() => copySha(selectedSha)}
              >
                <Copy />
              </IconButton>
              <IconButton
                label={t('gitGraph.insertToChat')}
                title={t('gitGraph.insertToChat')}
                size="icon-sm"
                onClick={() =>
                  insertCommitToChat(
                    selectedCommit?.shortSha ?? selectedSha.slice(0, 8),
                    selectedCommit?.subject ?? detail?.message?.split('\n')[0] ?? '',
                  )
                }
              >
                <MessageSquarePlus />
              </IconButton>
              {remoteUrl !== undefined && (
                <IconButton
                  label={t('gitGraph.openRemote')}
                  title={t('gitGraph.openRemote')}
                  size="icon-sm"
                  onClick={() => window.open(remoteUrl, '_blank', 'noopener,noreferrer')}
                >
                  <ExternalLink />
                </IconButton>
              )}
            </>
          )}
          {onToggleExpand && (
            <IconButton
              label={t(panelExpanded ? 'gitGraph.collapse' : 'gitGraph.expand')}
              title={t(panelExpanded ? 'gitGraph.collapse' : 'gitGraph.expand')}
              size="icon-sm"
              onClick={onToggleExpand}
            >
              {panelExpanded ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          )}
        </div>

        {error !== undefined && (
          <p role="alert" className="px-4 py-2 text-note text-danger">
            {error}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {detailLoading ? (
            <p role="status" className="px-4 py-3 text-note text-muted">
              {t('gitGraph.loadingDetail')}
            </p>
          ) : (
            <div className="flex flex-col gap-2 pb-4">
              {!isWorking && detail?.message && (
                <div className="border-b-hairline border-hair px-4 py-3">
                  <p className="whitespace-pre-wrap break-words text-ui text-fg">
                    {detail.message}
                  </p>
                  {detail.authorName && (
                    <div className="mt-2 flex items-center gap-2 text-note text-muted">
                      <span>{detail.authorName}</span>
                      {detail.authoredAt !== undefined && detail.authoredAt > 0 && (
                        <span>· {formatRelativeTime(detail.authoredAt, i18n.language)}</span>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="px-3 pt-1 text-note font-medium text-muted">
                {t('gitGraph.filesChanged', { count: detail?.files.length ?? 0 })}
              </div>

              {(detail?.files.length ?? 0) === 0 ? (
                <p className="px-3 text-note text-faint">{t('gitGraph.noFiles')}</p>
              ) : (
                <ul className="flex flex-col gap-1 px-2">
                  {detail!.files.map((file) => {
                    const diffState = expandedFiles[file.path]
                    const open = diffState !== undefined
                    return (
                      <li key={file.path} className="flex flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => void toggleFileDiff(file)}
                          className="flex w-full items-center gap-1.5 rounded-item px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          {open ? (
                            <ChevronDown aria-hidden className="size-3.5 shrink-0 text-faint" />
                          ) : (
                            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint" />
                          )}
                          <FileTypeIcon name={file.path.split('/').at(-1) ?? file.path} />
                          <span
                            className="min-w-0 flex-1 truncate font-mono text-note text-fg"
                            title={file.path}
                          >
                            {file.path}
                          </span>
                          <ChangeCounts added={file.added} removed={file.removed} zeroFaint />
                        </button>
                        {diffState !== undefined && (
                          <div className="pl-2">
                            <DiffCard
                              path={file.path}
                              kind={file.kind}
                              language={languageForPath(file.path)}
                              content={diffState}
                              added={file.added}
                              removed={file.removed}
                            />
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  const showWorkingRow =
    logData !== undefined &&
    logData.isRepo &&
    logData.working.total > 0 &&
    searchQuery === '' &&
    (branchFilter === '' || branchFilter === logData.currentBranch)
  /** 首行提交所在泳道的颜色：工作区虚线与它相接，翻页/筛选后也不会换色。 */
  const workingColor = logData?.commits[0]?.graph.color ?? 0

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b-hairline border-hair px-2.5 py-1.5">
        {headerLeading}
        <span className="relative shrink-0">
          <select
            aria-label={t('gitGraph.allBranches')}
            value={branchFilter}
            onChange={(event) => setBranchFilter(event.target.value)}
            className="h-7 max-w-[136px] appearance-none truncate rounded-sm bg-sunk pr-6 pl-2.5 text-note text-fg outline-none focus:shadow-focus"
          >
            <option value="">{t('gitGraph.allBranches')}</option>
            {(logData?.branches ?? []).map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden
            className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-faint"
          />
        </span>

        <span className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint"
          />
          <GitGraphSearch label={t('gitGraph.searchPlaceholder')} onQueryChange={setSearchQuery} />
        </span>

        <IconButton
          label={t('gitGraph.refresh')}
          title={t('gitGraph.refresh')}
          size="icon-sm"
          onClick={() => {
            void loadLog(0)
            void refreshGitWorkingStatus(projectId, sessionId)
          }}
        >
          <RefreshCw />
        </IconButton>

        {onToggleExpand && (
          <IconButton
            label={t(panelExpanded ? 'gitGraph.collapse' : 'gitGraph.expand')}
            title={t(panelExpanded ? 'gitGraph.collapse' : 'gitGraph.expand')}
            size="icon-sm"
            onClick={onToggleExpand}
          >
            {panelExpanded ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
      </div>

      {error !== undefined && (
        <p role="alert" className="px-4 py-2 text-note text-danger">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && logData === undefined ? (
          <p role="status" className="px-4 py-3 text-note text-muted">
            {t('gitGraph.loading')}
          </p>
        ) : logData && !logData.isRepo ? (
          <PanelEmpty>{t('gitGraph.notRepo')}</PanelEmpty>
        ) : logData && logData.commits.length === 0 && !showWorkingRow ? (
          <PanelEmpty>{t('gitGraph.empty')}</PanelEmpty>
        ) : (
          <ul className="flex flex-col py-1">
            {showWorkingRow && (
              <li>
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenWorkingChanges) onOpenWorkingChanges()
                    else void openCommitDetail(GIT_WORKING_TREE_REF)
                  }}
                  style={{ height: ROW_HEIGHT }}
                  className="flex w-full items-center gap-1.5 px-2 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
                >
                  <WorkingGraphSvg
                    hasCommits={(logData?.commits.length ?? 0) > 0}
                    color={workingColor}
                  />
                  <span className="truncate text-ui font-medium italic text-fg">
                    {t('gitGraph.workingChanges')}
                  </span>
                  <span className="ml-auto shrink-0 rounded-xs bg-sunk px-1.5 py-0.5 text-micro text-muted tabular-nums">
                    {t('gitGraph.workingStats', {
                      staged: logData.working.staged,
                      unstaged: logData.working.unstaged,
                      untracked: logData.working.untracked,
                    })}
                  </span>
                </button>
              </li>
            )}

            {(logData?.commits ?? []).map((commit: GitCommitItem, idx: number) => {
              const remoteUrl = logData?.remoteCommitUrlPrefix
                ? `${logData.remoteCommitUrlPrefix}${commit.sha}`
                : undefined
              const isCurrentHead = commit.refs.some((r) => r.current)
              return (
                <li key={commit.sha}>
                  <div
                    style={{ height: ROW_HEIGHT }}
                    className="group flex items-center gap-1.5 px-2 hover:bg-hover"
                  >
                    <button
                      type="button"
                      onClick={() => void openCommitDetail(commit.sha)}
                      className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
                    >
                      <CommitGraphSvg
                        graph={commit.graph}
                        isMerge={commit.parents.length > 1}
                        isCurrentHead={isCurrentHead}
                        connectTopDashed={idx === 0 && showWorkingRow && commit.graph.lane === 0}
                      />
                      {commit.refs.slice(0, 2).map((badge) => (
                        <RefBadgePill key={`${badge.kind}-${badge.name}`} badge={badge} />
                      ))}
                      {commit.refs.length > 2 && (
                        <span className="shrink-0 rounded-xs bg-sunk px-1 font-mono text-micro text-muted">
                          +{commit.refs.length - 2}
                        </span>
                      )}
                      <span
                        className="min-w-0 flex-1 truncate text-note text-fg"
                        title={`${commit.shortSha} · ${commit.subject}`}
                      >
                        {commit.subject}
                      </span>
                    </button>

                    {commit.session && (
                      <button
                        type="button"
                        title={t('gitGraph.openSession', {
                          title: commit.session.title || commit.session.sessionId.slice(0, 8),
                        })}
                        onClick={() => void selectSession?.(commit.session!.sessionId)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-accent-soft px-1.5 py-0.5 text-micro font-medium text-accent outline-none hover:opacity-90 focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <Bot aria-hidden className="size-2.5" />
                        <span>{t('gitGraph.sessionBadge')}</span>
                      </button>
                    )}

                    {wide && (
                      <span className="flex shrink-0 items-center gap-1.5 pl-1 text-note text-muted">
                        <AuthorAvatar
                          name={commit.authorName}
                          avatarHash={commit.avatarHash}
                          useGravatar={gitGravatars}
                        />
                        <span className="max-w-[76px] truncate">{commit.authorName}</span>
                        <span className="min-w-[54px] shrink-0 whitespace-nowrap text-right text-faint tabular-nums">
                          {formatRelativeTime(commit.authoredAt, i18n.language)}
                        </span>
                      </span>
                    )}

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={t('gitGraph.actions')}
                          onClick={(event) => event.stopPropagation()}
                          className="inline-flex size-5 shrink-0 items-center justify-center rounded-xs text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-raise hover:text-fg focus-visible:opacity-100 data-[state=open]:opacity-100 [&_svg]:size-3.5"
                        >
                          <MoreHorizontal />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
                        <DropdownMenuItem onSelect={() => copySha(commit.sha)}>
                          <Copy />
                          {t('gitGraph.copySha')}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => insertCommitToChat(commit.shortSha, commit.subject)}
                        >
                          <MessageSquarePlus />
                          {t('gitGraph.insertToChat')}
                        </DropdownMenuItem>
                        {remoteUrl !== undefined && (
                          <DropdownMenuItem
                            onSelect={() => window.open(remoteUrl, '_blank', 'noopener,noreferrer')}
                          >
                            <ExternalLink />
                            {t('gitGraph.openRemote')}
                          </DropdownMenuItem>
                        )}
                        {commit.session && selectSession && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onSelect={() => void selectSession(commit.session!.sessionId)}
                            >
                              <GitCommitHorizontal />
                              {t('gitGraph.openSession', {
                                title: commit.session.title || commit.session.sessionId.slice(0, 8),
                              })}
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {logData?.hasMore && (
          <div className="flex justify-center px-3 py-2.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={loadingMore}
              onClick={() => void loadLog(logData.commits.length)}
            >
              {t(loadingMore ? 'gitGraph.loadingMore' : 'gitGraph.loadMore')}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
