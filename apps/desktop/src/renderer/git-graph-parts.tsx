/** Git 提交图的 SVG 轨道、头像与徽章（M11-06 从 GitGraphPanel.tsx 拆出）。 */
import { useEffect, useMemo, useState } from 'react'
import { GitBranch, Tag } from 'lucide-react'
import type { GitGraphEdge, GitGraphRow, GitRefBadge } from '@cairn/protocol'
import { getMainApi } from './api.js'
import { cn } from './ui/index.js'

export const ROW_HEIGHT = 30
const LANE_WIDTH = 14
const RAIL_PAD_X = 10
const CORNER_RADIUS = 6
const STROKE_WIDTH = 1.75
export const WIDE_THRESHOLD_PX = 480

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

export function formatRelativeTime(tsMs: number, locale: string): string {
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

export function AuthorAvatar({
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
        className="size-4 shrink-0 rounded-full border-hairline border-hair object-cover"
      />
    )
  }

  return (
    <span
      aria-hidden
      style={{ backgroundColor: laneColorVar(colorIdx) }}
      className="inline-grid size-4 shrink-0 place-items-center rounded-full text-glyph font-semibold leading-none text-ink-fg"
    >
      {authorInitials(name)}
    </span>
  )
}

export function CommitGraphSvg({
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
export function WorkingGraphSvg({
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

export function RefBadgePill({ badge }: { readonly badge: GitRefBadge }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-[140px] shrink-0 items-center gap-1 truncate rounded-xs border-hairline px-1.5 py-0.5 font-mono text-micro leading-none',
        badge.current
          ? 'border-git-lane-0 bg-ok-soft font-semibold text-ok'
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
