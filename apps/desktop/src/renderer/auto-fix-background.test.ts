import { describe, expect, it } from 'vitest'
import type { AutoFixJob, PullRequestWatch } from '@cairn/protocol'
import {
  autoFixJobRunning,
  autoFixTone,
  groupAutoFixJobs,
  groupAutoFixJobsForActivity,
  pickAutoFixJob,
  pickLatestJobForWatch,
  watchTitle,
} from './auto-fix-background.js'

const watch: PullRequestWatch = {
  watchId: 'w1',
  repo: 'owner/repo',
  prNumber: 366,
  projectPath: '/work/demo',
  triggers: ['ci'],
  maxAttempts: 3,
  enabled: true,
  attempts: 2,
  createdAt: 1,
}

const job = (
  patch: Partial<AutoFixJob> & Pick<AutoFixJob, 'jobId' | 'attempt' | 'status'>,
): AutoFixJob => ({
  watchId: 'w1',
  sessionId: `s-fix-${patch.attempt}`,
  trigger: 'ci',
  signature: 'sig',
  createdAt: patch.attempt * 1_000,
  updatedAt: patch.attempt * 1_000 + 500,
  ...patch,
})

describe('autoFixTone', () => {
  it('maps display statuses to badge classes', () => {
    expect(autoFixTone('watch_stopped')).toContain('bg-sunk')
    expect(autoFixTone('watching')).toContain('bg-sunk2')
    expect(autoFixTone('passed')).toContain('bg-ok-soft')
    expect(autoFixTone('failed')).toContain('bg-danger-soft')
    expect(autoFixTone('gave_up')).toContain('bg-danger-soft')
    expect(autoFixTone('cancelled')).toContain('bg-sunk')
    expect(autoFixTone('queued')).toContain('bg-sunk2')
    expect(autoFixTone('running')).toContain('bg-accent-soft')
    expect(autoFixTone('pushed')).toContain('bg-accent-soft')
  })
})

describe('watchTitle', () => {
  it('formats missing watch, PR, and branch targets', () => {
    expect(watchTitle(undefined, 'gone')).toBe('gone')
    expect(watchTitle(watch, 'w1')).toBe('owner/repo#366')
    expect(watchTitle({ ...watch, prNumber: undefined, branch: 'feat/x' }, 'w1')).toBe(
      'owner/repo:feat/x',
    )
    expect(watchTitle({ ...watch, prNumber: undefined, branch: undefined }, 'w1')).toBe(
      'owner/repo:',
    )
  })
})

describe('autoFixJobRunning', () => {
  it('treats queued, running, and pushed as active', () => {
    expect(autoFixJobRunning('queued')).toBe(true)
    expect(autoFixJobRunning('running')).toBe(true)
    expect(autoFixJobRunning('pushed')).toBe(true)
    expect(autoFixJobRunning('passed')).toBe(false)
    expect(autoFixJobRunning('failed')).toBe(false)
  })
})

