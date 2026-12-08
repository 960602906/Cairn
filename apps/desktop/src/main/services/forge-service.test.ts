import { describe, expect, it, vi } from 'vitest'
import { createForgeService } from './forge-service.js'
import type { GithubService } from './github-service.js'

const makeStub = (tag: string, includeOptional = true): GithubService => ({
  pullRequest: vi.fn(async ({ repo, number }: { repo: string; number: number }) => ({
    repo,
    number,
    title: tag,
    url: `https://${tag}/${repo}/${number}`,
    state: 'open' as const,
    draft: false,
    headRef: 'feat/x',
    headSha: 'abc1234',
    baseRef: 'main',
    checks: [],
  })),
  checkLog: vi.fn(async () => ({ text: tag, truncated: false })),
  reviewComments: vi.fn(async () => [{ id: 1, author: tag, body: 'comment' }]),
  commitCheckRuns: vi.fn(async () => []),
  mergePullRequest: vi.fn(async () => ({ sha: 'abc1234' })),
  enablePullRequestAutoMerge: vi.fn(async () => undefined),
  ...(includeOptional
    ? {
        allComments: vi.fn(async () => [
          { id: 1, author: tag, body: 'all', source: 'issue' as const },
        ]),
        openPullRequestByBranch: vi.fn(async () => ({
          number: 5,
          title: tag,
          draft: false,
          headRef: 'feat/x',
        })),
      }
    : {}),
})

describe('forge service router', () => {
  it('routes GitHub, GitLab, custom domains by token availability, and NotConnected', async () => {
    const github = makeStub('gh')
    const gitlab = makeStub('gl', false)
    const forge = createForgeService({
      github,
      gitlab,
      hasGithubToken: async (host) => (host === 'ghe.internal' ? 'gh-tok' : undefined),
      hasGitlabToken: async (host) => (host === 'gl.internal' ? 'gl-tok' : undefined),
    })

    await expect(forge.pullRequest({ repo: 'o/r', number: 1 })).resolves.toMatchObject({
      title: 'gh',
    })
    await expect(
      forge.pullRequest({ repo: 'o/r', number: 1, host: 'gitlab.com' }),
    ).resolves.toMatchObject({ title: 'gl' })
    await expect(
      forge.openPullRequestByBranch!({
        repo: 'o/r',
        headBranch: 'feat/x',
        host: 'github.corp.com',
      }),
    ).resolves.toMatchObject({ title: 'gh' })

    // Unknown hosts probe GitLab -> GitHub -> NotConnected
    await expect(
      forge.checkLog({ repo: 'o/r', checkRunId: 9, host: 'gl.internal' }),
    ).resolves.toEqual({ text: 'gl', truncated: false })
    await expect(
      forge.reviewComments({ repo: 'o/r', number: 1, host: 'ghe.internal' }),
    ).resolves.toEqual([{ id: 1, author: 'gh', body: 'comment' }])
    await expect(
      forge.allComments!({ repo: 'o/r', number: 1, host: 'gl.internal' }),
    ).resolves.toEqual([{ id: 1, author: 'gl', body: 'comment' }])
    await expect(forge.allComments!({ repo: 'o/r', number: 1 })).resolves.toEqual([
      { id: 1, author: 'gh', body: 'all', source: 'issue' },
    ])
    await expect(
      forge.commitCheckRuns({ repo: 'o/r', sha: 'deadbeef', host: 'gitlab.com' }),
    ).resolves.toEqual([])
    await expect(forge.mergePullRequest({ repo: 'o/r', number: 1 })).resolves.toEqual({
      sha: 'abc1234',
    })
    await expect(
      forge.enablePullRequestAutoMerge({ repo: 'o/r', number: 1, host: 'github.corp.com' }),
    ).resolves.toBeUndefined()

    await expect(
      forge.pullRequest({ repo: 'o/r', number: 1, host: 'git.private.local' }),
    ).rejects.toMatchObject({ code: 'github.not_connected' })
  })

  it('uses the same host routing for push tokens', async () => {
    const github = makeStub('gh')
    const gitlab = makeStub('gl', false)
    const forge = createForgeService({
      github,
      gitlab,
      hasGithubToken: async (host) => (host === 'ghe.internal' ? 'gh-tok' : undefined),
      hasGitlabToken: async (host) => (host === 'gl.internal' ? 'gl-tok' : undefined),
    })

    await expect(forge.resolveToken('gl.internal')).resolves.toBe('gl-tok')
    await expect(forge.resolveToken('ghe.internal')).resolves.toBe('gh-tok')
    await expect(forge.resolveToken('gitlab.com')).resolves.toBeUndefined()
    await expect(forge.resolveToken('git.private.local')).rejects.toMatchObject({
      code: 'github.not_connected',
    })
  })
})
