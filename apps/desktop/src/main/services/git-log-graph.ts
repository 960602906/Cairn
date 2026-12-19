/** Git 提交图布局（M11-06 从 git-log-service.ts 拆出）：纯函数，不访问文件系统。 */
import type { GitGraphEdge, GitGraphRail, GitGraphRow } from '@cairn/protocol'

/** 最多同时渲染 12 条并行分支轨道，避免极端仓库撑爆窄侧栏。 */
const MAX_GRAPH_LANES = 12
const GRAPH_COLOR_COUNT = 8

export function deriveRemoteCommitUrlPrefix(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim()
  if (trimmed === '') return undefined
  let host: string
  let repoPath: string

  const scpMatch = /^[^@\s]+@([^:/\s]+):(.+)$/.exec(trimmed)
  if (scpMatch) {
    host = scpMatch[1]!
    repoPath = scpMatch[2]!
  } else {
    try {
      const parsed = new URL(trimmed)
      if (
        parsed.protocol !== 'https:' &&
        parsed.protocol !== 'http:' &&
        parsed.protocol !== 'ssh:'
      ) {
        return undefined
      }
      host = parsed.hostname
      repoPath = parsed.pathname.replace(/^\/+/, '')
    } catch {
      return undefined
    }
  }

  const cleanRepo = repoPath.replace(/\.git$/i, '').replace(/\/+$/, '')
  if (host === '' || cleanRepo === '' || !cleanRepo.includes('/')) return undefined
  const lowerHost = host.toLowerCase()
  if (
    lowerHost === 'github.com' ||
    lowerHost.endsWith('.github.com') ||
    lowerHost === 'gitee.com'
  ) {
    return `https://${host}/${cleanRepo}/commit/`
  }
  if (lowerHost === 'gitlab.com' || lowerHost.includes('gitlab')) {
    return `https://${host}/${cleanRepo}/-/commit/`
  }
  return undefined
}

/**
 * 纯函数：按拓扑顺序计算每行的泳道（swimlane）布局，参照 VS Code / GitLens 的轨道模型：
 * - 一条泳道代表一个尚无对应行的提交：从引入它的行垂直向下，直到该提交所在的行才结束；
 * - 提交行上，所有等待该提交的泳道在同一行经 90° 圆角水平汇入节点（`in`），分叉则从节点中心
 *   水平引出、再经 90° 圆角转垂直向下（`out`），不会出现中途斜插或半截轨道；
 * - 非节点列只画上下贯通的直轨；分叉/汇入的半段完全交给边的路径，渲染层按 top/bottom 拼接；
 * - 行与行在 `y = 0`（顶）与 `y = H`（底）处的列坐标与颜色严格衔接。
 */
export function computeGitGraphLayout(
  commits: readonly { readonly sha: string; readonly parents: readonly string[] }[],
): GitGraphRow[] {
  interface LaneSlot {
    sha: string
    color: number
  }
  const lanes: (LaneSlot | null)[] = []
  let nextColor = 0
  const allocColor = (): number => {
    const color = nextColor % GRAPH_COLOR_COUNT
    nextColor += 1
    return color
  }
  /**
   * 找一条空泳道。优先避开本行刚被汇入占用的列：这些列的上半行由 `in` 边绘制，下半行再画一条
   * 引出线会在节点正上下形成一进一出的交叉。轨道画满 12 条时复用最右侧一列（被替换的提交会在
   * 自己的行上重新起一条泳道），保证布局有界。
   */
  const acquireLane = (avoid: ReadonlySet<number>, skip: number): number => {
    for (let col = 0; col < lanes.length; col += 1) {
      if (lanes[col] === null && col !== skip && !avoid.has(col)) return col
    }
    for (let col = 0; col < lanes.length; col += 1) {
      if (lanes[col] === null && col !== skip) return col
    }
    if (lanes.length < MAX_GRAPH_LANES) {
      lanes.push(null)
      return lanes.length - 1
    }
    for (let col = MAX_GRAPH_LANES - 1; col >= 0; col -= 1) {
      if (col !== skip && !avoid.has(col)) return col
    }
    return skip
  }

  return commits.map((commit) => {
    // 行首快照：rails 的 top 标记与汇入/引出边的颜色都以它为准。
    const top = lanes.slice()
    const incoming: number[] = []
    for (let col = 0; col < top.length; col += 1) {
      if (top[col]?.sha === commit.sha) incoming.push(col)
    }

    const edges: GitGraphEdge[] = []
    const converging = incoming.slice(1)
    for (const col of converging) {
      edges.push({ fromCol: col, toCol: incoming[0]!, direction: 'in', color: top[col]!.color })
      // 汇入的泳道在本行结束；上半段由 `in` 边的路径绘制。
      lanes[col] = null
    }
    const avoid = new Set(converging)

    const lane = incoming.length > 0 ? incoming[0]! : acquireLane(new Set(), -1)
    const color = incoming.length > 0 ? top[lane]!.color : allocColor()

    // 主父提交留在节点列继续向下，直到它自己所在的行；其余父提交在节点处横向引出。
    const firstParent = commit.parents[0]
    const seenParents = new Set<string>()
    if (firstParent !== undefined) seenParents.add(firstParent)
    lanes[lane] = firstParent === undefined ? null : { sha: firstParent, color }

    for (const parent of commit.parents.slice(1)) {
      if (seenParents.has(parent)) continue
      seenParents.add(parent)
      const existing = lanes.findIndex((slot, col) => col !== lane && slot?.sha === parent)
      if (existing !== -1) {
        edges.push({
          fromCol: lane,
          toCol: existing,
          direction: 'out',
          color: lanes[existing]!.color,
        })
        continue
      }
      const branchCol = acquireLane(avoid, lane)
      const branchColor = allocColor()
      lanes[branchCol] = { sha: parent, color: branchColor }
      edges.push({ fromCol: lane, toCol: branchCol, direction: 'out', color: branchColor })
    }

    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop()
    }

    const rails: GitGraphRail[] = []
    const maxCol = Math.max(lane, top.length - 1, lanes.length - 1)
    for (let col = 0; col <= maxCol; col += 1) {
      const topSlot = top[col] ?? null
      const bottomSlot = lanes[col] ?? null
      if (col === lane) {
        if (topSlot !== null || bottomSlot !== null) {
          rails.push({ col, color, top: topSlot !== null, bottom: bottomSlot !== null })
        }
        continue
      }
      // 非节点列只画真正上下贯通的直轨；分叉/汇入的半段由边的路径负责，避免半截线头。
      if (topSlot !== null && bottomSlot !== null) {
        rails.push({ col, color: topSlot.color, top: true, bottom: true })
      }
    }

    return { lane, color, rails, edges }
  })
}
