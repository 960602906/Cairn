import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { GITHUB_LOG_MAX_CHARS, RpcError } from '@cairn/protocol'
import {
  createGithubService,
  createGithubTokenResolver,
  ghAuthCandidates,
  normalizeGithubApiBase,
  probePosixLoginShellGh,
  readGhAuthToken,
  readGitCredentialToken,
  runGhAuthToken,
  type FetchLike,
} from './github-service.js'

function tokenResolver(token?: string): () => Promise<string | undefined> {
  return async () => token
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('github token resolution', () => {
  it('prefers GH_TOKEN, then GITHUB_TOKEN', async () => {
    const readGhToken = vi.fn(async () => 'gh-token')
    const ghToken = createGithubTokenResolver({
      env: { GH_TOKEN: 'GH_TOKEN-value', GITHUB_TOKEN: 'github-token-value' },
      readGhToken,
    })
    expect(await ghToken()).toBe('GH_TOKEN-value')

    const gitHubToken = createGithubTokenResolver({
      env: { GITHUB_TOKEN: 'github-token-value' },
      readGhToken,
    })
    expect(await gitHubToken()).toBe('github-token-value')
    expect(readGhToken).not.toHaveBeenCalled()
  })

  it('caches the gh auth token and its absence', async () => {
    const readGhToken = vi.fn(async () => 'gh-token')
    const resolve = createGithubTokenResolver({
      env: {},
      readGhToken,
    })
    expect(await resolve()).toBe('gh-token')
    expect(await resolve()).toBe('gh-token')
    expect(readGhToken).toHaveBeenCalledTimes(1)

    const missing = vi.fn(async () => undefined)
    const resolveMissing = createGithubTokenResolver({
      env: {},
      readGhToken: missing,
    })
    expect(await resolveMissing()).toBeUndefined()
    expect(await resolveMissing()).toBeUndefined()
    expect(missing).toHaveBeenCalledTimes(1)
  })

  it('ignores blank environment values and falls back to gh', async () => {
    const readGhToken = vi.fn(async () => 'gh-token')
    const resolve = createGithubTokenResolver({
      env: { GH_TOKEN: '  ' },
      readGhToken,
    })
    expect(await resolve()).toBe('gh-token')
  })
})

describe('gh auth token candidates', () => {
  it('looks in Homebrew and MacPorts paths on macOS', () => {
    expect(ghAuthCandidates('darwin', {})).toEqual([
      'gh',
      '/opt/homebrew/bin/gh',
      '/usr/local/bin/gh',
      '/opt/local/bin/gh',
    ])
    expect(ghAuthCandidates('darwin', { HOME: '/Users/dev' })).toContain(
      '/Users/dev/.nix-profile/bin/gh',
    )
  })

  it('looks in common install locations on Linux', () => {
    expect(ghAuthCandidates('linux', {})).toEqual([
      'gh',
      '/usr/bin/gh',
      '/usr/local/bin/gh',
      '/snap/bin/gh',
      '/home/linuxbrew/.linuxbrew/bin/gh',
      '/run/current-system/sw/bin/gh',
    ])
  })

  it('looks in the GitHub CLI and Scoop install folders on Windows', () => {
    expect(
      ghAuthCandidates('win32', {
        ProgramFiles: 'C:\\Program Files',
        LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
        USERPROFILE: 'C:\\Users\\dev',
      }),
    ).toEqual([
      'gh.exe',
      'C:\\Program Files\\GitHub CLI\\gh.exe',
      'C:\\Users\\dev\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe',
      'C:\\Users\\dev\\scoop\\shims\\gh.exe',
    ])
  })

  it('uses the current platform and environment by default', () => {
    // Windows 的可执行文件带 .exe；其余平台的第一个候选是不带后缀的 gh。
    expect(ghAuthCandidates()[0]).toBe(process.platform === 'win32' ? 'gh.exe' : 'gh')
  })

  it('returns the first non-empty token', async () => {
    const run = vi.fn(async (file: string) =>
      file === '/opt/homebrew/bin/gh' ? 'gh-token' : undefined,
    )
    expect(await readGhAuthToken(['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh'], run)).toBe(
      'gh-token',
    )
    expect(run.mock.calls.map(([file]) => file)).toEqual(['gh', '/opt/homebrew/bin/gh'])
  })

  it('keeps trying when a candidate prints nothing', async () => {
    const run = vi.fn(async () => '')
    expect(await readGhAuthToken(['gh', '/opt/homebrew/bin/gh'], run)).toBeUndefined()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('returns undefined when every candidate fails', async () => {
    expect(await readGhAuthToken([])).toBeUndefined()
    expect(await readGhAuthToken([], vi.fn())).toBeUndefined()
    expect(
      await readGhAuthToken(
        ['gh'],
        vi.fn(async () => undefined),
      ),
    ).toBeUndefined()
  })

  it('maps gh process errors, empty output and a token to the right result', async () => {
    expect(
      await runGhAuthToken('gh', (_file, _args, _options, callback) =>
        callback(new Error('missing'), ''),
      ),
    ).toBeUndefined()
    expect(
      await runGhAuthToken('gh', (_file, _args, _options, callback) => callback(null, '  \n')),
    ).toBeUndefined()
    expect(
      await runGhAuthToken('gh', (_file, _args, _options, callback) =>
        callback(null, 'gh-token\n'),
      ),
    ).toBe('gh-token')
  })
})

describe('github-service', () => {
  it('reports not connected when no token can be resolved', async () => {
    const service = createGithubService({ resolveToken: tokenResolver() })
    await expect(service.pullRequest({ repo: 'o/r', number: 1 })).rejects.toMatchObject({
      code: 'github.not_connected',
    })
  })

  it('maps a pull request and sorts its checks', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) => {
        if (input.endsWith('/pulls/12')) {
          return json({
            title: 'Fix the thing',
            html_url: 'https://github.com/o/r/pull/12',
            state: 'open',
            draft: false,
            head: {
              ref: 'fix',
              sha: 'abcdef1234567890',
              repo: { full_name: 'o/r' },
            },
            base: { ref: 'main' },
            mergeable_state: 'dirty',
          })
        }
        return json({
          check_runs: [
            { id: 2, name: 'test', status: 'completed', conclusion: 'failure', details_url: 'x' },
            {
              id: 1,
              name: 'lint',
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-11-18T01:00:00Z',
              completed_at: '2026-11-18T01:02:00Z',
            },
            { id: 3, name: 'bad' },
          ],
        })
      },
    })
    const pull = await service.pullRequest({ repo: 'o/r', number: 12 })
    expect(pull).toMatchObject({
      repo: 'o/r',
      number: 12,
      title: 'Fix the thing',
      state: 'open',
      draft: false,
      headRef: 'fix',
      headRepo: 'o/r',
      baseRef: 'main',
      mergeableState: 'dirty',
    })
    expect(pull.checks.map((check) => check.name)).toEqual(['lint', 'test'])
    expect(pull.checks[0]).toMatchObject({ conclusion: 'success', startedAt: expect.any(Number) })
  })

  it('maps GitHub errors to stable codes', async () => {
    const failing = (status: number, headers: Record<string, string> = {}) =>
      createGithubService({
        resolveToken: tokenResolver('token'),
        fetchImpl: async () => json({}, status, headers),
      })
    await expect(failing(404).pullRequest({ repo: 'o/r', number: 1 })).rejects.toMatchObject({
      code: 'github.not_found',
    })
    await expect(
      failing(403, { 'x-ratelimit-remaining': '0' }).pullRequest({ repo: 'o/r', number: 1 }),
    ).rejects.toMatchObject({ code: 'github.rate_limited' })
    await expect(failing(500).pullRequest({ repo: 'o/r', number: 1 })).rejects.toMatchObject({
      code: 'github.network',
    })
    await expect(
      createGithubService({
        resolveToken: tokenResolver('token'),
        fetchImpl: async () => {
          throw new Error('offline')
        },
      }).pullRequest({ repo: 'o/r', number: 1 }),
    ).rejects.toMatchObject({ code: 'github.network' })
  })

  it('maps review comments oldest first and drops invalid entries', async () => {
    const calls: string[] = []
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) => {
        calls.push(input)
        return json([
          { id: 42, user: { login: 'bob' }, body: 'latest', path: 'src/a.ts', line: 3 },
          { id: 40, user: { login: 'ann' }, body: 'first' },
          { id: 'bad', user: { login: 'x' }, body: 'x' },
          { id: 41, user: { login: 'x' }, body: '   ' },
          { id: 43, user: { login: 'ann' }, body: 'no location', path: 5, line: -1 },
        ])
      },
    })
    await expect(service.reviewComments({ repo: 'o/r', number: 12 })).resolves.toEqual([
      { id: 40, author: 'ann', body: 'first' },
      { id: 42, author: 'bob', body: 'latest', path: 'src/a.ts', line: 3 },
      { id: 43, author: 'ann', body: 'no location' },
    ])
    expect(calls[0]).toBe(
      'https://api.github.com/repos/o/r/pulls/12/comments?per_page=100&sort=created&direction=desc',
    )
  })

  it('treats an unexpected comment list as empty and maps errors', async () => {
    const unexpected = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () => json({ message: 'not a list' }),
    })
    await expect(unexpected.reviewComments({ repo: 'o/r', number: 12 })).resolves.toEqual([])

    const missing = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) =>
        json(
          {},
          input.endsWith('/pulls/12/comments?per_page=100&sort=created&direction=desc') ? 404 : 200,
        ),
    })
    await expect(missing.reviewComments({ repo: 'o/r', number: 12 })).rejects.toMatchObject({
      code: 'github.not_found',
    })
  })

  it('requires a token for reads', async () => {
    const service = createGithubService({ resolveToken: tokenResolver() })
    await expect(service.pullRequest({ repo: 'o/r', number: 1 })).rejects.toBeInstanceOf(RpcError)
    await expect(service.pullRequest({ repo: 'o/r', number: 1 })).rejects.toMatchObject({
      code: 'github.not_connected',
    })
  })

  it('unzips the job log and keeps the end when it is too long', async () => {
    const log = `${'x'.repeat(200)}FAILED at the end`
    const archive = zipSync({ 'job.txt': strToU8(log) })
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) => {
        if (input.includes('/check-runs/7')) {
          return json({
            id: 7,
            name: 'test',
            status: 'completed',
            conclusion: 'failure',
            details_url: 'https://github.com/o/r/actions/runs/55/job/99',
          })
        }
        if (input.endsWith('/actions/jobs/99/logs')) {
          return new Response(archive, { status: 200 })
        }
        return json({}, 404)
      },
    })
    const result = await service.checkLog({ repo: 'o/r', checkRunId: 7 })
    expect(result).toEqual({ text: log, truncated: false })

    const long = `${'y'.repeat(GITHUB_LOG_MAX_CHARS + 10)}TAIL`
    const truncating = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) =>
        input.includes('/check-runs/7')
          ? json({ details_url: 'https://github.com/o/r/actions/runs/55/job/99' })
          : new Response(zipSync({ 'job.txt': strToU8(long) }), { status: 200 }),
    })
    const clipped = await truncating.checkLog({ repo: 'o/r', checkRunId: 7 })
    expect(clipped.truncated).toBe(true)
    expect(clipped.text).toHaveLength(GITHUB_LOG_MAX_CHARS)
    expect(clipped.text.endsWith('TAIL')).toBe(true)
  })

  it('reports a missing log address', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () => json({ id: 7, details_url: 'https://example.com/nothing' }),
    })
    await expect(service.checkLog({ repo: 'o/r', checkRunId: 7 })).rejects.toMatchObject({
      code: 'github.log_unavailable',
    })
  })

  it('reports a check run that has no address at all', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () => json({ id: 7 }),
    })
    await expect(service.checkLog({ repo: 'o/r', checkRunId: 7 })).rejects.toMatchObject({
      code: 'github.log_unavailable',
    })
  })

  it('falls back to the run log when the address names a run', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) =>
        input.includes('/check-runs/7')
          ? json({ details_url: 'https://github.com/o/r/actions/runs/55' })
          : new Response('plain log text', { status: 200 }),
    })
    await expect(service.checkLog({ repo: 'o/r', checkRunId: 7 })).resolves.toEqual({
      text: 'plain log text',
      truncated: false,
    })
  })

  it('reports a log body that cannot be read', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) =>
        input.includes('/check-runs/7')
          ? json({ details_url: 'https://github.com/o/r/actions/runs/55/job/99' })
          : ({ ok: true, arrayBuffer: () => Promise.reject('boom') } as unknown as Response),
    })
    await expect(service.checkLog({ repo: 'o/r', checkRunId: 7 })).rejects.toMatchObject({
      code: 'github.log_unavailable',
    })
  })

  it('falls back to the global fetch without an injected client', async () => {
    const stub = vi.fn(async (input: string) =>
      input.endsWith('/pulls/12')
        ? json({
            title: 'Fix',
            html_url: 'https://github.com/o/r/pull/12',
            state: 'open',
            head: { ref: 'fix', sha: 'abcdef1234567890' },
            base: { ref: 'main' },
          })
        : json({ check_runs: [] }),
    )
    vi.stubGlobal('fetch', stub)
    try {
      const service = createGithubService({ resolveToken: tokenResolver('token') })
      const pull = await service.pullRequest({ repo: 'o/r', number: 12 })
      expect(pull.title).toBe('Fix')
      expect(stub).toHaveBeenCalledWith(
        'https://api.github.com/repos/o/r/pulls/12',
        expect.any(Object),
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports a network failure that is not an Error', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: () => Promise.reject('offline'),
    })
    await expect(service.pullRequest({ repo: 'o/r', number: 1 })).rejects.toMatchObject({
      code: 'github.network',
    })
  })

  it('rejects a pull request without the needed fields', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () => json({ title: '', html_url: 'x', head: {}, base: {} }),
    })
    await expect(service.pullRequest({ repo: 'o/r', number: 1 })).rejects.toMatchObject({
      code: 'github.invalid_response',
    })
  })

  it('maps a closed draft without mergeable state or checks', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) =>
        input.endsWith('/pulls/12')
          ? json({
              title: 'Old thing',
              html_url: 'https://github.com/o/r/pull/12',
              state: 'closed',
              draft: true,
              head: { ref: 'fix', sha: 'abcdef1234567890' },
              base: { ref: 'main' },
            })
          : json({}),
    })
    const pull = await service.pullRequest({ repo: 'o/r', number: 12 })
    expect(pull).toMatchObject({ state: 'closed', draft: true, checks: [] })
    expect(pull.mergeableState).toBeUndefined()
  })

  it('drops checks with unknown conclusions or unusable fields', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) =>
        input.endsWith('/pulls/12')
          ? json({
              title: 'Fix',
              html_url: 'https://github.com/o/r/pull/12',
              state: 'open',
              head: { ref: 'fix', sha: 'abcdef1234567890' },
              base: { ref: 'main' },
            })
          : json({
              check_runs: [
                { id: 'x', name: 'bad id', status: 'completed' },
                { id: 5, name: '', status: 'completed' },
                {
                  id: 7,
                  name: 'odd',
                  status: 'completed',
                  conclusion: 'weird',
                  started_at: 'not-a-date',
                },
                { id: 6, name: 'running', status: 'in_progress' },
              ],
            }),
    })
    const pull = await service.pullRequest({ repo: 'o/r', number: 12 })
    expect(pull.checks.map((check) => check.name)).toEqual(['odd', 'running'])
    expect(pull.checks[0]).toEqual({ id: 7, name: 'odd', status: 'completed' })
  })
})

