import { describe, expect, it } from 'vitest'
import type { GithubPullRequest } from './github.js'
import {
  pullRequestHeadChecksPass,
  pullRequestHeadUpToDateWithBase,
  pullRequestMergeEligible,
  pullRequestPushVerified,
} from './github-merge-gate.js'

const basePull: GithubPullRequest = {
  repo: 'o/r',
  number: 1,
  title: 'T',
  url: 'https://github.com/o/r/pull/1',
  state: 'open',
  draft: false,
  headRef: 'feat',
  headSha: 'head1',
  baseRef: 'main',
  baseSha: 'base1',
  mergeableState: 'clean',
  checks: [
    { id: 1, name: 'linux', status: 'completed', conclusion: 'success' },
    { id: 2, name: 'win', status: 'completed', conclusion: 'success' },
  ],
}

describe('pullRequestHeadChecksPass', () => {
  it('rejects empty, pending, failed, and skipped check lists', () => {
    expect(pullRequestHeadChecksPass({ ...basePull, checks: [] })).toBe(false)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [{ id: 1, name: 'x', status: 'in_progress', conclusion: undefined }],
      }),
    ).toBe(false)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [{ id: 1, name: 'x', status: 'completed', conclusion: undefined }],
      }),
    ).toBe(false)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [{ id: 1, name: 'x', status: 'completed', conclusion: 'failure' }],
      }),
    ).toBe(false)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [{ id: 1, name: 'x', status: 'completed', conclusion: 'cancelled' }],
      }),
    ).toBe(false)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [{ id: 1, name: 'x', status: 'completed', conclusion: 'action_required' }],
      }),
    ).toBe(false)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [{ id: 1, name: 'x', status: 'completed', conclusion: 'skipped' }],
      }),
    ).toBe(false)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [
          { id: 1, name: 'neutral', status: 'completed', conclusion: 'neutral' },
          { id: 2, name: 'linux', status: 'completed', conclusion: 'success' },
        ],
      }),
    ).toBe(true)
    expect(
      pullRequestHeadChecksPass({
        ...basePull,
        checks: [
          {
            id: 1,
            name: 'x',
            status: 'completed',
            conclusion: 'unexpected' as unknown as 'success',
          },
        ],
      }),
    ).toBe(false)
    expect(pullRequestHeadChecksPass(basePull)).toBe(true)
  })
})

describe('pullRequestHeadUpToDateWithBase', () => {
  it('requires baseSha and rejects behind/unknown mergeable states', () => {
    expect(pullRequestHeadUpToDateWithBase({ ...basePull, baseSha: undefined })).toBe(false)
    expect(pullRequestHeadUpToDateWithBase({ ...basePull, mergeableState: 'behind' })).toBe(false)
    expect(pullRequestHeadUpToDateWithBase({ ...basePull, mergeableState: 'unknown' })).toBe(false)
    expect(pullRequestHeadUpToDateWithBase({ ...basePull, mergeableState: 'dirty' })).toBe(true)
    expect(pullRequestHeadUpToDateWithBase({ ...basePull, mergeableState: undefined })).toBe(true)
    expect(pullRequestHeadUpToDateWithBase(basePull)).toBe(true)
  })
})

describe('pullRequestMergeEligible', () => {
  it('does not treat mergeable clean alone as eligible without checks and base', () => {
    expect(
      pullRequestMergeEligible({
        ...basePull,
        baseSha: undefined,
        mergeableState: 'clean',
        checks: [],
      }),
    ).toBe(false)
    expect(
      pullRequestMergeEligible({
        ...basePull,
        mergeableState: 'clean',
        checks: [{ id: 1, name: 'old', status: 'completed', conclusion: 'success' }],
      }),
    ).toBe(true)
    expect(pullRequestMergeEligible({ ...basePull, state: 'closed' })).toBe(false)
    expect(pullRequestMergeEligible({ ...basePull, draft: true })).toBe(false)
    expect(pullRequestMergeEligible({ ...basePull, mergeableState: 'dirty' })).toBe(false)
    expect(pullRequestMergeEligible({ ...basePull, mergeableState: 'blocked' })).toBe(true)
    expect(
      pullRequestMergeEligible({
        ...basePull,
        checks: [{ id: 1, name: 'q', status: 'queued', conclusion: undefined }],
      }),
    ).toBe(false)
  })

  it('matches push verification helper', () => {
    expect(pullRequestPushVerified(basePull)).toBe(pullRequestMergeEligible(basePull))
  })
})
