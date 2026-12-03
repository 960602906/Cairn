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
  GitBranch,
  GitCommitHorizontal,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  MoreHorizontal,
  RefreshCw,
  Search,
  Tag,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { translateError } from '@cairn/i18n'
import {
  GIT_LOG_PAGE_SIZE_DEFAULT,
  GIT_WORKING_TREE_REF,
  RpcError,
  type GitChangedFile,
  type GitCommitDetail,
  type GitCommitItem,
  type GitGraphEdge,
  type GitGraphRow,
  type GitLogResult,
  type GitRefBadge,
} from '@cairn/protocol'
import { getMainApi } from './api.js'
import { ChangeCounts, DiffCard, type DiffContent } from './DiffCard.js'
import { FileTypeIcon } from './file-icons.js'
import { languageForPath } from './languages.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { useSessionStore } from './store-context.js'
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  PanelEmpty,
} from './ui/index.js'

const ROW_HEIGHT = 30
const LANE_WIDTH = 14
const RAIL_PAD_X = 10
const CORNER_RADIUS = 6
const STROKE_WIDTH = 1.75
const WIDE_THRESHOLD_PX = 480

const laneColorVar = (colorIndex: number): string => `var(--git-lane-${colorIndex % 8})`
const colX = (col: number): number => RAIL_PAD_X + col * LANE_WIDTH

/**
 * 生成仿 VS Code / GitLens 的正交轨道：所有连线只在节点中心高度水平进出，拐角处用 90° 圆弧
 * （╭ ╮ ╰ ╯，半径 6px）连接垂直段与水平段，不使用 S 型贝塞尔曲线。
 * - `in`：从上方 `fromCol` 垂直下行，在 `midY` 处经圆弧转为水平，注入 `toCol` 的节点；
 * - `out`：从 `fromCol` 的节点中心水平引出，经圆弧转为垂直，保持到行底。
 */
export function gitGraphEdgePath(edge: GitGraphEdge, midY: number): string {
  const fromX = colX(edge.fromCol)
  const toX = colX(edge.toCol)
  if (fromX === toX) {
    return edge.direction === 'in' ? `M ${fromX} 0 V ${midY}` : `M ${fromX} ${midY} V ${ROW_HEIGHT}`
  }
  const sign = toX > fromX ? 1 : -1
  if (edge.direction === 'in') {
    const radius = Math.min(CORNER_RADIUS, Math.abs(toX - fromX), midY)
    const sweep = sign > 0 ? 0 : 1
    return `M ${fromX} 0 V ${midY - radius} A ${radius} ${radius} 0 0 ${sweep} ${fromX + sign * radius} ${midY} H ${toX}`
  }
  const radius = Math.min(CORNER_RADIUS, Math.abs(toX - fromX), ROW_HEIGHT - midY)
  const sweep = sign > 0 ? 1 : 0
  return `M ${fromX} ${midY} H ${toX - sign * radius} A ${radius} ${radius} 0 0 ${sweep} ${toX} ${midY + radius} V ${ROW_HEIGHT}`
}

function authorInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase()
  return `${parts[0]![0]!}${parts[parts.length - 1]![0]!}`.toUpperCase()
}

function formatRelativeTime(tsMs: number, locale: string): string {
  if (tsMs <= 0) return ''
  const diffSec = Math.round((tsMs - Date.now()) / 1000)
  const absSec = Math.abs(diffSec)
  try {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' })
    if (absSec < 60) return rtf.format(diffSec, 'second')
    const min = Math.round(diffSec / 60)
    if (Math.abs(min) < 60) return rtf.format(min, 'minute')
    const hour = Math.round(diffSec / 3600)
    if (Math.abs(hour) < 24) return rtf.format(hour, 'hour')
    const day = Math.round(diffSec / 86_400)
    if (Math.abs(day) < 30) return rtf.format(day, 'day')
    const month = Math.round(diffSec / (86_400 * 30))
    if (Math.abs(month) < 12) return rtf.format(month, 'month')
    return rtf.format(Math.round(diffSec / (86_400 * 365)), 'year')
  } catch {
    return new Date(tsMs).toLocaleDateString(locale)
  }
}

