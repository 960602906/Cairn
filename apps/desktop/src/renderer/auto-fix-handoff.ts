import type { SessionView, ToolCallView } from '@cairn/core'
import type { AutoFixJob, AutoFixStatus, PullRequestWatch } from '@cairn/protocol'

/** 与宿主 `watch_pull_request` 工具名一致；避免渲染进程引用 agent-host 源码。 */
export const WATCH_PULL_REQUEST_TOOL_NAME = 'watch_pull_request'
import {
  autoFixJobRunning,
  pickLatestJobForWatch,
  type AutoFixDisplayStatus,
} from './auto-fix-background.js'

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
  readonly watchId: string | undefined
  readonly jobId: string | undefined
  readonly sessionId: string | undefined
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

function isSuccessfulWatchTool(tool: ToolCallView): boolean {
  if (tool.name !== WATCH_PULL_REQUEST_TOOL_NAME) return false
  if (tool.status !== 'completed') return false
  if (tool.error !== undefined) return false
  return parseWatchPullRequestInput(tool.input) !== undefined
}

export function findWatchForHandoff(
  handoff: Pick<SessionAutoFixHandoff, 'repo' | 'prNumber'>,
  watches: readonly PullRequestWatch[],
  projectPath: string | undefined,
): PullRequestWatch | undefined {
  return watches.find(
    (watch) =>
      watch.repo === handoff.repo &&
      watch.prNumber === handoff.prNumber &&
      (projectPath === undefined || watch.projectPath === projectPath),
  )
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
  for (const tool of Object.values(view.tools)) {
    if (!isSuccessfulWatchTool(tool) || tool.turnId === undefined) continue
    const parsed = parseWatchPullRequestInput(tool.input)
    if (parsed === undefined) continue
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
  const handoffs: SessionAutoFixHandoff[] = []
  for (const entry of earliestByPr.values()) {
    const watch = findWatchForHandoff(entry, watches, projectPath)
    handoffs.push({
      key: watch?.watchId ?? `${entry.repo}#${entry.prNumber}`,
      turnId: entry.turnId,
      repo: entry.repo,
      prNumber: entry.prNumber,
    })
  }
  return handoffs.sort((a, b) => {
    const toolA = Object.values(view.tools).find(
      (tool) =>
        isSuccessfulWatchTool(tool) &&
        tool.turnId === a.turnId &&
        parseWatchPullRequestInput(tool.input)?.repo === a.repo &&
        parseWatchPullRequestInput(tool.input)?.prNumber === a.prNumber,
    )
    const toolB = Object.values(view.tools).find(
      (tool) =>
        isSuccessfulWatchTool(tool) &&
        tool.turnId === b.turnId &&
        parseWatchPullRequestInput(tool.input)?.repo === b.repo &&
        parseWatchPullRequestInput(tool.input)?.prNumber === b.prNumber,
    )
    return (toolA?.requestedAt ?? 0) - (toolB?.requestedAt ?? 0)
  })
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

export function autoFixHandoffDisplayStatus(
  watch: PullRequestWatch | undefined,
  latestJob: AutoFixJob | undefined,
): AutoFixDisplayStatus {
  if (latestJob === undefined) return 'watching'
  if (autoFixJobRunning(latestJob.status)) return latestJob.status
  return latestJob.status
}

export function autoFixHandoffOpenTarget(
  handoff: SessionAutoFixHandoff,
  autofix: AutoFixStatus | undefined,
  projectPath: string | undefined,
): AutoFixHandoffTarget {
  const { watch, latestJob } = resolveAutoFixHandoff(handoff, autofix, projectPath)
  return {
    watchId: watch?.watchId,
    jobId: latestJob?.jobId,
    sessionId: latestJob?.sessionId,
  }
}

export function autoFixHandoffSidebarActive(
  handoff: SessionAutoFixHandoff,
  autofix: AutoFixStatus | undefined,
  projectPath: string | undefined,
  panel: string | undefined,
  selection: {
    readonly watchId: string | undefined
    readonly jobId: string | undefined
    readonly sessionId: string | undefined
  },
): boolean {
  if (panel !== 'autofix') return false
  const target = autoFixHandoffOpenTarget(handoff, autofix, projectPath)
  if (selection.watchId !== undefined && target.watchId !== undefined) {
    return selection.watchId === target.watchId
  }
  if (selection.jobId !== undefined && target.jobId !== undefined) {
    return selection.jobId === target.jobId
  }
  if (selection.sessionId !== undefined && target.sessionId !== undefined) {
    return selection.sessionId === target.sessionId
  }
  return false
}
