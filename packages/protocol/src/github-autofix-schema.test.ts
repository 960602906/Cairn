import { describe, expect, it } from 'vitest'
import {
  AutoFixMergeErrorCode,
  AutoFixStatus,
  GithubPullRequest,
  PullRequestWatch,
} from './github.js'

describe('autofix protocol schemas', () => {
  it('accepts merge-gate and post-merge pull request fields', () => {
    const pull = GithubPullRequest.parse({
      repo: 'o/r',
      number: 12,
      title: 'Fix',
      url: 'https://github.com/o/r/pull/12',
      state: 'closed',
      merged: true,
      draft: false,
      headRef: 'fix',
      headSha: 'abcdef1234567890',
      headRepo: 'o/r',
      baseRef: 'main',
      baseSha: '0000000000000000000000000000000000000001',
      mergeCommitSha: '1111111111111111111111111111111111',
      nodeId: 'PR_kwDO',
      mergeableState: 'clean',
      checks: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' }],
    })
    expect(pull.merged).toBe(true)
    expect(pull.mergeCommitSha).toBe('1111111111111111111111111111111111')
  })

  it('parses watches that continue monitoring after merge', () => {
    const watch = PullRequestWatch.parse({
      watchId: 'w1',
      repo: 'o/r',
      prNumber: 12,
      projectPath: '/work',
      triggers: ['ci'],
      maxAttempts: 3,
      enabled: true,
      attempts: 0,
      postMergeSha: '2222222222222222222222222222222222',
      createdAt: 1,
    })
    expect(watch.postMergeSha).toBe('2222222222222222222222222222222222')
  })

  it('includes merge RPC error codes in autofix status', () => {
    expect(AutoFixMergeErrorCode.NotEligible).toBe('autofix.merge_not_eligible')
    expect(
      AutoFixStatus.parse({
        paused: false,
        watches: [],
        jobs: [],
      }).jobs,
    ).toEqual([])
  })
})
