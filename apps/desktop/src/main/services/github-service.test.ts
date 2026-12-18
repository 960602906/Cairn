import { describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import {
  createGithubService,
  GithubErrorCode,
  isGithubHost,
  parseGithubItemRef,
  type ExecCommandFn,
} from './github-service.js'
import type { TitleSettings } from './title-service.js'

function makeSettings(withModel = true): TitleSettings {
  return {
    get: () =>
      ({
        locale: 'zh-CN',
        providers: withModel
          ? [
              {
                id: 'p1',
                kind: 'openai',
                displayName: 'OpenAI',
                baseUrl: 'https://api.openai.com/v1',
                models: [
                  {
                    id: 'gpt-4o-mini',
                    contextWindow: 128_000,
                    maxOutputTokens: 4096,
                    supportsTools: true,
                    supportsParallelToolCalls: true,
                    supportsReasoning: false,
                  },
                ],
              },
            ]
          : [],
        ...(withModel ? { defaultModel: { providerId: 'p1', modelId: 'gpt-4o-mini' } } : {}),
      }) as ReturnType<TitleSettings['get']>,
    hostModelConfig: (ref) =>
      ref
        ? {
            kind: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            profile: {
              id: ref.modelId,
              contextWindow: 128_000,
              maxOutputTokens: 4096,
              supportsTools: true,
              supportsParallelToolCalls: true,
              supportsReasoning: false,
            },
          }
        : undefined,
    credentialRef: (ref) => ref.providerId,
  }
}

function setupSession(workspacePath = '/repo/wt1') {
  const storage = createMemoryStorage()
  const project = storage.projects.create({ projectId: 'proj1', name: 'Demo', path: '/repo' })
  const session = storage.sessions.create({
    sessionId: 's1',
    projectId: project.projectId,
    workspacePath,
    title: 'PR test',
  })
  return { storage, session }
}

describe('isGithubHost', () => {
  it('matches github.com, subdomains, and configured enterprise hosts', () => {
    expect(isGithubHost('github.com')).toBe(true)
    expect(isGithubHost('api.GitHub.com')).toBe(true)
    expect(isGithubHost('gist.github.com')).toBe(true)
    expect(isGithubHost('git.enterprise.local', 'git.enterprise.local')).toBe(true)
    expect(isGithubHost('gitlab.com')).toBe(false)
    expect(isGithubHost('evil.com')).toBe(false)
  })
})

describe('parseGithubItemRef', () => {
  it('parses issue/pr numbers and full URLs and rejects invalid refs', () => {
    expect(parseGithubItemRef('#42')).toEqual({ number: 42 })
    expect(parseGithubItemRef('108')).toEqual({ number: 108 })
    expect(parseGithubItemRef('https://github.com/org/repo/issues/12')).toEqual({
      kind: 'issue',
      repo: 'org/repo',
      number: 12,
    })
    expect(parseGithubItemRef('https://github.com/org/repo/pull/533/files')).toEqual({
      kind: 'pr',
      repo: 'org/repo',
      number: 533,
    })
    expect(parseGithubItemRef('not-a-ref')).toBeUndefined()
    expect(parseGithubItemRef('#0')).toBeUndefined()
    expect(parseGithubItemRef('https://github.com/org/repo/issues/0')).toBeUndefined()
    expect(parseGithubItemRef('https://corp.internal/org/repo/pull/7', 'corp.internal')).toEqual({
      kind: 'pr',
      repo: 'org/repo',
      number: 7,
    })
    expect(parseGithubItemRef('https://gitee.com/org/repo/issues/12')).toBeUndefined()
    expect(parseGithubItemRef('https://git.company.com/org/repo/pull/5')).toBeUndefined()
    expect(parseGithubItemRef('https://github.company.com/org/repo/issues/9')).toEqual({
      kind: 'issue',
      repo: 'org/repo',
      number: 9,
    })
  })
})

describe('createGithubService', () => {
  it('detects not_github_repo, gh_not_installed, not_authenticated, and authenticated', async () => {
    const { storage } = setupSession('/repo/worktree-a')
    const exec = vi.fn<ExecCommandFn>(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') return { stdout: '/local/bare.git\n', stderr: '' }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/x\n', stderr: '' }
      throw new Error('unexpected')
    })
    const svc = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec,
    })
    expect(await svc.status({ sessionId: 's1' })).toMatchObject({
      available: false,
      authenticated: false,
      reason: 'not_github_repo',
    })

    // gh not installed
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'git@github.com:acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/x\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'gh' && args[0] === '--version') {
        const err = new Error('spawn gh ENOENT') as Error & { code?: string }
        err.code = 'ENOENT'
        throw err
      }
      throw new Error('unexpected')
    })
    expect(await svc.status({ sessionId: 's1' })).toMatchObject({
      available: false,
      authenticated: false,
      reason: 'gh_not_installed',
      repo: 'acme/cairn',
    })

    // gh installed but not authenticated
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'https://github.com/acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/x\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'gh' && args[0] === '--version')
        return { stdout: 'gh version 2.50.0\n', stderr: '' }
      if (file === 'gh' && args[0] === 'auth') throw new Error('not logged in')
      throw new Error('unexpected')
    })
    expect(await svc.status({ sessionId: 's1' })).toMatchObject({
      available: true,
      authenticated: false,
      reason: 'not_authenticated',
    })

    // authenticated
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'https://github.com/acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/x\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'gh') return { stdout: 'ok\n', stderr: '' }
      throw new Error('unexpected')
    })
    expect(await svc.status({ sessionId: 's1' })).toEqual({
      available: true,
      authenticated: true,
      remoteKind: 'github',
      host: 'github.com',
      repo: 'acme/cairn',
      branch: 'feat/x',
      defaultBranch: 'main',
    })

    // Gitee and private Git remotes report remoteKind and host
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'git@gitee.com:acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'main\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      throw new Error('unexpected')
    })
    expect(await svc.status({ sessionId: 's1' })).toMatchObject({
      available: false,
      authenticated: false,
      remoteKind: 'gitee',
      host: 'gitee.com',
      reason: 'not_github_repo',
    })

    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'ssh://git@git.company.com/team/private-repo.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'main\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      throw new Error('unexpected')
    })
    expect(await svc.status({ sessionId: 's1' })).toMatchObject({
      available: false,
      authenticated: false,
      remoteKind: 'git',
      host: 'git.company.com',
      reason: 'not_github_repo',
    })
  })

  it('reports detached HEAD and skips gh pr view for isolated worktree sessions', async () => {
    const { storage } = setupSession('/repo/wt-detached')
    const exec = vi.fn<ExecCommandFn>(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'git@github.com:acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'HEAD\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'gh' && args[0] === '--version') return { stdout: 'gh 2.105\n', stderr: '' }
      if (file === 'gh' && args[0] === 'auth') return { stdout: 'ok\n', stderr: '' }
      throw new Error(`unexpected ${file} ${args.join(' ')}`)
    })
    const svc = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec,
    })
    expect(await svc.status({ sessionId: 's1' })).toEqual({
      available: true,
      authenticated: true,
      remoteKind: 'github',
      host: 'github.com',
      repo: 'acme/cairn',
      defaultBranch: 'main',
      reason: 'detached_head',
    })
    expect(await svc.prCurrent({ sessionId: 's1' })).toEqual({ commitsAhead: 0 })
    expect(exec).not.toHaveBeenCalledWith('gh', expect.arrayContaining(['view']), expect.anything())
  })

  it('fetches current PR with normalized checks and comments, or commitsAhead when none', async () => {
    const { storage } = setupSession('/repo/wt-pr')
    const exec = vi.fn<ExecCommandFn>(async (file, args, opts) => {
      expect(opts.cwd).toBe('/repo/wt-pr')
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/lsp\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: '2\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 533,
            title: 'feat(lsp): add LSP',
            state: 'OPEN',
            isDraft: false,
            url: 'https://github.com/acme/cairn/pull/533',
            baseRefName: 'main',
            headRefName: 'feat/lsp',
            body: 'PR body',
            statusCheckRollup: [
              { name: 'typecheck', status: 'COMPLETED', conclusion: 'SUCCESS' },
              { name: 'e2e-win', status: 'COMPLETED', conclusion: 'FAILURE' },
              { name: 'build', status: 'IN_PROGRESS', conclusion: null },
            ],
            comments: [{ author: { login: 'alice' }, body: 'Looks good', createdAt: '2026-12-16' }],
          }),
          stderr: '',
        }
      }
      throw new Error('unexpected')
    })

    const svc = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec,
    })

    const res = await svc.prCurrent({ sessionId: 's1' })
    expect(res.commitsAhead).toBe(2)
    expect(res.pr?.checks.map((c) => c.status)).toEqual(['pass', 'fail', 'pending'])
    expect(res.pr?.comments).toEqual([
      { author: 'alice', body: 'Looks good', createdAt: '2026-12-16' },
    ])
  })

  it('generates AI PR draft via auxiliary model and falls back to commit summary on failure', async () => {
    const { storage } = setupSession('/repo/wt-draft')
    const exec = vi.fn<ExecCommandFn>(async (file, args) => {
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'abc\n', stderr: '' }
      if (file === 'git' && args[0] === 'log') {
        return { stdout: 'feat: add pr view\nfix: handle empty diff\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'diff') return { stdout: ' 2 files changed\n', stderr: '' }
      throw new Error('unexpected')
    })
    const complete = vi.fn(async () => ({
      ok: true as const,
      text: '```json\n{"title": "feat(git): 集成 PR 视图", "body": "## 改动\\n- 支持查看与创建 PR"}\n```',
      usage: { inputTokens: 10, outputTokens: 20 },
    }))

    const svc = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => ({ apiKey: 'sk-test' }) },
      exec,
      complete,
    })

    const aiDraft = await svc.prDraft({ sessionId: 's1' })
    expect(aiDraft).toEqual({
      title: 'feat(git): 集成 PR 视图',
      body: '## 改动\n- 支持查看与创建 PR',
      baseRef: 'main',
      generatedBy: 'ai',
    })

    // Falls back gracefully if AI fails
    complete.mockRejectedValueOnce(new Error('rate limited'))
    const fallbackDraft = await svc.prDraft({ sessionId: 's1' })
    expect(fallbackDraft).toMatchObject({
      title: 'feat: add pr view',
      generatedBy: 'fallback',
    })
    expect(fallbackDraft.body).toContain('fix: handle empty diff')
  })

  it('pushes branch when requested and creates PR using array args, and fetches Issue/PR items', async () => {
    const { storage } = setupSession('/repo/wt-create')
    const exec = vi.fn<ExecCommandFn>(async (file, args) => {
      if (file === 'git' && args[0] === 'push') return { stdout: '', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'create') {
        return { stdout: 'https://github.com/acme/cairn/pull/535\n', stderr: '' }
      }
      if (file === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        throw new Error('not an issue')
      }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 535,
            title: 'Fix bug',
            state: 'OPEN',
            author: { login: 'bob' },
            url: 'https://github.com/acme/cairn/pull/535',
            body: 'Details',
            labels: [{ name: 'bug' }],
            comments: [],
          }),
          stderr: '',
        }
      }
      throw new Error('unexpected')
    })

    const svc = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec,
    })

    const created = await svc.prCreate({
      sessionId: 's1',
      title: 'feat: new pr',
      body: 'body text',
      baseRef: 'main',
      draft: true,
      pushBranch: true,
    })
    expect(created).toEqual({ number: 535, url: 'https://github.com/acme/cairn/pull/535' })
    expect(exec).toHaveBeenCalledWith(
      'git',
      ['push', '-u', 'origin', 'HEAD'],
      expect.objectContaining({ cwd: '/repo/wt-create' }),
    )
    expect(exec).toHaveBeenCalledWith(
      'gh',
      [
        'pr',
        'create',
        '--title',
        'feat: new pr',
        '--body',
        'body text',
        '--base',
        'main',
        '--draft',
      ],
      expect.objectContaining({ cwd: '/repo/wt-create' }),
    )

    // #535 falls back from issue view to pr view
    const item = await svc.getItem({ sessionId: 's1', ref: '#535' })
    expect(item).toMatchObject({ kind: 'pr', number: 535, author: 'bob', labels: ['bug'] })

    await expect(svc.getItem({ sessionId: 's1', ref: 'bad-ref' })).rejects.toMatchObject({
      code: GithubErrorCode.InvalidRef,
    })

    // Rejects short #ref on Gitee / private Git repos and surfaces private GitHub permission errors
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'git@gitee.com:acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/x\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: '1\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        const err = new Error(
          'HTTP 403: Resource protected by organization SAML enforcement',
        ) as Error & {
          stderr?: string
        }
        err.stderr = 'HTTP 403: Resource protected by organization SAML enforcement'
        throw err
      }
      throw new Error('unexpected')
    })
    await expect(svc.getItem({ sessionId: 's1', ref: '#12' })).rejects.toMatchObject({
      code: GithubErrorCode.InvalidRef,
    })
    await expect(svc.prCurrent({ sessionId: 's1' })).rejects.toMatchObject({
      code: GithubErrorCode.CommandFailed,
    })
  })

  it('covers check status mappings, prCurrent no-PR case, prCreate fallback & push error, and getItem URL --repo', async () => {
    const { storage } = setupSession('/repo/wt-edge')
    const exec = vi.fn<ExecCommandFn>(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'https://github.com/acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/edge\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') throw new Error('no symref')
      if (file === 'git' && args[0] === 'rev-list') {
        if (args[2] === 'origin/main..HEAD') throw new Error('no origin/main')
        return { stdout: '0\n', stderr: '' }
      }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        if (args.some((a) => a.includes('statusCheckRollup'))) {
          return {
            stdout: JSON.stringify({
              number: 10,
              title: 'Edge checks',
              state: 'MERGED',
              isDraft: true,
              url: 'https://github.com/acme/cairn/pull/10',
              baseRefName: 'main',
              headRefName: 'feat/edge',
              statusCheckRollup: [
                { context: 'ci/skipped', conclusion: 'SKIPPED', targetUrl: 'https://ci/1' },
                { context: 'ci/done', status: 'COMPLETED', conclusion: null },
                { context: 'ci/wait', status: 'IN_PROGRESS' },
              ],
              comments: [{ body: 'anon' }],
            }),
            stderr: '',
          }
        }
        return {
          stdout: JSON.stringify({ number: 11, url: 'https://github.com/acme/cairn/pull/11' }),
          stderr: '',
        }
      }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'create') {
        return { stdout: 'Created pull request\n', stderr: '' }
      }
      if (file === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 99,
            title: 'Explicit URL issue',
            state: 'CLOSED',
            author: {},
            url: 'https://github.com/other/repo/issues/99',
            labels: [],
            comments: [],
          }),
          stderr: '',
        }
      }
      if (file === 'git' && args[0] === 'push') {
        const err = new Error('push rejected') as Error & { stderr?: string }
        err.stderr = 'rejected'
        throw err
      }
      throw new Error('unexpected')
    })

    const svc = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec,
    })

    const current = await svc.prCurrent({ sessionId: 's1' })
    expect(current.pr?.checks.map((c) => c.status)).toEqual(['skipped', 'pass', 'pending'])
    expect(current.pr?.comments[0]?.author).toBe('unknown')

    // prCreate falls back to `gh pr view` when URL is not in stdout
    const createdFallback = await svc.prCreate({
      sessionId: 's1',
      title: 'T',
      body: 'B',
      pushBranch: false,
    })
    expect(createdFallback).toEqual({ number: 11, url: 'https://github.com/acme/cairn/pull/11' })

    const explicitItem = await svc.getItem({
      sessionId: 's1',
      ref: 'https://github.com/other/repo/issues/99',
    })
    expect(explicitItem.kind).toBe('issue')
    expect(exec).toHaveBeenCalledWith(
      'gh',
      [
        'issue',
        'view',
        '99',
        '--repo',
        'other/repo',
        '--json',
        'number,title,state,author,url,body,labels,comments',
      ],
      expect.anything(),
    )

    await expect(
      svc.prCreate({ sessionId: 's1', title: 'T', body: 'B', pushBranch: true }),
    ).rejects.toMatchObject({ code: GithubErrorCode.CommandFailed })

    // no pull requests found returns commitsAhead cleanly
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/x\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref')
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: '3\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        const err = new Error('no pull requests found for branch') as Error & { stderr?: string }
        err.stderr = 'no pull requests found for branch "feat/x"'
        throw err
      }
      throw new Error('unexpected')
    })
    expect(await svc.prCurrent({ sessionId: 's1' })).toEqual({ commitsAhead: 3 })

    // Covers check status variants, non-array comments, ENOENT in runGh, and prDraft edge cases
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'symbolic-ref')
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: 'bad\n', stderr: '' }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/empty\n', stderr: '' }
      if (file === 'git' && args[0] === 'log') return { stdout: '\n', stderr: '' }
      if (file === 'git' && args[0] === 'diff') return { stdout: '\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 12,
            title: 'More checks',
            state: 'CLOSED',
            isDraft: false,
            url: 'https://github.com/acme/cairn/pull/12',
            baseRefName: 'main',
            headRefName: 'feat/x',
            statusCheckRollup: [
              { name: 'err', conclusion: 'ERROR' },
              { name: 'to', conclusion: 'TIMED_OUT' },
              { name: 'neu', conclusion: 'NEUTRAL' },
              { name: 'can', conclusion: 'CANCELLED' },
            ],
            comments: null,
          }),
          stderr: '',
        }
      }
      if (file === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        const err = new Error('enoent') as Error & { code?: string }
        err.code = 'ENOENT'
        throw err
      }
      throw new Error('unexpected')
    })
    const more = await svc.prCurrent({ sessionId: 's1' })
    expect(more.commitsAhead).toBe(0)
    expect(more.pr?.checks.map((c) => c.status)).toEqual(['fail', 'fail', 'skipped', 'skipped'])
    expect(more.pr?.comments).toEqual([])
    await expect(svc.getItem({ sessionId: 's1', ref: '#1' })).rejects.toMatchObject({
      code: GithubErrorCode.GhUnavailable,
    })

    // prDraft with empty commits/diff falls back to branch name, and invalid JSON from AI falls back
    const emptyDraft = await svc.prDraft({ sessionId: 's1' })
    expect(emptyDraft).toMatchObject({ title: 'feat/empty', body: '', generatedBy: 'fallback' })

    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'abc\n', stderr: '' }
      if (file === 'git' && args[0] === 'log') return { stdout: 'fix: bug\n', stderr: '' }
      if (file === 'git' && args[0] === 'diff') return { stdout: '1 file\n', stderr: '' }
      throw new Error('unexpected')
    })
    const svcBadAi = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => ({ apiKey: 'sk' }) },
      exec,
      complete: async () => ({
        ok: true,
        text: '{bad json}',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    })
    expect((await svcBadAi.prDraft({ sessionId: 's1' })).generatedBy).toBe('fallback')

    // SessionNotFound, res.ok === false, parsed.body === '', getItem PR URL, mergeable/reviewDecision
    await expect(svcBadAi.status({ sessionId: 'missing' })).rejects.toMatchObject({
      code: GithubErrorCode.SessionNotFound,
    })
    const svcEmptyBodyAi = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => ({ apiKey: 'sk' }) },
      exec,
      complete: async () => ({
        ok: true,
        text: '{"title":"AI Title","body":""}',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    })
    const emptyBodyDraft = await svcEmptyBodyAi.prDraft({ sessionId: 's1', baseRef: 'main' })
    expect(emptyBodyDraft.generatedBy).toBe('ai')
    expect(emptyBodyDraft.body).toContain('fix: bug')

    const svcFailAi = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => ({ apiKey: 'sk' }) },
      exec,
      complete: async () => ({ ok: false, error: { code: 'timeout' }, retryable: false }),
    })
    expect((await svcFailAi.prDraft({ sessionId: 's1' })).generatedBy).toBe('fallback')

    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'https://github.com/acme/cairn.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/r\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref')
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: '1\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 77,
            title: 'PR with review',
            state: 'OPEN',
            isDraft: false,
            url: 'https://github.com/acme/cairn/pull/77',
            baseRefName: 'main',
            headRefName: 'feat/r',
            body: 'B',
            mergeable: 'MERGEABLE',
            reviewDecision: 'APPROVED',
            author: { login: 'carol' },
            labels: [{ name: '' }, { name: 'enhancement' }],
            statusCheckRollup: [],
            comments: [],
          }),
          stderr: '',
        }
      }
      throw new Error('unexpected')
    })
    const prWithReview = await svcBadAi.prCurrent({ sessionId: 's1' })
    expect(prWithReview.pr?.mergeable).toBe('MERGEABLE')
    expect(prWithReview.pr?.reviewDecision).toBe('APPROVED')
    const prItem = await svcBadAi.getItem({
      sessionId: 's1',
      ref: 'https://github.com/acme/cairn/pull/77',
    })
    expect(prItem).toMatchObject({ kind: 'pr', labels: ['enhancement'] })

    // Subdomain *.github.com, ssh:// remote, >10 comments, non-string AI body, empty stderr
    expect(parseGithubItemRef('https://sub.github.com/org/repo/issues/3')).toMatchObject({
      kind: 'issue',
      number: 3,
    })
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'ssh://git@github.com/acme/ssh-repo.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'main\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref')
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      if (file === 'gh' && args[0] === '--version') return { stdout: '2.50\n', stderr: '' }
      if (file === 'gh' && args[0] === 'auth') return { stdout: 'ok\n', stderr: '' }
      if (file === 'git' && args[0] === 'push') throw new Error('')
      throw new Error('unexpected')
    })
    expect(await svcBadAi.status({ sessionId: 's1' })).toMatchObject({ repo: 'acme/ssh-repo' })
    await expect(
      svcBadAi.prCreate({ sessionId: 's1', title: 'T', body: 'B', pushBranch: true }),
    ).rejects.toMatchObject({ code: GithubErrorCode.CommandFailed })

    // AI returns non-string body or empty title or plain text
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'abc\n', stderr: '' }
      if (file === 'git' && args[0] === 'log') return { stdout: 'c1\n', stderr: '' }
      if (file === 'git' && args[0] === 'diff') return { stdout: '\n', stderr: '' }
      throw new Error('unexpected')
    })
    for (const badText of ['plain text', '{"title":"  "}', '{"title":"T","body":123}']) {
      const svcVar = createGithubService({
        storage,
        settings: makeSettings(true),
        credentials: { resolve: async () => ({ apiKey: 'sk' }) },
        exec,
        complete: async () => ({
          ok: true,
          text: badText,
          usage: { inputTokens: 1, outputTokens: 1 },
        }),
      })
      await svcVar.prDraft({ sessionId: 's1' })
    }

    // >10 subjects, diffStat without subjects, >10 comments, missing author/labels/body, empty stderr
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'abc\n', stderr: '' }
      if (file === 'git' && args[0] === 'log') {
        return {
          stdout: Array.from({ length: 12 }, (_, i) => `commit ${i}`).join('\n'),
          stderr: '',
        }
      }
      if (file === 'git' && args[0] === 'diff') return { stdout: '3 files changed\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 88,
            title: 'Many comments',
            state: 'MERGED',
            isDraft: false,
            url: 'https://github.com/acme/cairn/pull/88',
            baseRefName: 'main',
            headRefName: 'feat/m',
            statusCheckRollup: [{ name: 'ok', conclusion: 'SUCCESS', detailsUrl: 'https://ci/ok' }],
            comments: Array.from({ length: 12 }, (_, i) => ({
              author: { login: `u${i}` },
              body: `c${i}`,
              createdAt: '2026-12-17',
            })),
          }),
          stderr: '',
        }
      }
      if (file === 'gh' && args[0] === 'issue' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 89,
            title: 'Minimal issue',
            state: 'OPEN',
            url: 'https://github.com/acme/cairn/issues/89',
          }),
          stderr: '',
        }
      }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'create') {
        throw new Error('')
      }
      throw new Error('unexpected')
    })
    const svcNoAi = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec,
    })
    const longDraft = await svcNoAi.prDraft({ sessionId: 's1' })
    expect(longDraft.body).toContain('commit 9')
    expect(longDraft.body).not.toContain('commit 10')

    const manyPr = await svcNoAi.prCurrent({ sessionId: 's1' })
    expect(manyPr.pr?.comments).toHaveLength(10)
    expect(manyPr.pr?.commentsCount).toBe(12)

    const minIssue = await svcNoAi.getItem({ sessionId: 's1', ref: '#89' })
    expect(minIssue).toMatchObject({ author: 'unknown', body: '', labels: [], comments: [] })

    await expect(
      svcNoAi.prCreate({ sessionId: 's1', title: 'T', body: 'B', pushBranch: false }),
    ).rejects.toMatchObject({ code: GithubErrorCode.CommandFailed })

    // Trailing slash remote, diffStat-only prDraft, state-only check, and git push Error(msg)
    exec.mockImplementation(async (file, args) => {
      if (file === 'git' && args[0] === 'remote') {
        return { stdout: 'https://github.com/acme/trail/\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/d\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref')
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      if (file === 'git' && args[0] === 'log') return { stdout: '', stderr: '' }
      if (file === 'git' && args[0] === 'diff') return { stdout: '2 files changed\n', stderr: '' }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: '0\n', stderr: '' }
      if (file === 'git' && args[0] === 'push') throw new Error('ssh timeout')
      if (file === 'gh' && args[0] === '--version') return { stdout: '2.50\n', stderr: '' }
      if (file === 'gh' && args[0] === 'auth') return { stdout: 'ok\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 90,
            title: 'State check',
            state: 'OPEN',
            isDraft: false,
            url: 'https://github.com/acme/trail/pull/90',
            baseRefName: 'main',
            headRefName: 'feat/d',
            statusCheckRollup: [{ name: 's1', state: 'FAILURE' }, { name: 's2' }],
            comments: [],
          }),
          stderr: '',
        }
      }
      throw new Error('unexpected')
    })
    expect(await svcNoAi.status({ sessionId: 's1' })).toMatchObject({ repo: 'acme/trail' })
    expect((await svcNoAi.prDraft({ sessionId: 's1' })).title).toBe('feat/d')
    expect((await svcNoAi.prCurrent({ sessionId: 's1' })).pr?.checks.map((c) => c.status)).toEqual([
      'fail',
      'pending',
    ])
    await expect(
      svcNoAi.prCreate({ sessionId: 's1', title: 'T', body: 'B', pushBranch: true }),
    ).rejects.toMatchObject({ code: GithubErrorCode.CommandFailed })

    // prCreate with baseRef only and draft only, plus real execFileAsync fallback on missing workspace
    exec.mockImplementation(async (file, args) => {
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'create') {
        return { stdout: 'https://github.com/acme/trail/pull/91\n', stderr: '' }
      }
      throw new Error('unexpected')
    })
    await expect(
      svcNoAi.prCreate({
        sessionId: 's1',
        title: 'T',
        body: 'B',
        baseRef: 'main',
        pushBranch: false,
      }),
    ).resolves.toEqual({ number: 91, url: 'https://github.com/acme/trail/pull/91' })
    await expect(
      svcNoAi.prCreate({ sessionId: 's1', title: 'T', body: 'B', draft: true, pushBranch: false }),
    ).resolves.toEqual({ number: 91, url: 'https://github.com/acme/trail/pull/91' })

    // prDraft with model configured but no credentials falls back cleanly
    const svcNoCreds = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => undefined },
      complete: async () => ({ ok: false, error: { code: 'no_key' }, retryable: false }),
      exec: async (file, args) => {
        if (file === 'git' && args[0] === 'symbolic-ref')
          return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
        if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/nc\n', stderr: '' }
        if (file === 'git' && args[0] === 'log') return { stdout: 'chore: init\n', stderr: '' }
        if (file === 'git' && args[0] === 'diff') return { stdout: '', stderr: '' }
        throw new Error('unexpected')
      },
    })
    expect((await svcNoCreds.prDraft({ sessionId: 's1' })).generatedBy).toBe('fallback')

    // Empty symbolic-ref and failing rev-list both fall back cleanly
    const svcSymEmpty = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec: async (file, args) => {
        if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/sym\n', stderr: '' }
        if (file === 'git' && args[0] === 'symbolic-ref') return { stdout: '\n', stderr: '' }
        if (file === 'git' && args[0] === 'rev-list') throw new Error('no rev')
        if (file === 'gh' && args[0] === 'pr') {
          const err = new Error('no pull requests found') as Error & { stderr?: string }
          err.stderr = 'no pull requests found'
          throw err
        }
        throw new Error('unexpected')
      },
    })
    expect(await svcSymEmpty.prCurrent({ sessionId: 's1' })).toEqual({ commitsAhead: 0 })

    // git@github.com:org/repo without .git, plain fenced JSON, and gh stderr error
    const svcSshNoGit = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => ({ apiKey: 'sk' }) },
      complete: async () => ({
        ok: true,
        text: '```\n{"title":"Fenced","body":"Body"}\n```',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
      exec: async (file, args) => {
        if (file === 'git' && args[0] === 'remote') {
          return { stdout: 'git@github.com:acme/no-dotgit\n', stderr: '' }
        }
        if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'main\n', stderr: '' }
        if (file === 'git' && args[0] === 'symbolic-ref')
          return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
        if (file === 'git' && args[0] === 'log') return { stdout: 'feat: x\n', stderr: '' }
        if (file === 'git' && args[0] === 'diff') return { stdout: '', stderr: '' }
        if (file === 'gh' && args[0] === '--version') return { stdout: '2.50\n', stderr: '' }
        if (file === 'gh' && args[0] === 'auth') return { stdout: 'ok\n', stderr: '' }
        if (file === 'gh' && args[0] === 'pr' && args[1] === 'create') {
          const err = new Error('fail') as Error & { stderr?: string }
          err.stderr = 'gh stderr error'
          throw err
        }
        throw new Error('unexpected')
      },
    })
    expect(await svcSshNoGit.status({ sessionId: 's1' })).toMatchObject({ repo: 'acme/no-dotgit' })
    expect(await svcSshNoGit.prDraft({ sessionId: 's1' })).toMatchObject({
      title: 'Fenced',
      body: 'Body',
      generatedBy: 'ai',
    })
    await expect(
      svcSshNoGit.prCreate({ sessionId: 's1', title: 'T', body: 'B', pushBranch: false }),
    ).rejects.toMatchObject({ code: GithubErrorCode.CommandFailed })

    // Comment without body, check with status QUEUED, and runGh error with message only
    const svcMore = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec: async (file, args) => {
        if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/q\n', stderr: '' }
        if (file === 'git' && args[0] === 'symbolic-ref')
          return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
        if (file === 'git' && args[0] === 'rev-list') return { stdout: '0\n', stderr: '' }
        if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          return {
            stdout: JSON.stringify({
              number: 92,
              title: 'Queued check',
              state: 'OPEN',
              isDraft: false,
              url: 'https://github.com/acme/cairn/pull/92',
              baseRefName: 'main',
              headRefName: 'feat/q',
              statusCheckRollup: [{ name: 'q', status: 'QUEUED', conclusion: null }],
              comments: [{ author: { login: 'a' } }],
            }),
            stderr: '',
          }
        }
        if (file === 'gh' && args[0] === 'pr' && args[1] === 'create') {
          throw new Error('gh message only')
        }
        throw new Error('unexpected')
      },
    })
    const qPr = await svcMore.prCurrent({ sessionId: 's1' })
    expect(qPr.pr?.checks[0]?.status).toBe('pending')
    expect(qPr.pr?.comments[0]?.body).toBe('')
    await expect(
      svcMore.prCreate({ sessionId: 's1', title: 'T', body: 'B', pushBranch: false }),
    ).rejects.toMatchObject({ code: GithubErrorCode.CommandFailed })
  })

  it('covers remaining status, draft, and prCurrent branches after main merge', async () => {
    const { storage } = setupSession('/repo/wt-cov-branches')
    const exec = vi.fn<ExecCommandFn>(async (file, args) => {
      if (file === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return { stdout: 'https://gitlab.com/acme/off.git\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') {
        return { stdout: 'abc123\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return { stdout: 'feat/cov\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'log') return { stdout: '\n', stderr: '' }
      if (file === 'git' && args[0] === 'diff' && args[1] === '--stat') {
        return { stdout: ' README.md | 2 +\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: '0\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        const err = new Error('gh failed') as Error & { stderr?: string }
        err.stderr = 'could not find pull request for branch'
        throw err
      }
      throw new Error(`unexpected ${file} ${args.join(' ')}`)
    })

    const svc = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => ({ apiKey: 'sk' }) },
      exec,
      complete: async () => ({
        ok: true,
        text: '```json\n\n```',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    })

    const status = await svc.status({ sessionId: 's1' })
    expect(status).toMatchObject({
      reason: 'not_github_repo',
      remoteKind: 'git',
      defaultBranch: 'main',
    })

    const draft = await svc.prDraft({ sessionId: 's1', baseRef: 'main' })
    expect(draft.generatedBy).toBe('fallback')
    expect(draft.title).toBe('feat/cov')
    expect(draft.baseRef).toBe('main')

    const execPr = vi.fn<ExecCommandFn>(async (file, args) => {
      if (file === 'git' && args[0] === 'rev-parse') return { stdout: 'feat/cov\n', stderr: '' }
      if (file === 'git' && args[0] === 'symbolic-ref') {
        return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
      }
      if (file === 'git' && args[0] === 'rev-list') return { stdout: '0\n', stderr: '' }
      if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({
            number: 70,
            title: 'Named check',
            state: 'OPEN',
            isDraft: false,
            url: 'https://github.com/acme/cairn/pull/70',
            baseRefName: 'main',
            headRefName: 'feat/cov',
            statusCheckRollup: [{ name: 'named-only', conclusion: 'SUCCESS' }],
            comments: [],
          }),
          stderr: '',
        }
      }
      throw new Error(`unexpected ${file} ${args.join(' ')}`)
    })
    const svcPr = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec: execPr,
    })
    const current = await svcPr.prCurrent({ sessionId: 's1' })
    expect(current.pr?.checks[0]).toMatchObject({ name: 'named-only', status: 'pass' })
    expect(await svc.prCurrent({ sessionId: 's1' })).toEqual({ commitsAhead: 0 })

    const svcNoRemote = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec: async (file, args) => {
        if (file === 'git' && args[0] === 'remote') throw new Error('no remote')
        if (file === 'git' && args[0] === 'symbolic-ref') throw new Error('no symref')
        throw new Error(`unexpected ${file}`)
      },
    })
    expect(await svcNoRemote.status({ sessionId: 's1' })).toMatchObject({
      reason: 'not_github_repo',
      remoteKind: 'none',
    })

    const svcDiffAi = createGithubService({
      storage,
      settings: makeSettings(true),
      credentials: { resolve: async () => ({ apiKey: 'sk' }) },
      complete: async () => ({
        ok: true,
        text: '{"title":"Only diff","body":"From stat"}',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
      exec: async (file, args) => {
        if (file === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') {
          return { stdout: 'deadbeef\n', stderr: '' }
        }
        if (file === 'git' && args[0] === 'log') return { stdout: '', stderr: '' }
        if (file === 'git' && args[0] === 'diff') return { stdout: '3 files changed\n', stderr: '' }
        if (file === 'git' && args[0] === 'symbolic-ref') {
          return { stdout: 'refs/remotes/origin/main\n', stderr: '' }
        }
        throw new Error(`unexpected ${file}`)
      },
    })
    expect(await svcDiffAi.prDraft({ sessionId: 's1' })).toMatchObject({
      title: 'Only diff',
      generatedBy: 'ai',
    })

    const svcKindless = createGithubService({
      storage,
      settings: makeSettings(false),
      credentials: { resolve: async () => undefined },
      exec: async (file, args) => {
        if (file === 'git' && args[0] === 'remote') {
          return { stdout: 'https://github.com/acme/cairn.git\n', stderr: '' }
        }
        if (file === 'gh' && args[0] === 'issue' && args[1] === 'view') {
          const err = new Error('not found') as Error & { stderr?: string }
          err.stderr = 'not found'
          throw err
        }
        if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          return {
            stdout: JSON.stringify({
              number: 5,
              title: 'Guessed PR',
              state: 'OPEN',
              url: 'https://github.com/acme/cairn/pull/5',
              labels: [{ name: 'bug' }, { name: undefined }],
            }),
            stderr: '',
          }
        }
        throw new Error(`unexpected ${file}`)
      },
    })
    const guessed = await svcKindless.getItem({ sessionId: 's1', ref: '5' })
    expect(guessed).toMatchObject({ kind: 'pr', labels: ['bug'] })
  })
})