function AuthorAvatar({
  name,
  avatarHash,
  useGravatar,
}: {
  readonly name: string
  readonly avatarHash: string
  readonly useGravatar: boolean
}) {
  // 界面的 CSP 不允许远程图片：头像由主进程按 Gravatar 哈希下载后以 data: 返回；未开启时只用本地首字母。
  const [avatarUrl, setAvatarUrl] = useState<string>()
  const colorIdx = Number.parseInt(avatarHash.slice(0, 2), 16) % 8 || 0

  useEffect(() => {
    setAvatarUrl(undefined)
    if (!useGravatar) return
    const api = getMainApi()
    if (!api) return
    let cancelled = false
    void api
      .request('gitAvatar.resolve', { hash: avatarHash })
      .then((res) => {
        if (!cancelled) setAvatarUrl(res.dataUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [avatarHash, useGravatar])

  if (useGravatar && avatarUrl !== undefined) {
    return (
      <img
        src={avatarUrl}
        alt=""
        aria-hidden
        onError={() => setAvatarUrl(undefined)}
        className="size-4 shrink-0 rounded-full border border-hair object-cover"
      />
    )
  }

  return (
    <span
      aria-hidden
      style={{ backgroundColor: laneColorVar(colorIdx) }}
      className="inline-grid size-4 shrink-0 place-items-center rounded-full text-[9px] font-semibold leading-none text-[color:var(--ink-fg)]"
    >
      {authorInitials(name)}
    </span>
  )
}

function CommitGraphSvg({
  graph,
  isMerge,
  isCurrentHead,
  connectTopDashed,
}: {
  readonly graph: GitGraphRow
  readonly isMerge: boolean
  readonly isCurrentHead: boolean
  readonly connectTopDashed: boolean
}) {
  const maxCol = useMemo(() => {
    let m = graph.lane
    for (const r of graph.rails) if (r.col > m) m = r.col
    for (const e of graph.edges) {
      if (e.fromCol > m) m = e.fromCol
      if (e.toCol > m) m = e.toCol
    }
    return m
  }, [graph])

  // 外侧跨度大的弯折边先画，内侧弯折边叠在上面，保证水平汇聚段层次清晰。
  const sortedEdges = useMemo(
    () =>
      [...graph.edges].sort(
        (a, b) => Math.abs(b.fromCol - b.toCol) - Math.abs(a.fromCol - a.toCol),
      ),
    [graph.edges],
  )

  const width = Math.max(RAIL_PAD_X * 2, RAIL_PAD_X * 2 + maxCol * LANE_WIDTH)
  const midY = ROW_HEIGHT / 2
  const cx = colX(graph.lane)

  return (
    <svg
      aria-hidden
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      className="shrink-0 overflow-visible"
    >
      {connectTopDashed && (
        <line
          x1={cx}
          y1={0}
          x2={cx}
          y2={midY}
          stroke={laneColorVar(graph.color)}
          strokeWidth={STROKE_WIDTH}
          strokeDasharray="2.5 2.5"
          strokeLinecap="round"
        />
      )}
      {graph.rails.map((rail) => (
        <line
          key={`r-${rail.col}`}
          x1={colX(rail.col)}
          y1={rail.top ? 0 : midY}
          x2={colX(rail.col)}
          y2={rail.bottom ? ROW_HEIGHT : midY}
          stroke={laneColorVar(rail.color)}
          strokeWidth={STROKE_WIDTH}
          strokeLinecap="round"
        />
      ))}
      {sortedEdges.map((edge, idx) => (
        <path
          key={`e-${idx}-${edge.direction}-${edge.fromCol}-${edge.toCol}`}
          d={gitGraphEdgePath(edge, midY)}
          fill="none"
          stroke={laneColorVar(edge.color)}
          strokeWidth={STROKE_WIDTH}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      <circle cx={cx} cy={midY} r={isCurrentHead ? 5.5 : 5} fill="var(--paper)" />
      {isMerge ? (
        <circle
          cx={cx}
          cy={midY}
          r={3.75}
          fill="var(--paper)"
          stroke={laneColorVar(graph.color)}
          strokeWidth={2}
        />
      ) : isCurrentHead ? (
        <>
          <circle
            cx={cx}
            cy={midY}
            r={4.25}
            fill="var(--paper)"
            stroke={laneColorVar(graph.color)}
            strokeWidth={1.75}
          />
          <circle cx={cx} cy={midY} r={2} fill={laneColorVar(graph.color)} />
        </>
      ) : (
        <circle cx={cx} cy={midY} r={3.5} fill={laneColorVar(graph.color)} />
      )}
    </svg>
  )
}

/** 工作区未提交改动：虚线圆环 + 与首行主干同色的虚线连接，圆环到行底无缝衔接下方提交行。 */
function WorkingGraphSvg({
  hasCommits,
  color,
}: {
  readonly hasCommits: boolean
  /** 首行提交的泳道颜色：虚线圆环和连接线与它保持一致。 */
  readonly color: number
}) {
  const width = RAIL_PAD_X * 2
  const cx = colX(0)
  const midY = ROW_HEIGHT / 2
  const stroke = laneColorVar(color)
  return (
    <svg
      aria-hidden
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      className="shrink-0 overflow-visible"
    >
      {hasCommits && (
        <line
          x1={cx}
          y1={midY + 4}
          x2={cx}
          y2={ROW_HEIGHT}
          stroke={stroke}
          strokeWidth={STROKE_WIDTH}
          strokeDasharray="2.5 2.5"
          strokeLinecap="round"
        />
      )}
      <circle
        cx={cx}
        cy={midY}
        r={4}
        fill="var(--paper)"
        stroke={stroke}
        strokeWidth={STROKE_WIDTH}
        strokeDasharray="2.2 1.8"
      />
    </svg>
  )
}

function RefBadgePill({ badge }: { readonly badge: GitRefBadge }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-[140px] shrink-0 items-center gap-1 truncate rounded-[5px] border px-1.5 py-0.5 font-mono text-[10.5px] leading-none',
        badge.current
          ? 'border-[color:var(--git-lane-0)] bg-ok-soft font-semibold text-ok'
          : badge.kind === 'tag'
            ? 'border-hair2 bg-warn-soft text-warn'
            : badge.kind === 'remote'
              ? 'border-hair bg-sunk text-muted'
              : 'border-hair2 bg-sunk2 text-fg2',
      )}
      title={badge.name}
    >
      {badge.kind === 'tag' ? (
        <Tag aria-hidden className="size-2.5 shrink-0" />
      ) : (
        <GitBranch aria-hidden className="size-2.5 shrink-0" />
      )}
      <span className="truncate">{badge.name}</span>
    </span>
  )
}

export function GitGraphPanel({
  view,
  active,
  panelWidth = 420,
  panelExpanded = false,
  onToggleExpand,
}: SessionPanelContext) {
  const { t, i18n } = useTranslation('session')
  const gitGravatars = useSessionStore((state) => state.settings?.gitGravatars === true)
  const selectSession = useSessionStore((state) => state.selectSession)

  // 会话信息里直接带项目 id：按路径反查项目在符号链接或大小写不同的情况下会误报“未关联”。
  const projectId = view?.info?.projectId

  const [branchFilter, setBranchFilter] = useState('')
  const [searchDraft, setSearchDraft] = useState('')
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

  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(searchDraft.trim()), 200)
    return () => clearTimeout(timer)
  }, [searchDraft])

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
    [branchFilter, formatError, projectId, searchQuery],
  )

  useEffect(() => {
    if (!active || !projectId) return
    void loadLog(0)
  }, [active, loadLog, projectId])

  useEffect(() => {
    setSelectedSha(undefined)
    setDetail(undefined)
    setExpandedFiles({})
  }, [projectId])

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
    [formatError, projectId],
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
        <div className="flex shrink-0 items-center gap-1.5 border-b-[0.5px] border-hair px-3 py-1.5">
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
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] font-medium text-fg">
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
                <div className="border-b-[0.5px] border-hair px-4 py-3">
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
                            className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg"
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
      <div className="flex shrink-0 items-center gap-1.5 border-b-[0.5px] border-hair px-2.5 py-1.5">
        <span className="relative shrink-0">
          <select
            aria-label={t('gitGraph.allBranches')}
            value={branchFilter}
            onChange={(event) => setBranchFilter(event.target.value)}
            className="h-7 max-w-[136px] appearance-none truncate rounded-[6px] bg-sunk pr-6 pl-2.5 text-note text-fg outline-none focus:shadow-[0_0_0_1.5px_var(--accent)]"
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
          <input
            type="search"
            aria-label={t('gitGraph.searchPlaceholder')}
            placeholder={t('gitGraph.searchPlaceholder')}
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            className="h-7 w-full min-w-0 rounded-[6px] bg-sunk pr-2 pl-7 text-note text-fg outline-none placeholder:text-faint focus:shadow-[0_0_0_1.5px_var(--accent)]"
          />
        </span>

        <IconButton
          label={t('gitGraph.refresh')}
          title={t('gitGraph.refresh')}
          size="icon-sm"
          onClick={() => void loadLog(0)}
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
                  onClick={() => void openCommitDetail(GIT_WORKING_TREE_REF)}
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
                  <span className="ml-auto shrink-0 rounded-[5px] bg-sunk px-1.5 py-0.5 text-[10.5px] text-muted tabular-nums">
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
                        <span className="shrink-0 rounded-[4px] bg-sunk px-1 font-mono text-[10px] text-muted">
                          +{commit.refs.length - 2}
                        </span>
                      )}
                      <span
                        className="min-w-0 flex-1 truncate text-[12.5px] text-fg"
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
                        className="inline-flex shrink-0 items-center gap-1 rounded-[5px] bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent outline-none hover:opacity-90 focus-visible:ring-1 focus-visible:ring-accent"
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
                          className="inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-raise hover:text-fg focus-visible:opacity-100 data-[state=open]:opacity-100 [&_svg]:size-3.5"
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
