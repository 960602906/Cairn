/**
 * 只读 Git 提交图、未提交改动概览与单提交文件 Diff 服务（ADR-0060）：
 * - 基于 `git log --topo-order` 计算分支轨道与合并曲线（`computeGitGraphLayout`），最高保留 12 条活跃轨道；
 * - 防御性排除 `refs/cairn/*` 影子检查点引用；
 * - 关联在同一项目 Cairn 会话轮次运行期间产生的提交，供界面展示会话徽章并跳转；
 * - 严格校验分支名、修订 SHA 与项目内文件路径，所有路径参数前均加 `--` 防注入。
 */
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { GitRunner } from '@cairn/checkpoint'
import {
  GIT_LOG_PAGE_SIZE_DEFAULT,
  GIT_LOG_PAGE_SIZE_MAX,
  GIT_WORKING_TREE_REF,
  RpcError,
  type FileChangeKind,
  type GitChangedFile,
  type GitCommitDetail,
  type GitCommitItem,
  type GitFileDiffResult,
  type GitGraphEdge,
  type GitGraphRail,
  type GitGraphRow,
  type GitLogResult,
  type GitRefBadge,
  type GitSessionLink,
  type GitWorkingSummary,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'

export const GitLogErrorCode = {
  Unavailable: 'git_log.unavailable',
  ProjectNotFound: 'git_log.project_not_found',
  InvalidRevision: 'git_log.invalid_revision',
  InvalidPath: 'git_log.invalid_path',
  Failed: 'git_log.failed',
} as const

/** 单文件 Diff 全文读取上限（1 MiB）。 */
const MAX_DIFF_FILE_BYTES = 1024 * 1024
/** 最多同时渲染 12 条并行分支轨道，避免极端仓库撑爆窄侧栏。 */
const MAX_GRAPH_LANES = 12
const GRAPH_COLOR_COUNT = 8
const VALID_SHA = /^[0-9a-f]{7,64}$/i

export interface GitLogCommands {
  log(input: {
    projectId: string
    branch?: string | undefined
    search?: string | undefined
    skip?: number | undefined
    limit?: number | undefined
  }): Promise<GitLogResult>
  commitDetail(input: { projectId: string; sha: string }): Promise<GitCommitDetail>
  fileDiff(input: {
    projectId: string
    sha: string
    path: string
    oldPath?: string | undefined
  }): Promise<GitFileDiffResult>
}

export interface GitLogServiceOptions {
  readonly git?: GitRunner | undefined
  readonly storage: Pick<Storage, 'projects' | 'sessions'>
  readonly events?: Pick<SessionEventService, 'readTypes'> | undefined
}

const md5Hex = (value: string): string =>
  createHash('md5').update(value.trim().toLowerCase(), 'utf8').digest('hex')

const hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) < 32) return true
  }
  return false
}

function validateBranchFilter(branch: string | undefined): string | undefined {
  if (branch === undefined) return undefined
  const trimmed = branch.trim()
  if (trimmed === '') return undefined
  if (trimmed.length > 255 || trimmed.startsWith('-') || hasControlChars(trimmed)) {
    throw new RpcError(GitLogErrorCode.InvalidRevision, { revision: trimmed })
  }
  return trimmed
}

function validateRevision(sha: string): string {
  const trimmed = sha.trim()
  if (trimmed === GIT_WORKING_TREE_REF) return GIT_WORKING_TREE_REF
  if (!VALID_SHA.test(trimmed)) {
    throw new RpcError(GitLogErrorCode.InvalidRevision, { revision: trimmed })
  }
  return trimmed
}

function normalizeRepoPath(raw: string): string {
  if (raw.includes('\0') || raw.trim() === '') {
    throw new RpcError(GitLogErrorCode.InvalidPath, { path: raw })
  }
  const parts: string[] = []
  for (const seg of raw.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') throw new RpcError(GitLogErrorCode.InvalidPath, { path: raw })
    parts.push(seg)
  }
  if (parts.length === 0) throw new RpcError(GitLogErrorCode.InvalidPath, { path: raw })
  return parts.join('/')
}