describe('groupAutoFixJobs', () => {
  it('groups attempts under one watch and keeps running PR out of finished', () => {
    const jobs = [
      job({ jobId: 'j1', attempt: 1, status: 'passed', sessionId: 's1' }),
      job({ jobId: 'j2', attempt: 2, status: 'pushed', sessionId: 's2' }),
    ]
    const grouped = groupAutoFixJobs(jobs, [watch], {
      sessionId: 'host',
      projectPath: '/work/demo',
    })
    expect(grouped.running).toHaveLength(1)
    expect(grouped.finished).toHaveLength(0)
    expect(grouped.running[0]?.jobs.map((j) => j.attempt)).toEqual([2, 1])
    expect(grouped.running[0]?.latest.jobId).toBe('j2')
    expect(grouped.running[0]?.durationMs).toBeUndefined()
  })

  it('includes jobs tied to the repair session even without a project path', () => {
    const jobs = [job({ jobId: 'j1', attempt: 1, status: 'running', sessionId: 'repair' })]
    expect(
      groupAutoFixJobs(jobs, [], { sessionId: 'repair', projectPath: undefined }).running,
    ).toHaveLength(1)
  })

  it('ignores jobs outside the session and project', () => {
    const jobs = [job({ jobId: 'jx', attempt: 1, status: 'running', sessionId: 'remote' })]
    const otherWatch = { ...watch, watchId: 'w2', projectPath: '/else' }
    expect(
      groupAutoFixJobs(jobs, [otherWatch], { sessionId: 'host', projectPath: '/work/demo' })
        .running,
    ).toHaveLength(0)
  })

  it('merges multiple watches and sorts finished groups by recency', () => {
    const w2 = { ...watch, watchId: 'w2', prNumber: 9 }
    const jobs = [
      job({ jobId: 'a', attempt: 1, status: 'passed', sessionId: 's1', watchId: 'w1' }),
      {
        ...job({ jobId: 'b', attempt: 1, status: 'failed', sessionId: 's2' }),
        watchId: 'w2',
        updatedAt: 9_000,
        createdAt: 8_000,
      },
    ]
    const grouped = groupAutoFixJobs(jobs, [watch, w2], {
      sessionId: 'host',
      projectPath: '/work/demo',
    })
    expect(grouped.finished.map((g) => g.watchId)).toEqual(['w2', 'w1'])
    expect(grouped.finished[0]?.durationMs).toBe(1_000)
  })

  it('lists finished groups when no attempt is still active', () => {
    const jobs = [job({ jobId: 'j3', attempt: 3, status: 'failed', sessionId: 's3' })]
    const grouped = groupAutoFixJobs(jobs, [watch], {
      sessionId: 'host',
      projectPath: '/work/demo',
    })
    expect(grouped.running).toHaveLength(0)
    expect(grouped.finished).toHaveLength(1)
  })

  it('breaks attempt ties by updatedAt when sorting jobs in a group', () => {
    const jobs = [
      {
        ...job({ jobId: 'j1', attempt: 2, status: 'passed' }),
        updatedAt: 100,
        createdAt: 10,
      },
      {
        ...job({ jobId: 'j2', attempt: 2, status: 'failed' }),
        updatedAt: 200,
        createdAt: 20,
      },
    ]
    const grouped = groupAutoFixJobs(jobs, [watch], {
      sessionId: 'host',
      projectPath: '/work/demo',
    })
    expect(grouped.finished[0]?.latest.jobId).toBe('j2')
  })
})

describe('groupAutoFixJobsForActivity', () => {
  it('groups all attempts for a watch without session scoping', () => {
    const jobs = [
      job({ jobId: 'j1', attempt: 1, status: 'failed', sessionId: 's1' }),
      job({ jobId: 'j2', attempt: 2, status: 'failed', sessionId: 's2' }),
    ]
    const groups = groupAutoFixJobsForActivity(jobs, [watch])
    expect(groups).toHaveLength(1)
    expect(groups[0]?.jobs.map((row) => row.attempt)).toEqual([2, 1])
    expect(groups[0]?.latest.jobId).toBe('j2')
  })

  it('drops jobs whose watch no longer exists and sorts running before finished', () => {
    const w2 = { ...watch, watchId: 'w2', prNumber: 9 }
    const jobs = [
      job({ jobId: 'j-run', attempt: 1, status: 'running', sessionId: 's-run' }),
      {
        ...job({ jobId: 'j-done', attempt: 1, status: 'passed', sessionId: 's-done' }),
        watchId: 'w2',
        updatedAt: 5_000,
      },
      {
        ...job({ jobId: 'j-orphan', attempt: 1, status: 'failed', sessionId: 's-x' }),
        watchId: 'missing',
      },
    ]
    const groups = groupAutoFixJobsForActivity(jobs, [watch, w2])
    expect(groups.map((g) => g.watchId)).toEqual(['w1', 'w2'])
    expect(groups[0]?.running).toBe(true)
    expect(groups[1]?.running).toBe(false)
  })
})

