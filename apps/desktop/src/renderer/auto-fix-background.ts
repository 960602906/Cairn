import type { AutoFixJob, PullRequestWatch } from '@cairn/protocol'

export type AutoFixDisplayStatus = AutoFixJob['status'] | 'watching' | 'watch_stopped'

export const autoFixJobRunning = (status: AutoFixJob['status']) =>
  status === 'queued' || status === 'running' || status === 'pushed'

export interface AutoFixWatchGroup {
  readonly watchId: string
  readonly watch: PullRequestWatch | undefined
  /** 按尝试次数从新到旧。 */
  readonly jobs: readonly AutoFixJob[]
  readonly latest: AutoFixJob
  readonly running: boolean
  readonly startedAt: number
  readonly endedAt: number | undefined
  readonly durationMs: number | undefined
}

export function autoFixTone(status: AutoFixDisplayStatus): string {
  if (status === 'watch_stopped') return 'bg-sunk text-fg2'
  if (status === 'watching') return 'bg-sunk2 text-muted'
  if (status === 'passed') return 'bg-ok-soft text-ok'
  if (status === 'gave_up' || status === 'failed') return 'bg-danger-soft text-danger'
  if (status === 'cancelled') return 'bg-sunk text-fg2'
  if (status === 'queued') return 'bg-sunk2 text-muted'
  return 'bg-accent-soft text-accent'
}

export function watchTitle(watch: PullRequestWatch | undefined, watchId: string): string {
  if (watch === undefined) return watchId
  return watch.prNumber !== undefined
    ? `${watch.repo}#${watch.prNumber}`
    : `${watch.repo}:${watch.branch ?? ''}`
}

function buildAutoFixWatchGroups(
  byWatch: ReadonlyMap<string, readonly AutoFixJob[]>,
  watches: readonly PullRequestWatch[],
): AutoFixWatchGroup[] {
  const groups: AutoFixWatchGroup[] = []
  for (const [watchId, list] of byWatch) {
    const sorted = [...list].sort((a, b) => b.attempt - a.attempt || b.updatedAt - a.updatedAt)
    const latest = sorted[0]!
    const running = sorted.some((job) => autoFixJobRunning(job.status))
    const endedAt = running ? undefined : latest.updatedAt
    const durationMs =
      endedAt === undefined
        ? undefined
        : Math.max(0, endedAt - Math.min(...sorted.map((j) => j.createdAt)))
    groups.push({
      watchId,
      watch: watches.find((item) => item.watchId === watchId),
      jobs: sorted,
      latest,
      running,
      startedAt: Math.min(...sorted.map((j) => j.createdAt)),
      endedAt,
      durationMs,
    })
  }
  return groups
}

function splitAutoFixGroups(groups: readonly AutoFixWatchGroup[]): {
  readonly running: readonly AutoFixWatchGroup[]
  readonly finished: readonly AutoFixWatchGroup[]
} {
  const byRecency = (a: AutoFixWatchGroup, b: AutoFixWatchGroup) => b.endedAt! - a.endedAt!
  return {
    running: groups.filter((group) => group.running).sort((a, b) => a.startedAt - b.startedAt),
    finished: groups.filter((group) => !group.running).sort(byRecency),
  }
}

/** 把全部自动修复任务按 PR/分支分组，供活动中心使用。 */
export function groupAutoFixJobsForActivity(
  jobs: readonly AutoFixJob[],
  watches: readonly PullRequestWatch[],
): readonly AutoFixWatchGroup[] {
  const byWatch = new Map<string, AutoFixJob[]>()
  for (const job of jobs) {
    if (watches.find((item) => item.watchId === job.watchId) === undefined) continue
    const list = byWatch.get(job.watchId)
    if (list) list.push(job)
    else byWatch.set(job.watchId, [job])
  }
  const { running, finished } = splitAutoFixGroups(buildAutoFixWatchGroups(byWatch, watches))
  return [...running, ...finished]
}

/** 把属于当前视图的后台自动修复任务按 PR/分支分组。 */
export function groupAutoFixJobs(
  jobs: readonly AutoFixJob[],
  watches: readonly PullRequestWatch[],
  context: {
    readonly sessionId: string
    readonly projectPath: string | undefined
  },
): {
  readonly running: readonly AutoFixWatchGroup[]
  readonly finished: readonly AutoFixWatchGroup[]
} {
  const byWatch = new Map<string, AutoFixJob[]>()
  for (const job of jobs) {
    const watch = watches.find((item) => item.watchId === job.watchId)
    const sameSession = job.sessionId === context.sessionId
    const sameProject =
      watch !== undefined &&
      context.projectPath !== undefined &&
      watch.projectPath === context.projectPath
    if (!sameSession && !sameProject) continue
    const list = byWatch.get(job.watchId)
    if (list) list.push(job)
    else byWatch.set(job.watchId, [job])
  }
  return splitAutoFixGroups(buildAutoFixWatchGroups(byWatch, watches))
}

export function pickLatestJobForWatch(
  jobs: readonly AutoFixJob[],
  watchId: string,
): AutoFixJob | undefined {
  let latest: AutoFixJob | undefined
  for (const job of jobs) {
    if (job.watchId !== watchId) continue
    if (
      latest === undefined ||
      job.attempt > latest.attempt ||
      (job.attempt === latest.attempt && job.updatedAt > latest.updatedAt)
    ) {
      latest = job
    }
  }
  return latest
}

export function pickAutoFixJob(
  jobs: readonly AutoFixJob[],
  preferred?: {
    readonly sessionId?: string | undefined
    readonly jobId?: string | undefined
    readonly watchId?: string | undefined
  },
): AutoFixJob | undefined {
  if (jobs.length === 0) return undefined
  if (preferred?.watchId !== undefined) {
    const fromWatch = pickLatestJobForWatch(jobs, preferred.watchId)
    if (fromWatch) return fromWatch
    if (preferred.jobId !== undefined) {
      const explicit = jobs.find((job) => job.jobId === preferred.jobId)
      if (explicit?.watchId === preferred.watchId) return explicit
    }
    return undefined
  }
  if (preferred?.jobId !== undefined) {
    const match = jobs.find((job) => job.jobId === preferred.jobId)
    if (match) return match
  }
  if (preferred?.sessionId !== undefined) {
    const match = jobs.find((job) => job.sessionId === preferred.sessionId)
    if (match) return match
  }
  if (preferred?.watchId !== undefined) return undefined
  return jobs[0]
}