const sameOrInside = (root: string, candidate: string): boolean => {
  const rel = path.relative(
    process.platform === 'win32' ? root.toLowerCase() : root,
    process.platform === 'win32' ? candidate.toLowerCase() : candidate,
  )
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** 从远端 origin URL 推导提交详情前缀（仅限可识别的 GitHub / GitLab / Gitee HTTPS 地址）。 */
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

export function parseWorkingPorcelain(stdout: string): GitWorkingSummary {
  let staged = 0
  let unstaged = 0
  let untracked = 0
  let total = 0
  const entries = stdout.split('\0')
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!
    if (entry.length < 3) continue
    const x = entry[0]!
    const y = entry[1]!
    if (x === '?' && y === '?') {
      untracked += 1
      total += 1
      continue
    }
    if (x === '!' && y === '!') continue
    if (x !== ' ') staged += 1
    if (y !== ' ') unstaged += 1
    total += 1
    // 重命名或复制在 `-z` 模式下紧跟一个原路径字段，跳过它以免误计。
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      i += 1
    }
  }
  return { staged, unstaged, untracked, total }
}

interface TurnWindow {
  readonly sessionId: string
  readonly title: string
  readonly startMs: number
  readonly endMs: number
}

function buildSessionTurnWindows(
  projectId: string,
  storage: Pick<Storage, 'sessions'>,
  events: Pick<SessionEventService, 'readTypes'> | undefined,
): TurnWindow[] {
  if (!events) return []
  const sessions = [...storage.sessions.list(), ...storage.sessions.list({ includeArchived: true })]
  const seen = new Set<string>()
  const windows: TurnWindow[] = []

  for (const session of sessions) {
    if (session.projectId !== projectId || seen.has(session.sessionId)) continue
    seen.add(session.sessionId)
    const turnEvents = events.readTypes(session.sessionId, [
      'turn.started',
      'turn.completed',
      'turn.aborted',
      'turn.failed',
    ])
    let openStart: number | undefined
    for (const ev of turnEvents) {
      if (ev.type === 'turn.started') {
        openStart = ev.ts
      } else if (openStart !== undefined) {
        windows.push({
          sessionId: session.sessionId,
          title: session.title,
          startMs: openStart - 2000,
          endMs: ev.ts + 5000,
        })
        openStart = undefined
      }
    }
    if (openStart !== undefined) {
      windows.push({
        sessionId: session.sessionId,
        title: session.title,
        startMs: openStart - 2000,
        endMs: Date.now() + 5000,
      })
    }
  }
  return windows
}

function matchSessionForTimestamp(
  tsMs: number,
  windows: readonly TurnWindow[],
): GitSessionLink | undefined {
  for (const win of windows) {
    if (tsMs >= win.startMs && tsMs <= win.endMs) {
      return { sessionId: win.sessionId, title: win.title }
    }
  }
  return undefined
}

function decodeDiffBuffer(
  buf: Buffer,
): { ok: true; text: string } | { ok: false; reason: 'binary' | 'too_large' } {
  if (buf.byteLength > MAX_DIFF_FILE_BYTES) return { ok: false, reason: 'too_large' }
  if (buf.subarray(0, 8000).includes(0)) return { ok: false, reason: 'binary' }
  return { ok: true, text: buf.toString('utf8') }
}

