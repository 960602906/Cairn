import { describe, expect, it, vi } from 'vitest'
import { createGitlabService, createGitlabTokenResolver } from './gitlab-service.js'

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('gitlab service', () => {
  it('resolves tokens from GITLAB_TOKEN, GL_TOKEN, or git credential fill with cache', async () => {
    const fromGitlab = createGitlabTokenResolver({
      env: { GITLAB_TOKEN: 'gl-1', GL_TOKEN: 'gl-2' },
    })
    await expect(fromGitlab()).resolves.toBe('gl-1')

    const fromGl = createGitlabTokenResolver({ env: { GL_TOKEN: 'gl-2' } })
    await expect(fromGl()).resolves.toBe('gl-2')

    const readCred = vi.fn(async (host: string) =>
      host === 'git.corp.com' ? 'cred-tok' : undefined,
    )
    const fromCred = createGitlabTokenResolver({ env: {}, readGitCredential: readCred })
    await expect(fromCred('git.corp.com')).resolves.toBe('cred-tok')
    await expect(fromCred('git.corp.com')).resolves.toBe('cred-tok')
    expect(readCred).toHaveBeenCalledTimes(1)

    const empty = createGitlabTokenResolver({ env: {} })
    await expect(empty()).resolves.toBeUndefined()
  })

  it('reads open merge requests, pipeline jobs, traces, and notes across nested groups', async () => {
    const calls: string[] = []
    const svc = createGitlabService({
      resolveToken: async () => 'gl-token',
      fetchImpl: async (input) => {
        calls.push(input)
        if (input.includes('/merge_requests?')) {
          return json([
            { iid: 'bad' },
            { iid: 2, draft: true, source_branch: 'feat/a' },
            { iid: 3, work_in_progress: true, source_branch: 'feat/a' },
            { iid: 4, source_branch: 'feat/a', source_project_id: 1, target_project_id: 2 },
            {
              iid: 9,
              title: 'Fix login',
              draft: false,
              source_branch: 'feat/a',
              source_project_id: 1,
              target_project_id: 1,
            },
          ])
        }
        if (input.endsWith('/merge_requests/9')) {
          return json({
            iid: 9,
            title: 'Fix login',
            web_url: 'https://git.corp.com/team/sub/app/-/merge_requests/9',
            state: 'opened',
            draft: false,
            source_branch: 'feat/a',
            target_branch: 'main',
            sha: 'abc1234',
            has_conflicts: true,
            source_project_id: 1,
            target_project_id: 1,
          })
        }
        if (input.includes('/merge_requests/9/pipelines')) {
          return json([{ id: 55 }])
        }
        if (input.includes('/pipelines/55/jobs')) {
          return json([
            { id: 101, name: 'unit', status: 'failed', web_url: 'https://git.corp.com/jobs/101' },
            { id: 102, name: 'lint', status: 'success' },
            { id: 103, name: 'build', status: 'canceled' },
            { id: 104, name: 'docs', status: 'skipped' },
            { id: 105, name: 'deploy', status: 'running' },
            { id: 106, name: 'wait', status: 'pending' },
          ])
        }
        if (input.includes('/jobs/101/trace')) {
          return new Response('AssertionError at line 42', { status: 200 })
        }
        if (input.includes('/merge_requests/9/notes')) {
          return json([
            { id: 1, system: true, author: { username: 'bot' }, body: 'merged' },
            {
              id: 2,
              system: false,
              author: { username: 'alice' },
              body: 'Rename var',
              position: { new_path: 'src/a.ts', new_line: 12 },
            },
            { id: 3, system: false, author: { username: 'bob' }, body: 'LGTM after fix' },
          ])
        }
        return json({}, 404)
      },
    })

    await expect(
      svc.openPullRequestByBranch!({
        repo: 'team/sub/app',
        headBranch: 'feat/a',
        host: 'git.corp.com',
      }),
    ).resolves.toEqual({
      number: 9,
      title: 'Fix login',
      draft: false,
      headRef: 'feat/a',
    })
    expect(calls[0]).toContain('https://git.corp.com/api/v4/projects/team%2Fsub%2Fapp/')

    const pr = await svc.pullRequest({ repo: 'team/sub/app', number: 9, host: 'git.corp.com' })
    expect(pr).toMatchObject({
      repo: 'team/sub/app',
      number: 9,
      state: 'open',
      headRef: 'feat/a',
      baseRef: 'main',
      headSha: 'abc1234',
      headRepo: 'team/sub/app',
      mergeableState: 'dirty',
    })
    expect(pr.checks.map((c) => [c.name, c.status, c.conclusion])).toEqual([
      ['build', 'completed', 'cancelled'],
      ['deploy', 'in_progress', undefined],
      ['docs', 'completed', 'skipped'],
      ['lint', 'completed', 'success'],
      ['unit', 'completed', 'failure'],
      ['wait', 'queued', undefined],
    ])

    await expect(
      svc.checkLog({ repo: 'team/sub/app', checkRunId: 101, host: 'git.corp.com' }),
    ).resolves.toEqual({
      text: 'AssertionError at line 42',
      truncated: false,
    })

    await expect(
      svc.allComments!({ repo: 'team/sub/app', number: 9, host: 'git.corp.com' }),
    ).resolves.toEqual([
      { id: 2, author: 'alice', body: 'Rename var', path: 'src/a.ts', line: 12, source: 'inline' },
      { id: 3, author: 'bob', body: 'LGTM after fix', source: 'issue' },
    ])
  })

  it('maps GitLab auth, rate limit, and network errors cleanly', async () => {
    const noToken = createGitlabService({ resolveToken: async () => undefined })
    await expect(noToken.pullRequest({ repo: 'a/b', number: 1 })).rejects.toMatchObject({
      code: 'github.not_connected',
    })

    for (const [status, code] of [
      [401, 'github.auth_failed'],
      [404, 'github.not_found'],
      [429, 'github.rate_limited'],
      [502, 'github.network'],
    ] as const) {
      const svc = createGitlabService({
        resolveToken: async () => 't',
        fetchImpl: async () => json({}, status, { 'retry-after': '5' }),
      })
      await expect(svc.pullRequest({ repo: 'a/b', number: 1 })).rejects.toMatchObject({ code })
    }

    const brokenNet = createGitlabService({
      resolveToken: async () => 't',
      fetchImpl: async () => Promise.reject(new Error('conn reset')),
    })
    await expect(brokenNet.pullRequest({ repo: 'a/b', number: 1 })).rejects.toMatchObject({
      code: 'github.network',
    })

    // Handles apiBase option, invalid host, closed MR, pipeline error, invalid MR JSON & non-array responses
    const edge = createGitlabService({
      resolveToken: async () => 't',
      apiBase: 'https://gl.example/api/v4/',
      fetchImpl: async (input) => {
        if (input.includes('/merge_requests?')) return json({ bad: true })
        if (input.endsWith('/merge_requests/1')) {
          return json({
            iid: 1,
            title: 'Closed MR',
            web_url: 'https://gl.example/mr/1',
            state: 'closed',
            source_branch: 'feat/a',
            target_branch: 'main',
            diff_refs: { head_sha: 'def5678' },
            source_project_id: 1,
            target_project_id: 2,
          })
        }
        if (input.includes('/pipelines')) return json({}, 500)
        if (input.endsWith('/merge_requests/2')) return json({ title: '' })
        if (input.includes('/merge_requests/3/notes')) {
          return json([
            { id: 'bad' },
            { id: 5, system: false, author: { username: 'u' }, body: '' },
          ])
        }
        return json({})
      },
    })
    await expect(
      edge.openPullRequestByBranch!({ repo: 'a/b', headBranch: 'feat/a' }),
    ).resolves.toBeUndefined()
    await expect(edge.pullRequest({ repo: 'a/b', number: 1 })).resolves.toMatchObject({
      state: 'closed',
      headSha: 'def5678',
      mergeableState: 'clean',
      checks: [],
    })
    await expect(edge.pullRequest({ repo: 'a/b', number: 2 })).rejects.toMatchObject({
      code: 'github.invalid_response',
    })
    await expect(edge.reviewComments({ repo: 'a/b', number: 3 })).resolves.toEqual([])

    const badHost = createGitlabService({ resolveToken: async () => 't' })
    await expect(
      badHost.pullRequest({ repo: 'a/b', number: 1, host: 'bad host!' }),
    ).rejects.toMatchObject({ code: 'github.invalid_response' })

    // Additional edge cases: empty/missing fields, fork MR skipped in lookup, 429 without header, non-Error throw
    const more = createGitlabService({
      resolveToken: async () => 't',
      fetchImpl: async (input) => {
        if (input.includes('/merge_requests?')) {
          return json([
            { iid: 1, draft: false, source_branch: 'other', target_branch: 'main' },
            {
              iid: 2,
              draft: false,
              source_branch: 'feat/a',
              source_project_id: 1,
              target_project_id: 2,
            },
            {
              iid: 9,
              draft: false,
              source_branch: 'feat/a',
              source_project_id: 1,
              target_project_id: 1,
            },
          ])
        }
        if (input.endsWith('/merge_requests/9')) {
          return json({
            iid: 9,
            title: 'MR',
            web_url: 'https://gitlab.com/a/b/-/merge_requests/9',
            state: 'opened',
            source_branch: 'feat/a',
            target_branch: 'main',
            sha: 'abc',
          })
        }
        if (input.includes('/merge_requests/10/pipelines')) return json([])
        if (input.includes('/merge_requests/11/pipelines')) return json([{ id: 88 }])
        if (input.includes('/pipelines?')) return json([{ id: 77 }])
        if (input.includes('/pipelines/77/jobs')) {
          return json([
            { id: -1, name: 'skip', status: 'failed' },
            { id: 1, name: '', status: 'failed' },
            { id: 2, name: 'canceled-job', status: 'canceled' },
          ])
        }
        if (input.endsWith('/merge_requests/10')) {
          return json({
            iid: 10,
            title: 'No pipeline',
            web_url: 'https://gitlab.com/a/b/-/merge_requests/10',
            state: 'opened',
            source_branch: 'feat/a',
            target_branch: 'main',
            sha: 'abc10',
          })
        }
        if (input.includes('/merge_requests/10/pipelines')) return json([])
        if (input.endsWith('/merge_requests/11')) {
          return json({
            iid: 11,
            title: 'Non-array jobs',
            web_url: 'https://gitlab.com/a/b/-/merge_requests/11',
            state: 'opened',
            source_branch: 'feat/a',
            target_branch: 'main',
            sha: 'abc11',
          })
        }
        if (input.includes('/pipelines/88/jobs')) return json({ invalid: true })
        if (input.includes('/merge_requests/11/notes')) return json({ invalid: true })
        if (input.includes('/merge_requests/429')) {
          return json({}, 429, { 'retry-after': 'not-a-number' })
        }
        return Promise.reject('non-error-throw')
      },
    })
    await expect(
      more.openPullRequestByBranch!({ repo: 'a/b', headBranch: 'feat/a' }),
    ).resolves.toEqual({
      number: 9,
      title: 'MR !9',
      draft: false,
      headRef: 'feat/a',
    })
    const mr9 = await more.pullRequest({ repo: 'a/b', number: 9 })
    expect(mr9.checks.map((c) => [c.name, c.conclusion])).toEqual([['canceled-job', 'cancelled']])
    await expect(more.pullRequest({ repo: 'a/b', number: 10 })).resolves.toMatchObject({
      checks: [],
    })
    await expect(more.pullRequest({ repo: 'a/b', number: 11 })).resolves.toMatchObject({
      checks: [],
    })
    await expect(more.reviewComments({ repo: 'a/b', number: 11 })).resolves.toEqual([])
    await expect(more.pullRequest({ repo: 'a/b', number: 429 })).rejects.toMatchObject({
      code: 'github.rate_limited',
    })
    await expect(more.pullRequest({ repo: 'a/b', number: 500 })).rejects.toMatchObject({
      code: 'github.network',
    })
    await expect(more.commitCheckRuns({ repo: 'a/b', sha: 'abc11' })).resolves.toEqual([])
    await expect(more.mergePullRequest({ repo: 'a/b', number: 9 })).rejects.toMatchObject({
      code: 'github.invalid_response',
    })
    await expect(more.enablePullRequestAutoMerge({ repo: 'a/b', number: 9 })).rejects.toMatchObject(
      { code: 'github.invalid_response' },
    )
  })
})
