import type { SessionView, ToolCallView } from '@cairn/core'
import type { AutoFixJob, AutoFixStatus, PullRequestWatch } from '@cairn/protocol'
import {
  autoFixJobRunning,
  pickLatestJobForWatch,
  type AutoFixDisplayStatus,
} from './auto-fix-background.js'

export type PullRequestWatchWithNumber = PullRequestWatch & { readonly prNumber: number }

/** 与宿主 `watch_pull_request` 工具名一致；避免渲染进程引用 agent-host 源码。 */
export const WATCH_PULL_REQUEST_TOOL_NAME = 'watch_pull_request'

/** 会话里一次成功的 `watch_pull_request` 在对话里对应一张交接卡片。 */
export interface SessionAutoFixHandoff {
  /** 稳定键：优先 `watchId`，否则 `owner/repo#pr`。 */
  readonly key: string
  readonly turnId: string
  readonly repo: string
  readonly prNumber: number
}

export type AutoFixHandoffDisplayStatus = AutoFixDisplayStatus

export interface AutoFixHandoffTarget {
  readonly repo: string
  readonly prNumber: number
  readonly watchId: string | undefined
  readonly jobId: string | undefined
  readonly sessionId: string | undefined
}

export interface AutoFixSidebarSelection {
  readonly watchId: string | undefined
  readonly jobId: string | undefined
  readonly sessionId: string | undefined
  readonly repo: string | undefined
  readonly prNumber: number | undefined
}

export function parseWatchPullRequestInput(
  input: unknown,
): { readonly repo: string; readonly prNumber: number } | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const record = input as { repo?: unknown; prNumber?: unknown }
  if (typeof record.repo !== 'string' || record.repo.trim() === '') return undefined
  if (
    typeof record.prNumber !== 'number' ||
    !Number.isInteger(record.prNumber) ||
    record.prNumber < 1
  ) {
    return undefined
  }
  return { repo: record.repo.trim(), prNumber: record.prNumber }
}

function parseSuccessfulWatchTool(
  tool: ToolCallView,
): { readonly repo: string; readonly prNumber: number } | undefined {
  if (tool.name !== WATCH_PULL_REQUEST_TOOL_NAME) return undefined
  if (tool.status !== 'completed') return undefined
  if (tool.error !== undefined) return undefined
  return parseWatchPullRequestInput(tool.input)
}

/** 按 PR 定位监视；同一路径优先，否则任意路径下的同 PR（会话工作区与监视注册路径可能不同）。 */
export function findWatchForHandoff(
  handoff: Pick<SessionAutoFixHandoff, 'repo' | 'prNumber'>,
  watches: readonly PullRequestWatch[],
  projectPath: string | undefined,
): PullRequestWatchWithNumber | undefined {
  const matches = watches.filter(
    (watch): watch is PullRequestWatchWithNumber =>
      watch.repo === handoff.repo && watch.prNumber === handoff.prNumber,
  )
  if (matches.length === 0) return undefined
  if (projectPath !== undefined) {
    const sameProject = matches.find((watch) => watch.projectPath === projectPath)
    if (sameProject !== undefined) return sameProject
  }
  return matches[0]
}

export function resolveAutoFixHandoff(
  handoff: SessionAutoFixHandoff,
  autofix: AutoFixStatus | undefined,
  projectPath: string | undefined,
): {
  readonly watch: PullRequestWatch | undefined
  readonly latestJob: AutoFixJob | undefined
} {
  const watches = autofix?.watches ?? []
  const jobs = autofix?.jobs ?? []
  const watch =
    watches.find((item) => item.watchId === handoff.key) ??
    findWatchForHandoff(handoff, watches, projectPath)
  const latestJob = watch === undefined ? undefined : pickLatestJobForWatch(jobs, watch.watchId)
  return { watch, latestJob }
}

/** 从会话工具记录里收集本对话开启的 PR 监视（每张卡片对应一个 PR）。 */
export function sessionAutoFixHandoffs(
  view: SessionView,
  autofix: AutoFixStatus | undefined,
): readonly SessionAutoFixHandoff[] {
  const projectPath = view.info?.projectPath
  const watches = autofix?.watches ?? []
  const earliestByPr = new Map<
    string,
    { turnId: string; requestedAt: number; repo: string; prNumber: number }
  >()
  for (const tool of Object.values(view.tools ?? {})) {
    const parsed = parseSuccessfulWatchTool(tool)
    if (parsed === undefined || tool.turnId === undefined) continue
    const prKey = `${parsed.repo}#${parsed.prNumber}`
    const existing = earliestByPr.get(prKey)
    if (existing === undefined || tool.requestedAt < existing.requestedAt) {
      earliestByPr.set(prKey, {
        turnId: tool.turnId,
        requestedAt: tool.requestedAt,
        repo: parsed.repo,
        prNumber: parsed.prNumber,
      })
    }
  }
  const entries = [...earliestByPr.values()].sort((a, b) => a.requestedAt - b.requestedAt)
  const handoffs: SessionAutoFixHandoff[] = []
  for (const entry of entries) {
    const watch = findWatchForHandoff(entry, watches, projectPath)
    handoffs.push({
      key: watch?.watchId ?? `${entry.repo}#${entry.prNumber}`,
      turnId: entry.turnId,
      repo: entry.repo,
      prNumber: entry.prNumber,
    })
  }
  return handoffs
}

