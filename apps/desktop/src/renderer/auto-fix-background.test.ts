import { describe, expect, it } from 'vitest'
import type { AutoFixJob, PullRequestWatch } from '@cairn/protocol'
import { groupAutoFixJobs, pickAutoFixJob } from './auto-fix-background.js'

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
  })

  it('ignores jobs outside the session and project', () => {
    const jobs = [job({ jobId: 'jx', attempt: 1, status: 'running', sessionId: 'remote' })]
    const otherWatch = { ...watch, watchId: 'w2', projectPath: '/else' }
    expect(
      groupAutoFixJobs(jobs, [otherWatch], { sessionId: 'host', projectPath: '/work/demo' })
        .running,
    ).toHaveLength(0)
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
})

describe('pickAutoFixJob', () => {
  it('prefers job id then session id', () => {
    const jobs = [
      job({ jobId: 'j1', attempt: 1, status: 'passed' }),
      job({ jobId: 'j2', attempt: 2, status: 'pushed' }),
    ]
    expect(pickAutoFixJob(jobs, { jobId: 'j1' })?.jobId).toBe('j1')
    expect(pickAutoFixJob(jobs, { sessionId: 's-fix-2' })?.jobId).toBe('j2')
    expect(pickAutoFixJob([], { jobId: 'j1' })).toBeUndefined()
  })
})