export function createGitLogService(options: GitLogServiceOptions): GitLogCommands {
  const { storage, events } = options

  const requireGitAndProject = async (projectId: string) => {
    if (!options.git) throw new RpcError(GitLogErrorCode.Unavailable)
    const project = storage.projects.get(projectId)
    if (!project || project.removedAt !== undefined) {
      throw new RpcError(GitLogErrorCode.ProjectNotFound, { projectId })
    }
    let root: string
    try {
      root = await fsp.realpath(project.path)
    } catch {
      throw new RpcError(GitLogErrorCode.ProjectNotFound, { projectId })
    }
    return { git: options.git, root }
  }

  return {
    async log(input) {
      const { git, root } = await requireGitAndProject(input.projectId)
      const branch = validateBranchFilter(input.branch)
      const search = input.search?.trim() ?? ''
      const skip = input.skip ?? 0
      const limit = Math.min(input.limit ?? GIT_LOG_PAGE_SIZE_DEFAULT, GIT_LOG_PAGE_SIZE_MAX)

      const inside = await git.run(['rev-parse', '--is-inside-work-tree'], {
        cwd: root,
        allowFail: true,
      })
      if (inside.code !== 0) {
        return {
          isRepo: false,
          branches: [],
          working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
          commits: [],
          hasMore: false,
        }
      }

      const [headSym, headShaRes, refsRes, originRes, statusRes] = await Promise.all([
        git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root, allowFail: true }),
        git.run(['rev-parse', '--verify', 'HEAD'], { cwd: root, allowFail: true }),
        git.run(
          [
            'for-each-ref',
            '--format=%(objectname)%09%(refname)%09%(objecttype)%09%(*objectname)',
            'refs/heads',
            'refs/remotes',
            'refs/tags',
          ],
          { cwd: root, allowFail: true },
        ),
        git.run(['remote', 'get-url', 'origin'], { cwd: root, allowFail: true }),
        git.run(['status', '--porcelain=v1', '-z'], { cwd: root, allowFail: true }),
      ])

      const currentBranch =
        headSym.code === 0 ? headSym.stdout.toString('utf8').trim() || undefined : undefined
      const headSha = headShaRes.code === 0 ? headShaRes.stdout.toString('utf8').trim() : undefined
      const remoteCommitUrlPrefix =
        originRes.code === 0
          ? deriveRemoteCommitUrlPrefix(originRes.stdout.toString('utf8'))
          : undefined
      const working =
        statusRes.code === 0
          ? parseWorkingPorcelain(statusRes.stdout.toString('utf8'))
          : { staged: 0, unstaged: 0, untracked: 0, total: 0 }

      const branches: string[] = []
      const refsBySha = new Map<string, GitRefBadge[]>()
      const pushBadge = (sha: string, badge: GitRefBadge) => {
        const list = refsBySha.get(sha) ?? []
        list.push(badge)
        refsBySha.set(sha, list)
      }

      if (currentBranch === undefined && headSha) {
        pushBadge(headSha, { name: 'HEAD', kind: 'head', current: true })
      }

      if (refsRes.code === 0) {
        for (const line of refsRes.stdout.toString('utf8').split(/\r?\n/)) {
          if (!line) continue
          const [objSha = '', refName = '', objType = '', peeledSha = ''] = line.split('\t')
          if (refName.startsWith('refs/cairn/')) continue
          if (refName.startsWith('refs/heads/')) {
            const name = refName.slice('refs/heads/'.length)
            branches.push(name)
            const isCurrent = name === currentBranch
            pushBadge(objSha, {
              name,
              kind: 'branch',
              ...(isCurrent ? { current: true } : {}),
            })
          } else if (refName.startsWith('refs/remotes/')) {
            const name = refName.slice('refs/remotes/'.length)
            if (name.endsWith('/HEAD')) continue
            pushBadge(objSha, { name, kind: 'remote' })
          } else if (refName.startsWith('refs/tags/')) {
            const name = refName.slice('refs/tags/'.length)
            const targetSha = objType === 'tag' && peeledSha !== '' ? peeledSha : objSha
            pushBadge(targetSha, { name, kind: 'tag' })
          }
        }
      }

      // 空仓库尚未产生首个提交时直接返回工作区状态。
      if (!headSha && branches.length === 0) {
        return {
          isRepo: true,
          ...(currentBranch ? { currentBranch } : {}),
          branches,
          ...(remoteCommitUrlPrefix ? { remoteCommitUrlPrefix } : {}),
          working,
          commits: [],
          hasMore: false,
        }
      }

      const logArgs = [
        'log',
        '--topo-order',
        // 从第 0 条开始取到本页末尾，轨道因此与前几页连续；返回时再截掉前 `skip` 条。
        `--max-count=${skip + limit + 1}`,
        '--exclude=refs/cairn/*',
        ...(branch !== undefined ? [branch] : ['--all']),
        ...(search !== '' ? [`--grep=${search}`, '-i', '--fixed-strings'] : []),
        '--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x00',
        '--',
      ]
      const logRes = await git.run(logArgs, { cwd: root, allowFail: true })
      if (logRes.code !== 0) {
        return {
          isRepo: true,
          ...(currentBranch ? { currentBranch } : {}),
          branches,
          ...(remoteCommitUrlPrefix ? { remoteCommitUrlPrefix } : {}),
          working,
          commits: [],
          hasMore: false,
        }
      }

      const rawRecords = logRes.stdout
        .toString('utf8')
        .split('\0')
        .map((chunk) => chunk.replace(/^\r?\n/, ''))
        .filter((chunk) => chunk !== '')

      const hasMore = rawRecords.length > skip + limit
      const parsedCommits = rawRecords.slice(0, skip + limit).map((record) => {
        const [
          sha = '',
          shortSha = '',
          parentsStr = '',
          authorName = '',
          authorEmail = '',
          authoredSec = '0',
          subject = '',
        ] = record.split('\x1f')
        const parents = parentsStr.split(' ').filter(Boolean)
        const authoredAt = Math.max(0, Number.parseInt(authoredSec, 10) * 1000 || 0)
        return {
          sha,
          shortSha: shortSha || sha.slice(0, 7),
          parents,
          subject,
          authorName,
          authorEmail,
          avatarHash: md5Hex(authorEmail),
          authoredAt,
        }
      })

      const graphRows = computeGitGraphLayout(parsedCommits)
      const windows = buildSessionTurnWindows(input.projectId, storage, events)

      const commits: GitCommitItem[] = parsedCommits
        .map((item, idx) => {
          const badges = [...(refsBySha.get(item.sha) ?? [])].sort((a, b) => {
            if (a.current && !b.current) return -1
            if (!a.current && b.current) return 1
            return 0
          })
          const session = matchSessionForTimestamp(item.authoredAt, windows)
          return {
            ...item,
            refs: badges,
            graph: graphRows[idx]!,
            ...(session ? { session } : {}),
          }
        })
        .slice(skip)

      return {
        isRepo: true,
        ...(currentBranch ? { currentBranch } : {}),
        branches,
        ...(remoteCommitUrlPrefix ? { remoteCommitUrlPrefix } : {}),
        working,
        commits,
        hasMore,
      }
    },

    async commitDetail({ projectId, sha: rawSha }) {
      const { git, root } = await requireGitAndProject(projectId)
      const sha = validateRevision(rawSha)

      if (sha === GIT_WORKING_TREE_REF) {
        const [statusRes, numstatHeadRes, numstatCachedRes, numstatWorkRes] = await Promise.all([
          git.run(['status', '--porcelain=v1', '-z'], { cwd: root, allowFail: true }),
          git.run(['diff', 'HEAD', '--numstat', '-z', '--'], { cwd: root, allowFail: true }),
          git.run(['diff', '--cached', '--numstat', '-z', '--'], { cwd: root, allowFail: true }),
          git.run(['diff', '--numstat', '-z', '--'], { cwd: root, allowFail: true }),
        ])
        const statsByPath = new Map<string, { added: number; removed: number; binary: boolean }>()
        const collectNumstat = (raw: string) => {
          const parts = raw.split('\0')
          for (let i = 0; i < parts.length; i += 1) {
            const line = parts[i]!
            if (!line) continue
            const tab1 = line.indexOf('\t')
            const tab2 = tab1 === -1 ? -1 : line.indexOf('\t', tab1 + 1)
            if (tab1 === -1 || tab2 === -1) continue
            const addStr = line.slice(0, tab1)
            const delStr = line.slice(tab1 + 1, tab2)
            let filePath = line.slice(tab2 + 1)
            // 重命名在 numstat -z 下路径为空，紧跟 oldPath 与 newPath 两个 NUL 项
            if (filePath === '' && i + 2 < parts.length) {
              filePath = parts[i + 2]!
              i += 2
            }
            const binary = addStr === '-' || delStr === '-'
            statsByPath.set(filePath, {
              added: binary ? 0 : Number.parseInt(addStr, 10) || 0,
              removed: binary ? 0 : Number.parseInt(delStr, 10) || 0,
              binary,
            })
          }
        }
        if (numstatHeadRes.code === 0) {
          collectNumstat(numstatHeadRes.stdout.toString('utf8'))
        } else {
          if (numstatCachedRes.code === 0) collectNumstat(numstatCachedRes.stdout.toString('utf8'))
          if (numstatWorkRes.code === 0) collectNumstat(numstatWorkRes.stdout.toString('utf8'))
        }

        const files: GitChangedFile[] = []
        if (statusRes.code === 0) {
          const tokens = statusRes.stdout.toString('utf8').split('\0')
          for (let i = 0; i < tokens.length; i += 1) {
            const token = tokens[i]!
            if (token.length < 4) continue
            const xy = token.slice(0, 2)
            if (xy === '!!') continue
            const filePath = token.slice(3)
            let oldPath: string | undefined
            if (xy.includes('R') || xy.includes('C')) {
              oldPath = tokens[i + 1]
              i += 1
            }
            const kind: FileChangeKind =
              xy === '??' || xy.includes('A') ? 'create' : xy.includes('D') ? 'delete' : 'modify'
            const stat = statsByPath.get(filePath)
            files.push({
              path: filePath,
              ...(oldPath ? { oldPath } : {}),
              kind,
              added: stat?.added ?? 0,
              removed: stat?.removed ?? 0,
              ...(stat?.binary ? { binary: true } : {}),
            })
          }
        }
        return { sha: GIT_WORKING_TREE_REF, files }
      }

      const [metaRes, statusRes, numstatRes] = await Promise.all([
        git.run(['show', '-s', '--format=%an%x1f%ae%x1f%at%x1f%B', sha, '--'], {
          cwd: root,
          allowFail: true,
        }),
        // `diff-tree` 对合并提交默认不输出任何文件；`show --first-parent` 统一按第一父提交比较，
        // 根部提交则与空树比较，与 `fileDiff` 的 `sha^1` 语义一致。
        git.run(['show', '--first-parent', '--format=', '--name-status', '-M', '-z', sha, '--'], {
          cwd: root,
          allowFail: true,
        }),
        git.run(['show', '--first-parent', '--format=', '--numstat', '-M', '-z', sha, '--'], {
          cwd: root,
          allowFail: true,
        }),
      ])

      if (metaRes.code !== 0) {
        throw new RpcError(GitLogErrorCode.Failed, { sha })
      }
      const [authorName = '', authorEmail = '', authoredSec = '0', message = ''] = metaRes.stdout
        .toString('utf8')
        .split('\x1f')
      const authoredAt = Math.max(0, Number.parseInt(authoredSec, 10) * 1000 || 0)

      const statsByPath = new Map<string, { added: number; removed: number; binary: boolean }>()
      if (numstatRes.code === 0) {
        const parts = numstatRes.stdout.toString('utf8').split('\0')
        for (let i = 0; i < parts.length; i += 1) {
          const line = parts[i]!
          if (!line) continue
          const tab1 = line.indexOf('\t')
          const tab2 = tab1 === -1 ? -1 : line.indexOf('\t', tab1 + 1)
          if (tab1 === -1 || tab2 === -1) continue
          const addStr = line.slice(0, tab1)
          const delStr = line.slice(tab1 + 1, tab2)
          let filePath = line.slice(tab2 + 1)
          if (filePath === '' && i + 2 < parts.length) {
            filePath = parts[i + 2]!
            i += 2
          }
          const binary = addStr === '-' || delStr === '-'
          statsByPath.set(filePath, {
            added: binary ? 0 : Number.parseInt(addStr, 10) || 0,
            removed: binary ? 0 : Number.parseInt(delStr, 10) || 0,
            binary,
          })
        }
      }

      const files: GitChangedFile[] = []
      if (statusRes.code === 0) {
        const tokens = statusRes.stdout.toString('utf8').split('\0').filter(Boolean)
        for (let i = 0; i < tokens.length; i += 1) {
          const status = tokens[i]!
          const code = status[0]
          let filePath = ''
          let oldPath: string | undefined
          if ((code === 'R' || code === 'C') && i + 2 < tokens.length) {
            oldPath = tokens[i + 1]!
            filePath = tokens[i + 2]!
            i += 2
          } else if (i + 1 < tokens.length) {
            filePath = tokens[i + 1]!
            i += 1
          }
          if (!filePath) continue
          const kind: FileChangeKind = code === 'A' ? 'create' : code === 'D' ? 'delete' : 'modify'
          const stat = statsByPath.get(filePath)
          files.push({
            path: filePath,
            ...(oldPath ? { oldPath } : {}),
            kind,
            added: stat?.added ?? 0,
            removed: stat?.removed ?? 0,
            ...(stat?.binary ? { binary: true } : {}),
          })
        }
      }

      return {
        sha,
        message: message.trimEnd(),
        authorName,
        authorEmail,
        authoredAt,
        files,
      }
    },

    async fileDiff({ projectId, sha: rawSha, path: rawPath, oldPath: rawOldPath }) {
      const { git, root } = await requireGitAndProject(projectId)
      const sha = validateRevision(rawSha)
      const relPath = normalizeRepoPath(rawPath)
      const oldRelPath = rawOldPath !== undefined ? normalizeRepoPath(rawOldPath) : relPath

      const readGitBlob = async (rev: string, file: string): Promise<Buffer | undefined> => {
        const res = await git.run(['show', `${rev}:${file}`], { cwd: root, allowFail: true })
        return res.code === 0 ? res.stdout : undefined
      }

      let beforeBuf: Buffer | undefined
      let afterBuf: Buffer | undefined

      if (sha === GIT_WORKING_TREE_REF) {
        beforeBuf = await readGitBlob('HEAD', oldRelPath)
        const candidate = path.resolve(root, ...relPath.split('/'))
        if (!sameOrInside(root, candidate)) {
          throw new RpcError(GitLogErrorCode.InvalidPath, { path: relPath })
        }
        try {
          const real = await fsp.realpath(candidate)
          if (!sameOrInside(root, real)) {
            throw new RpcError(GitLogErrorCode.InvalidPath, { path: relPath })
          }
          const stat = await fsp.stat(real)
          if (stat.size > MAX_DIFF_FILE_BYTES) return { state: 'too_large' }
          if (stat.isFile()) afterBuf = await fsp.readFile(real)
        } catch (error) {
          if (error instanceof RpcError) throw error
          // 文件已删除时 after 为空
        }
      } else {
        const parentCheck = await git.run(['rev-parse', '--verify', `${sha}^1`], {
          cwd: root,
          allowFail: true,
        })
        if (parentCheck.code === 0) {
          beforeBuf = await readGitBlob(`${sha}^1`, oldRelPath)
        }
        afterBuf = await readGitBlob(sha, relPath)
      }

      const beforeDecoded = beforeBuf
        ? decodeDiffBuffer(beforeBuf)
        : { ok: true as const, text: '' }
      if (!beforeDecoded.ok) return { state: beforeDecoded.reason }
      const afterDecoded = afterBuf ? decodeDiffBuffer(afterBuf) : { ok: true as const, text: '' }
      if (!afterDecoded.ok) return { state: afterDecoded.reason }

      return {
        state: 'ready',
        before: beforeDecoded.text,
        after: afterDecoded.text,
      }
    },
  }
}