describe('github API base for tests (M8-05)', () => {
  it('accepts HTTPS and loopback HTTP only', () => {
    expect(normalizeGithubApiBase('https://github.example.com/')).toBe('https://github.example.com')
    expect(normalizeGithubApiBase('http://127.0.0.1:4321')).toBe('http://127.0.0.1:4321')
    expect(normalizeGithubApiBase('http://localhost:4321')).toBe('http://localhost:4321')
    expect(normalizeGithubApiBase('http://github.example.com')).toBeUndefined()
    expect(normalizeGithubApiBase('https://u:p@github.example.com')).toBeUndefined()
    expect(normalizeGithubApiBase('not a url')).toBeUndefined()
    expect(normalizeGithubApiBase('  ')).toBeUndefined()
  })

  it('routes API calls to the configured base', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (input) =>
      input.endsWith('/pulls/1')
        ? json({
            title: 'Fix',
            html_url: 'https://github.com/o/r/pull/1',
            state: 'open',
            head: { ref: 'fix', sha: 'abcdef1234567890' },
            base: { ref: 'main' },
          })
        : json({ check_runs: [] }),
    )
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl,
      apiBase: 'http://127.0.0.1:4321/',
    })
    await service.pullRequest({ repo: 'o/r', number: 1 })
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:4321/repos/o/r/pulls/1',
      expect.objectContaining({ headers: expect.anything() }),
    )
  })
})