/** 本会话已开启监视、尚无运行中修复任务的后台 PR 监视。 */
export function sessionAutoFixIdleWatches(
  view: SessionView,
  autofix: AutoFixStatus | undefined,
): readonly PullRequestWatchWithNumber[] {
  if (!autofix?.watches?.length) return []
  const handoffs = sessionAutoFixHandoffs(view, autofix)
  const jobs = autofix.jobs ?? []
  const runningWatchIds = new Set(
    jobs.filter((job) => autoFixJobRunning(job.status)).map((job) => job.watchId),
  )
  const idle: PullRequestWatchWithNumber[] = []
  for (const handoff of handoffs) {
    const watch = findWatchForHandoff(handoff, autofix.watches, view.info?.projectPath)
    if (watch === undefined || !watch.enabled || runningWatchIds.has(watch.watchId)) continue
    idle.push(watch)
  }
  return idle
}

export function isHandoffWatchActive(watch: PullRequestWatch | undefined): boolean {
  return watch !== undefined && watch.enabled
}

export function autoFixHandoffDisplayStatus(
  watch: PullRequestWatch | undefined,
  latestJob: AutoFixJob | undefined,
  paused = false,
): AutoFixDisplayStatus {
  return autoFixStatusView(watch, latestJob, paused).status
}

export interface AutoFixStatusView {
  /** 主状态：有任务时跟随任务，否则是监视中/已暂停/已停止。 */
  readonly status: AutoFixDisplayStatus
  readonly stopped: boolean
  readonly paused: boolean
}

/** 聊天区交接卡与右侧面板共用的状态推导，避免同一张卡片/同一会话显示不同状态。 */
export function autoFixStatusView(
  watch: PullRequestWatch | undefined,
  latestJob: AutoFixJob | undefined,
  paused: boolean,
): AutoFixStatusView {
  const stopped = watch === undefined || !watch.enabled
  const status: AutoFixDisplayStatus =
    watch === undefined
      ? 'watch_stopped'
      : latestJob !== undefined
        ? latestJob.status
        : !watch.enabled
          ? 'watch_stopped'
          : paused
            ? 'watch_paused'
            : 'watching'
  return { status, stopped, paused }
}

export function resolveAutoFixPanelSelection(
  jobs: readonly AutoFixJob[] | undefined,
  target?: {
    readonly autoFixWatchId?: string | undefined
    readonly autoFixJobId?: string | undefined
    readonly autoFixSessionId?: string | undefined
    readonly autoFixRepo?: string | undefined
    readonly autoFixPrNumber?: number | undefined
  },
): AutoFixSidebarSelection {
  const list = jobs ?? []
  const jobFromWatch =
    target?.autoFixWatchId === undefined
      ? undefined
      : pickLatestJobForWatch(list, target.autoFixWatchId)
  let jobId = target?.autoFixJobId ?? jobFromWatch?.jobId
  if (
    target?.autoFixWatchId !== undefined &&
    jobId !== undefined &&
    jobFromWatch?.jobId !== jobId
  ) {
    const explicit = list.find((job) => job.jobId === jobId)
    if (explicit?.watchId !== target.autoFixWatchId) jobId = jobFromWatch?.jobId
  }
  let sessionId = target?.autoFixSessionId ?? jobFromWatch?.sessionId
  if (
    target?.autoFixWatchId !== undefined &&
    sessionId !== undefined &&
    jobFromWatch?.sessionId !== sessionId
  ) {
    const explicit = list.find((job) => job.sessionId === sessionId)
    if (explicit?.watchId !== target.autoFixWatchId) sessionId = jobFromWatch?.sessionId
  }
  return {
    watchId: target?.autoFixWatchId,
    jobId,
    sessionId,
    repo: target?.autoFixRepo,
    prNumber: target?.autoFixPrNumber,
  }
}

export function autoFixHandoffOpenTarget(
  handoff: SessionAutoFixHandoff,
  autofix: AutoFixStatus | undefined,
  projectPath: string | undefined,
): AutoFixHandoffTarget {
  const { watch, latestJob } = resolveAutoFixHandoff(handoff, autofix, projectPath)
  return {
    repo: handoff.repo,
    prNumber: handoff.prNumber,
    watchId: watch?.watchId,
    jobId: latestJob?.jobId,
    sessionId: latestJob?.sessionId,
  }
}

export function resolveWatchFromSelection(
  watches: readonly PullRequestWatch[],
  projectPath: string | undefined,
  selection: AutoFixSidebarSelection,
): PullRequestWatch | undefined {
  if (selection.watchId !== undefined) {
    const match = watches.find((watch) => watch.watchId === selection.watchId)
    if (match !== undefined) return match
  }
  if (selection.repo !== undefined && selection.prNumber !== undefined) {
    return findWatchForHandoff(
      { repo: selection.repo, prNumber: selection.prNumber },
      watches,
      projectPath,
    )
  }
  return undefined
}

export function autoFixHandoffSidebarActive(
  handoff: SessionAutoFixHandoff,
  autofix: AutoFixStatus | undefined,
  projectPath: string | undefined,
  panel: string | undefined,
  selection: AutoFixSidebarSelection,
): boolean {
  if (panel !== 'autofix') return false
  const target = autoFixHandoffOpenTarget(handoff, autofix, projectPath)
  if (
    selection.watchId !== undefined &&
    target.watchId !== undefined &&
    selection.watchId === target.watchId
  ) {
    return true
  }
  if (
    selection.repo !== undefined &&
    selection.prNumber !== undefined &&
    selection.repo === handoff.repo &&
    selection.prNumber === handoff.prNumber
  ) {
    return true
  }
  if (
    selection.jobId !== undefined &&
    target.jobId !== undefined &&
    selection.jobId === target.jobId
  ) {
    return true
  }
  if (
    selection.sessionId !== undefined &&
    target.sessionId !== undefined &&
    selection.sessionId === target.sessionId
  ) {
    return true
  }
  return false
}