describe('pickLatestJobForWatch', () => {
  it('returns the newest job for a watch', () => {
    const jobs = [
      { ...job({ jobId: 'j2', watchId: 'w1', attempt: 2, status: 'running' }), updatedAt: 10 },
      job({ jobId: 'j1', watchId: 'w1', attempt: 1, status: 'passed' }),
      { ...job({ jobId: 'j2-newer', watchId: 'w1', attempt: 2, status: 'pushed' }), updatedAt: 20 },
      { ...job({ jobId: 'j2-older', watchId: 'w1', attempt: 2, status: 'failed' }), updatedAt: 5 },
      job({ jobId: 'j3', watchId: 'w2', attempt: 1, status: 'queued' }),
    ]
    expect(pickLatestJobForWatch(jobs, 'w1')?.jobId).toBe('j2-newer')
    expect(pickLatestJobForWatch(jobs, 'missing')).toBeUndefined()
  })

  it('prefers a newer cycle after attempts were reset', () => {
    const jobs = [
      {
        ...job({ jobId: 'old-gave-up', attempt: 3, status: 'gave_up' }),
        createdAt: 1_000,
        updatedAt: 2_000,
      },
      {
        ...job({ jobId: 'new-running', attempt: 1, status: 'running' }),
        createdAt: 3_000,
        updatedAt: 3_500,
      },
    ]
    expect(pickLatestJobForWatch(jobs, 'w1')?.jobId).toBe('new-running')
    const groups = groupAutoFixJobs(jobs, [watch], { sessionId: 'host', projectPath: '/work/demo' })
    expect(groups.running[0]?.latest.jobId).toBe('new-running')
    expect(groups.running[0]?.jobs.map((item) => item.jobId)).toEqual([
      'new-running',
      'old-gave-up',
    ])
  })
})

describe('pickAutoFixJob', () => {
  it('prefers watch id, then job id, then session id and falls back to the newest row', () => {
    const jobs = [
      job({ jobId: 'j1', attempt: 1, status: 'passed' }),
      job({ jobId: 'j2', attempt: 2, status: 'pushed' }),
    ]
    expect(pickAutoFixJob(jobs, { watchId: 'w1' })?.jobId).toBe('j2')
    expect(pickAutoFixJob(jobs, { jobId: 'j1' })?.jobId).toBe('j1')
    expect(pickAutoFixJob(jobs, { watchId: 'missing', jobId: 'j1' })).toBeUndefined()
    expect(pickAutoFixJob(jobs, { jobId: 'j1' })?.jobId).toBe('j1')
    expect(pickAutoFixJob(jobs, { jobId: 'missing', sessionId: 's-fix-2' })?.jobId).toBe('j2')
    expect(pickAutoFixJob(jobs, { jobId: 'missing', sessionId: 'missing' })?.jobId).toBe('j1')
    expect(pickAutoFixJob([], { jobId: 'j1' })).toBeUndefined()
    expect(pickAutoFixJob(jobs)).toBe(jobs[0])
  })

  it('accepts an explicit job when it belongs to the selected watch', () => {
    const jobs = [
      job({ jobId: 'j1', watchId: 'w1', sessionId: 's1', attempt: 1, status: 'running' }),
    ]
    expect(pickAutoFixJob(jobs, { watchId: 'w1', jobId: 'j1' })?.jobId).toBe('j1')
  })

  it('does not reuse another watch job when the selected watch has no attempts', () => {
    const jobs = [
      job({
        jobId: 'j-old',
        watchId: 'w-old',
        sessionId: 's-old',
        status: 'failed',
        attempt: 1,
      }),
      job({ jobId: 'j2', watchId: 'w1', sessionId: 's-fix-2', attempt: 2, status: 'pushed' }),
    ]
    expect(
      pickAutoFixJob(jobs, { watchId: 'w-new', sessionId: 's-old', jobId: 'j-missing' }),
    ).toBeUndefined()
    expect(pickAutoFixJob(jobs, { watchId: 'w-new' })).toBeUndefined()
    expect(pickAutoFixJob(jobs, { watchId: 'w-new', jobId: 'j-old' })).toBeUndefined()
  })

  it('returns undefined when the watch list is empty', () => {
    expect(pickAutoFixJob([], { watchId: 'w1' })).toBeUndefined()
    expect(pickAutoFixJob([], { jobId: 'j1' })).toBeUndefined()
  })
})