describe('github service background enhancements', () => {
  it('reuses cached responses on 304 Not Modified using ETag', async () => {
    let calls = 0
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input, init) => {
        calls += 1
        const headers = init?.headers as Record<string, string>
        if (input.endsWith('/pulls/12')) {
          if (headers['if-none-match'] === '"v1"') {
            return new Response(null, { status: 304 })
          }
          return json(
            {
              title: 'Fix',
              html_url: 'https://github.com/o/r/pull/12',
              state: 'open',
              head: { ref: 'fix', sha: 'abcdef1234567890' },
              base: { ref: 'main' },
            },
            200,
            { etag: '"v1"' },
          )
        }
        return json({ check_runs: [] })
      },
    })
    const first = await service.pullRequest({ repo: 'o/r', number: 12 })
    const second = await service.pullRequest({ repo: 'o/r', number: 12 })
    expect(second).toEqual(first)
    expect(calls).toBe(4)
  })

  it('includes rate limit reset timestamp on 429 or exhausted 403', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () =>
        json({}, 403, {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1800000000',
        }),
    })
    await expect(service.pullRequest({ repo: 'o/r', number: 12 })).rejects.toMatchObject({
      code: 'github.rate_limited',
      params: { resetAt: 1_800_000_000_000 },
    })

    const retryAfter = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () => json({}, 429, { 'retry-after': '10' }),
    })
    await expect(retryAfter.pullRequest({ repo: 'o/r', number: 12 })).rejects.toMatchObject({
      code: 'github.rate_limited',
      params: { resetAt: expect.any(Number) },
    })
  })

  it('rejects uncached 304 and evicts old ETag cache entries past the limit', async () => {
    const uncached = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () => new Response(null, { status: 304 }),
    })
    await expect(uncached.reviewComments({ repo: 'o/r', number: 1 })).rejects.toMatchObject({
      code: 'github.invalid_response',
    })

    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (_input, init) => {
        const headers = init?.headers as Record<string, string>
        if (headers['if-none-match'] === '"v1"') return new Response(null, { status: 304 })
        return json([], 200, { etag: '"v1"' })
      },
    })
    for (let i = 1; i <= 205; i++) {
      await service.reviewComments({ repo: 'o/r', number: i })
    }
    await expect(service.reviewComments({ repo: 'o/r', number: 205 })).resolves.toEqual([])
    await expect(service.reviewComments({ repo: 'o/r', number: 1 })).resolves.toEqual([])
  })

  it('collects inline, issue conversation and review summary comments and tolerates optional errors', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) => {
        if (input.includes('/pulls/12/comments')) {
          return json([{ id: 1, user: { login: 'a' }, body: 'inline', path: 'x.ts', line: 2 }])
        }
        if (input.includes('/issues/12/comments')) {
          return json([{ id: 2, user: { login: 'bot' }, body: 'issue comment' }])
        }
        if (input.includes('/pulls/12/reviews')) {
          return json([
            { id: 3, user: { login: 'rev' }, body: 'Please fix lint' },
            { id: 4, user: { login: 'rev' }, body: '' },
          ])
        }
        return json([])
      },
    })
    await expect(service.allComments!({ repo: 'o/r', number: 12 })).resolves.toEqual([
      { id: 1, author: 'a', body: 'inline', path: 'x.ts', line: 2, source: 'inline' },
      { id: 2, author: 'bot', body: 'issue comment', source: 'issue' },
      { id: 3, author: 'rev', body: 'Please fix lint', source: 'review' },
    ])

    const fallback = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) => {
        if (input.includes('/pulls/12/comments')) {
          return json([{ id: 1, user: { login: 'a' }, body: 'inline' }])
        }
        return json({}, 404)
      },
    })
    await expect(fallback.allComments!({ repo: 'o/r', number: 12 })).resolves.toEqual([
      { id: 1, author: 'a', body: 'inline', source: 'inline' },
    ])
  })

  it('finds open non-draft pull request matching the local head branch', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () =>
        json([
          { number: 'bad', head: { ref: 'feat/x' } },
          {
            number: 10,
            title: 'WIP',
            draft: true,
            head: { ref: 'feat/x', repo: { full_name: 'o/r' } },
          },
          {
            number: 11,
            title: 'Other',
            draft: false,
            head: { ref: 'other', repo: { full_name: 'o/r' } },
          },
          {
            number: 12,
            title: 'Fork',
            draft: false,
            head: { ref: 'feat/x', repo: { full_name: 'u/r' } },
          },
          {
            number: 13,
            title: 'Ready',
            draft: false,
            head: { ref: 'feat/x', repo: { full_name: 'o/r' } },
          },
        ]),
    })
    await expect(
      service.openPullRequestByBranch!({ repo: 'o/r', headBranch: 'feat/x' }),
    ).resolves.toEqual({ number: 13, title: 'Ready', draft: false, headRef: 'feat/x' })

    const empty = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () => json({ not: 'an-array' }),
    })
    await expect(
      empty.openPullRequestByBranch!({ repo: 'o/r', headBranch: 'feat/x' }),
    ).resolves.toBeUndefined()

    const noMatch = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () =>
        json([{ number: 14, draft: true, head: { ref: 'feat/x', repo: { full_name: 'o/r' } } }]),
    })
    await expect(
      noMatch.openPullRequestByBranch!({ repo: 'o/r', headBranch: 'feat/x' }),
    ).resolves.toBeUndefined()

    const missingTitle = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async () =>
        json([{ number: 15, draft: false, head: { ref: 'feat/x', repo: { full_name: 'o/r' } } }]),
    })
    await expect(
      missingTitle.openPullRequestByBranch!({ repo: 'o/r', headBranch: 'feat/x' }),
    ).resolves.toEqual({ number: 15, title: 'PR #15', draft: false, headRef: 'feat/x' })

    await expect(
      missingTitle.openPullRequestByBranch!({ repo: '/r', headBranch: 'feat/x' }),
    ).resolves.toBeUndefined()
  })

  it('resolves tokens from git credential fill and login shell, and supports enterprise hosts', async () => {
    await expect(
      readGitCredentialToken('bad host', 'git', async () => 'password=x\n'),
    ).resolves.toBeUndefined()
    await expect(
      readGitCredentialToken(
        'github.com',
        'git',
        async () => 'username=x\npassword=git-cred-pat\n',
      ),
    ).resolves.toBe('git-cred-pat')
    await expect(
      readGitCredentialToken('github.com', 'git', async () => 'password=\n'),
    ).resolves.toBeUndefined()
    await expect(
      readGitCredentialToken('github.com', 'git', async () => undefined),
    ).resolves.toBeUndefined()

    await expect(probePosixLoginShellGh({}, 'win32')).resolves.toBeUndefined()
    await expect(
      probePosixLoginShellGh({ SHELL: '/bin/zsh' }, 'darwin', (_f, _a, _o, cb) =>
        cb(null, 'shell-token\n/custom/bin/gh\n'),
      ),
    ).resolves.toEqual({ token: 'shell-token', ghPath: '/custom/bin/gh' })
    await expect(
      probePosixLoginShellGh({}, 'linux', (_f, _a, _o, cb) => cb(new Error('fail'), '')),
    ).resolves.toBeUndefined()

    const fromCred = createGithubTokenResolver({
      env: {},
      readGitCredential: async (host) => (host === 'github.corp.com' ? 'corp-token' : undefined),
      readGhToken: async () => undefined,
    })
    await expect(fromCred('github.corp.com')).resolves.toBe('corp-token')

    const fromShell = createGithubTokenResolver({
      env: {},
      readGhToken: async () => undefined,
      readLoginShell: async () => ({ token: 'shell-tok' }),
    })
    await expect(fromShell('github.com')).resolves.toBe('shell-tok')

    const fromShellPath = createGithubTokenResolver({
      env: {},
      readGhToken: async () => undefined,
      readLoginShell: async () => ({ ghPath: '/usr/bin/true' }),
    })
    await expect(fromShellPath('github.com')).resolves.toBeUndefined()

    const gheGhArgs: string[][] = []
    await expect(
      runGhAuthToken(
        'gh',
        (_f, args, _o, cb) => {
          gheGhArgs.push([...args])
          cb(null, 'ghe-cli-tok\n')
        },
        'github.corp.com',
      ),
    ).resolves.toBe('ghe-cli-tok')
    expect(gheGhArgs[0]).toEqual(['auth', 'token', '--hostname', 'github.corp.com'])

    const enterpriseRequests: string[] = []
    const ghe = createGithubService({
      resolveToken: tokenResolver('ghe-pat'),
      fetchImpl: async (input) => {
        enterpriseRequests.push(input)
        return json({
          number: 1,
          title: 'GHE',
          draft: false,
          head: { ref: 'feat/x', repo: { full_name: 'o/r' } },
        })
      },
    })
    await ghe.openPullRequestByBranch!({
      repo: 'o/r',
      headBranch: 'feat/x',
      host: 'github.corp.com',
    })
    expect(enterpriseRequests[0]).toContain('https://github.corp.com/api/v3/repos/o/r/pulls')
    await expect(
      ghe.pullRequest({ repo: 'o/r', number: 1, host: 'bad host!' }),
    ).rejects.toMatchObject({ code: 'github.invalid_response' })
  })

  it('covers platform candidate variations, shell fallbacks, and token resolver defaults', async () => {
    expect(ghAuthCandidates('win32', {})).toEqual(['gh.exe'])
    expect(
      ghAuthCandidates('win32', {
        ProgramFiles: 'C:\\Program Files',
        LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local',
        USERPROFILE: 'C:\\Users\\a',
      }),
    ).toEqual([
      'gh.exe',
      'C:\\Program Files\\GitHub CLI\\gh.exe',
      'C:\\Users\\a\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe',
      'C:\\Users\\a\\scoop\\shims\\gh.exe',
    ])
    expect(ghAuthCandidates('darwin', { HOME: '' })).toEqual([
      'gh',
      '/opt/homebrew/bin/gh',
      '/usr/local/bin/gh',
      '/opt/local/bin/gh',
    ])

    await expect(
      readGitCredentialToken('github.com', 'git', async () => 'username=only\n'),
    ).resolves.toBeUndefined()
    await expect(
      readGitCredentialToken('github.com', 'nonexistent-git-binary-xyz-999'),
    ).resolves.toBeUndefined()

    await expect(
      probePosixLoginShellGh({}, 'linux', (_f, _a, _o, cb) => cb(null, '\n\n')),
    ).resolves.toEqual({})

    const prevToken = process.env['GH_TOKEN']
    process.env['GH_TOKEN'] = 'env-default-tok'
    try {
      const defResolver = createGithubTokenResolver()
      await expect(defResolver()).resolves.toBe('env-default-tok')
    } finally {
      if (prevToken === undefined) delete process.env['GH_TOKEN']
      else process.env['GH_TOKEN'] = prevToken
    }

    // Token resolver reads cache on repeated miss and invokes default readGhAuthToken when readGhToken omitted
    const emptyCredResolver = createGithubTokenResolver({
      env: {},
      readGitCredential: async () => undefined,
      readGhToken: async () => undefined,
      readLoginShell: async () => undefined,
    })
    await expect(emptyCredResolver('cached.example.com')).resolves.toBeUndefined()
    await expect(emptyCredResolver('cached.example.com')).resolves.toBeUndefined()

    // Check updated ETag overwrite, 401 AuthFailed, and allComments edge payloads on custom host
    let phase = 0
    const allCommentsEdge = createGithubService({
      resolveToken: tokenResolver('gh-tok'),
      fetchImpl: async (input) => {
        if (input.includes('/pulls/1/comments'))
          return json([], 200, { etag: phase++ === 0 ? '"e1"' : '"e2"' })
        if (input.includes('/issues/1/comments')) return json({ invalid: true })
        if (input.includes('/pulls/1/reviews')) return json({ invalid: true })
        if (input.includes('/pulls/401')) return json({}, 401)
        if (input.includes('/issues/2/comments')) return json([{ id: 'bad' }])
        if (input.includes('/pulls/2/comments')) return json([])
        if (input.includes('/pulls/2/reviews')) return json([{ id: 'bad' }])
        return json([], 429, { 'retry-after': 'bad', 'x-ratelimit-reset': '-5' })
      },
    })
    await expect(
      allCommentsEdge.allComments!({ repo: 'o/r', number: 1, host: 'github.corp.com' }),
    ).resolves.toEqual([])
    await expect(
      allCommentsEdge.reviewComments({ repo: 'o/r', number: 1, host: 'github.corp.com' }),
    ).resolves.toEqual([])
    await expect(allCommentsEdge.allComments!({ repo: 'o/r', number: 2 })).resolves.toEqual([])
    await expect(allCommentsEdge.pullRequest({ repo: 'o/r', number: 401 })).rejects.toMatchObject({
      code: 'github.auth_failed',
    })
    await expect(allCommentsEdge.pullRequest({ repo: 'o/r', number: 429 })).rejects.toMatchObject({
      code: 'github.rate_limited',
    })
  })

  it('loads commit check-runs by sha, merges a pull request, and enables auto-merge', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input, init) => {
        const url = String(input)
        calls.push({ url, init })
        if (url.endsWith('/pulls/12')) {
          return json({
            title: 'Fix',
            html_url: 'https://github.com/o/r/pull/12',
            state: 'open',
            draft: false,
            head: { ref: 'fix', sha: 'headsha1', repo: { full_name: 'o/r' } },
            base: { ref: 'main', sha: 'basesha1' },
            node_id: 'PR_node_1',
            mergeable_state: 'clean',
          })
        }
        if (url.includes('/commits/mergesha/check-runs')) {
          return json({
            check_runs: [{ id: 9, name: 'ci', status: 'completed', conclusion: 'success' }],
          })
        }
        if (url.endsWith('/pulls/12/merge')) {
          return json({ sha: 'mergedsha1' })
        }
        if (url.endsWith('/graphql')) {
          return json({ data: { enablePullRequestAutoMerge: { clientMutationId: '1' } } })
        }
        return json({ check_runs: [] })
      },
    })

    await expect(service.commitCheckRuns({ repo: 'o/r', sha: 'mergesha' })).resolves.toEqual([
      expect.objectContaining({ id: 9, conclusion: 'success' }),
    ])
    await expect(service.mergePullRequest({ repo: 'o/r', number: 12 })).resolves.toEqual({
      sha: 'mergedsha1',
    })
    await expect(
      service.enablePullRequestAutoMerge({ repo: 'o/r', number: 12 }),
    ).resolves.toBeUndefined()

    const mergeCall = calls.find((c) => c.url.endsWith('/pulls/12/merge'))
    expect(mergeCall?.init?.method).toBe('PUT')
    expect(JSON.parse(String(mergeCall?.init?.body))).toEqual({ merge_method: 'squash' })

    await expect(
      createGithubService({
        resolveToken: tokenResolver('token'),
        fetchImpl: async (input) =>
          String(input).endsWith('/pulls/12/merge') ? json({ sha: 'mergedsha2' }) : json({}),
      }).mergePullRequest({ repo: 'o/r', number: 12, mergeMethod: 'merge' }),
    ).resolves.toEqual({ sha: 'mergedsha2' })

    const graphCalls: RequestInit[] = []
    const autoMergeSvc = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url.endsWith('/pulls/13')) {
          return json({
            title: 'Fix',
            html_url: 'https://github.com/o/r/pull/13',
            state: 'open',
            draft: false,
            head: { ref: 'fix', sha: 'headsha1', repo: { full_name: 'o/r' } },
            base: { ref: 'main' },
            node_id: 'PR_node_13',
          })
        }
        if (url.endsWith('/graphql')) {
          if (init !== undefined) graphCalls.push(init)
          return json({ data: {} })
        }
        return json({ check_runs: [] })
      },
    })
    await autoMergeSvc.enablePullRequestAutoMerge({
      repo: 'o/r',
      number: 13,
      mergeMethod: 'REBASE',
    })
    expect(JSON.parse(String(graphCalls[0]?.body))).toMatchObject({
      variables: { id: 'PR_node_13', method: 'REBASE' },
    })

    const graphCall = calls.find((c) => c.url.endsWith('/graphql'))
    expect(JSON.parse(String(graphCall?.init?.body))).toMatchObject({
      variables: { id: 'PR_node_1', method: 'SQUASH' },
    })
  })

  it('rejects merge and auto-merge when the API response is incomplete', async () => {
    const service = createGithubService({
      resolveToken: tokenResolver('token'),
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/pulls/12/merge')) return json({})
        if (url.endsWith('/pulls/99')) {
          return json({
            title: 'Fix',
            html_url: 'https://github.com/o/r/pull/99',
            state: 'open',
            draft: false,
            head: { ref: 'fix', sha: 'headsha1', repo: { full_name: 'o/r' } },
            base: { ref: 'main' },
          })
        }
        return json({ check_runs: [] })
      },
    })
    await expect(service.mergePullRequest({ repo: 'o/r', number: 12 })).rejects.toMatchObject({
      code: 'github.invalid_response',
    })
    await expect(
      service.enablePullRequestAutoMerge({ repo: 'o/r', number: 99 }),
    ).rejects.toMatchObject({ code: 'github.invalid_response' })
  })
})
