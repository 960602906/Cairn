import { execFile, execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_FIX_MAX_WATCHES,
  GithubErrorCode,
  RpcError,
  type AutoFixJob,
  type AutoFixJobStatus,
  type AutoFixTrigger,
  type GithubPullRequest,
  type GithubReviewComment,
} from '@cairn/protocol'
import type { GitResult, GitRunner } from '@cairn/checkpoint'
import { createMemoryStorage, type PullRequestWatchRecord, type Storage } from '@cairn/storage'
import {
  createAutoFixService,
  parseGitRemote,
  parseGithubRepoFromRemote,
  repairBrief,
  repairTrigger,
  type AutoFixService,
} from './auto-fix-service.js'
import { createSessionEventService } from './event-service.js'
import type { GithubService } from './github-service.js'
import type { SessionManager } from './session-manager.js'

const PULL: GithubPullRequest = {
  repo: 'o/r',
  number: 12,
  title: 'Fix the thing',
  url: 'https://github.com/o/r/pull/12',
  state: 'open',
  draft: false,
  headRef: 'fix',
  headSha: 'abcdef1234567890',
  headRepo: 'o/r',
  baseRef: 'main',
  baseSha: '0000000000000000000000000000000000000001',
  mergeableState: 'clean',
  checks: [
    { id: 1, name: 'test', status: 'completed', conclusion: 'failure' },
    { id: 2, name: 'lint', status: 'completed', conclusion: 'success' },
  ],
}

const GREEN: GithubPullRequest = {
  ...PULL,
  checks: [{ id: 2, name: 'lint', status: 'completed', conclusion: 'success' }],
}

const projectPath = join(tmpdir(), 'cairn-auto-fix-project')

let root: string
let storage: Storage
let events: ReturnType<typeof createSessionEventService>
let prompt: ReturnType<typeof vi.fn>
let abort: ReturnType<typeof vi.fn>
let gitRun: ReturnType<typeof vi.fn>
let pulls: ReturnType<typeof vi.fn>
let commitChecks: ReturnType<typeof vi.fn>
let mergePr: ReturnType<typeof vi.fn>
let enableAuto: ReturnType<typeof vi.fn>
let logs: ReturnType<typeof vi.fn>
let comments: ReturnType<typeof vi.fn>
let errors: unknown[]
let clock: number

function gitResult(code = 0, stderr = ''): GitResult {
  return { code, stdout: Buffer.from(''), stderr }
}

/** 等后台回收（`void removeWorktree`）跑完：它跨了一次异步 git 调用。 */
const flushTimers = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

type InjectedAutoFixGithub = Parameters<typeof createAutoFixService>[0]['github']

function autoFixGithubStub(partial: object): InjectedAutoFixGithub {
  return {
    commitCheckRuns: vi.fn(async () => []),
    mergePullRequest: vi.fn(async () => ({ sha: 'merge11111111111111111111111111111111' })),
    enablePullRequestAutoMerge: vi.fn(async () => undefined),
    ...partial,
  } as unknown as InjectedAutoFixGithub
}

function setup(
  overrides: {
    pull?: GithubPullRequest
    token?: string | undefined
    comments?: GithubReviewComment[]
    onJobFinished?: (job: AutoFixJob, watch: PullRequestWatchRecord) => void
    isSessionBusy?: (sessionId: string) => boolean
  } = {},
) {
  clock = 1_000
  storage = createMemoryStorage({ now: () => clock })
  events = createSessionEventService({ storage })
  prompt = vi.fn(() => ({ messageId: 'm1' }))
  abort = vi.fn(async () => undefined)
  gitRun = vi.fn(async () => gitResult())
  pulls = vi.fn(async () => overrides.pull ?? PULL)
  commitChecks = vi.fn(async () => [])
  mergePr = vi.fn(async () => ({ sha: 'merge11111111111111111111111111111111' }))
  enableAuto = vi.fn(async () => undefined)
  logs = vi.fn(async () => ({ text: 'TypeError: boom', truncated: false }))
  comments = vi.fn(async () => overrides.comments ?? [])
  errors = []
  const git = { binary: 'git', run: gitRun } as unknown as GitRunner
  const github = {
    pullRequest: pulls,
    commitCheckRuns: commitChecks,
    mergePullRequest: mergePr,
    enablePullRequestAutoMerge: enableAuto,
    checkLog: logs,
    reviewComments: comments,
  } as unknown as Pick<
    GithubService,
    | 'pullRequest'
    | 'commitCheckRuns'
    | 'mergePullRequest'
    | 'enablePullRequestAutoMerge'
    | 'checkLog'
    | 'reviewComments'
  >
  const sessions = { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>
  const service = createAutoFixService({
    storage,
    events,
    github,
    sessions,
    git,
    worktreesRoot: root,
    ...(overrides.token === undefined ? {} : { githubToken: async () => overrides.token }),
    ...(overrides.onJobFinished === undefined ? {} : { onJobFinished: overrides.onJobFinished }),
    ...(overrides.isSessionBusy === undefined ? {} : { isSessionBusy: overrides.isSessionBusy }),
    now: () => clock,
    createId: (() => {
      let counter = 0
      return () => `id-${++counter}`
    })(),
    onError: (error) => errors.push(error),
  })
  return service
}

/** 用同一份存储与注入重建服务：模拟应用重启（暂停、移除等用户状态应来自存储）。 */
function restartService(): AutoFixService {
  const git = { binary: 'git', run: gitRun } as unknown as GitRunner
  const github = {
    pullRequest: pulls,
    commitCheckRuns: commitChecks,
    mergePullRequest: mergePr,
    enablePullRequestAutoMerge: enableAuto,
    checkLog: logs,
    reviewComments: comments,
  } as unknown as Pick<
    GithubService,
    | 'pullRequest'
    | 'commitCheckRuns'
    | 'mergePullRequest'
    | 'enablePullRequestAutoMerge'
    | 'checkLog'
    | 'reviewComments'
  >
  const sessions = { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>
  return createAutoFixService({
    storage,
    events,
    github,
    sessions,
    git,
    worktreesRoot: root,
    now: () => clock,
    onError: (error) => errors.push(error),
  })
}

function addWatch(
  service: AutoFixService,
  input?: Partial<Parameters<AutoFixService['addWatch']>[0]>,
) {
  return service.addWatch({
    repo: 'o/r',
    prNumber: 12,
    projectPath,
    ...input,
  })
}

/** 直接写存储，避免 `addWatch` 附带的异步轮询干扰断言。 */
function seedWatch(
  service: AutoFixService,
  patch: { attempts?: number; maxAttempts?: number; triggers?: AutoFixTrigger[] } = {},
) {
  storage.autoFix.watches.create({
    watchId: 'w1',
    repo: 'o/r',
    prNumber: 12,
    projectPath,
    triggers: patch.triggers ?? ['ci', 'conflict'],
    maxAttempts: patch.maxAttempts ?? 3,
  })
  if (patch.attempts !== undefined) {
    storage.autoFix.watches.update('w1', { attempts: patch.attempts })
  }
  return service
}

/** 写入一个自动修复会话的任务，并按需建好它的工作区目录。 */
function seedSession(
  service: AutoFixService,
  options: { status?: AutoFixJobStatus; directory?: boolean } = {},
) {
  seedWatch(service)
  storage.autoFix.jobs.create({
    jobId: 'j1',
    watchId: 'w1',
    trigger: 'ci',
    signature: 'abcdef1234567890:test',
    status: options.status ?? 'running',
    attempt: 1,
    sessionId: 's1',
  })
  const directory = join(root, 'pr-w1')
  if (options.directory !== false) mkdirSync(directory, { recursive: true })
  return directory
}

/** 按 Git 子命令返回预设结果；未列出的步骤视为成功。 */
function gitByStep(
  overrides: {
    fetch?: GitResult
    catFile?: GitResult
    ancestor?: GitResult
    head?: GitResult
    push?: GitResult
    merge?: GitResult
    unmerged?: string[]
    unmergedCode?: number
  } = {},
) {
  gitRun.mockImplementation(async (args: string[]) => {
    if (args.includes('fetch')) return overrides.fetch ?? gitResult()
    if (args.includes('cat-file')) return overrides.catFile ?? gitResult()
    if (args.includes('merge-base')) return overrides.ancestor ?? gitResult()
    if (args.includes('merge')) return overrides.merge ?? gitResult()
    if (args.includes('diff')) {
      return {
        code: overrides.unmergedCode ?? 0,
        stdout: Buffer.from((overrides.unmerged ?? []).join('\n')),
        stderr: '',
      }
    }
    if (args.includes('rev-parse')) {
      return overrides.head ?? { code: 0, stdout: Buffer.from('local123\n'), stderr: '' }
    }
    if (args.includes('push')) return overrides.push ?? gitResult()
    return gitResult()
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cairn-autofix-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('repairTrigger', () => {
  it('signs a CI failure with the head commit and sorted check names', () => {
    const pull = {
      ...PULL,
      checks: [
        { id: 3, name: 'zeta', status: 'completed', conclusion: 'timed_out' as const },
        { id: 2, name: 'alpha', status: 'completed', conclusion: 'failure' as const },
        { id: 4, name: 'ok', status: 'completed', conclusion: 'success' as const },
        { id: 5, name: 'skipped', status: 'completed', conclusion: 'skipped' as const },
      ],
    }
    expect(repairTrigger(pull, ['ci'])).toEqual({
      trigger: 'ci',
      signature: 'abcdef1234567890:alpha,zeta',
      failed: ['alpha', 'zeta'],
    })
  })

  it('uses the head commit for a merge conflict and ignores disabled triggers', () => {
    const dirty = { ...PULL, mergeableState: 'dirty', checks: [] }
    expect(repairTrigger(dirty, ['conflict'])).toEqual({
      trigger: 'conflict',
      signature: 'abcdef1234567890',
      failed: [],
    })
    expect(repairTrigger(dirty, ['ci'])).toBeUndefined()
    expect(repairTrigger(PULL, ['conflict'])).toBeUndefined()
  })

  it('signs new review comments with the latest comment id', () => {
    const newComments: GithubReviewComment[] = [
      { id: 40, author: 'ann', body: 'Please rename this.', path: 'src/a.ts', line: 7 },
      { id: 42, author: 'bob', body: 'Nit: typo.' },
    ]
    expect(repairTrigger(PULL, ['comment'], newComments)).toEqual({
      trigger: 'comment',
      signature: 'abcdef1234567890:comment:42',
      failed: [],
      comments: newComments,
    })
    expect(repairTrigger(PULL, ['comment'], [])).toBeUndefined()
    // 检查项优先于评审意见：同一轮里先修失败的检查。
    expect(repairTrigger(PULL, ['ci', 'comment'], newComments)?.trigger).toBe('ci')
  })

  it('does not treat running or neutral checks as failures', () => {
    const pull = {
      ...PULL,
      checks: [
        { id: 1, name: 'running', status: 'in_progress' },
        { id: 2, name: 'neutral', status: 'completed', conclusion: 'neutral' as const },
      ],
    }
    expect(repairTrigger(pull, ['ci'])).toBeUndefined()
  })
})

describe('repairBrief', () => {
  it('states the boundaries and includes the failing log', () => {
    const brief = repairBrief({
      pull: PULL,
      trigger: 'ci',
      failed: ['test'],
      worktree: '/tmp/pr-w1',
      log: 'boom',
    })
    expect(brief).toContain('PR：o/r#12 Fix the thing')
    expect(brief).toContain('失败的检查：test')
    expect(brief).toContain('/tmp/pr-w1')
    expect(brief).toContain('git_commit')
    expect(brief).toContain('git_push')
    expect(brief).toContain('不要强制推送')
    expect(brief).toContain('boom')
  })

  it('explains the merge that was already started and lists conflict files', () => {
    const brief = repairBrief({
      pull: { ...PULL, mergeableState: 'dirty', checks: [] },
      trigger: 'conflict',
      failed: [],
      worktree: '/tmp/pr-w1',
      conflicts: ['src/a.ts', 'src/b.ts'],
    })
    expect(brief).toContain('git merge origin/main')
    expect(brief).toContain('- src/a.ts')
    expect(brief).toContain('- src/b.ts')
    expect(brief).toContain('不要 rebase')
    expect(brief).toContain('git_commit')
  })

  it('lists new review comments with their location and author', () => {
    const brief = repairBrief({
      pull: PULL,
      trigger: 'comment',
      failed: [],
      worktree: '/tmp/pr-w1',
      comments: [
        { id: 40, author: 'ann', body: 'Please rename this.', path: 'src/a.ts', line: 7 },
        { id: 41, author: 'bob', body: 'Nit: typo.' },
      ],
    })
    expect(brief).toContain('评审意见：2 条')
    expect(brief).toContain('@ann（src/a.ts:7）：Please rename this.')
    expect(brief).toContain('@bob：Nit: typo.')
  })

  it('truncates long comment lists and bodies', () => {
    const many: GithubReviewComment[] = Array.from({ length: 22 }, (_, index) => ({
      id: index + 1,
      author: 'ann',
      body: `comment ${index + 1} ${'x'.repeat(900)}`,
    }))
    const brief = repairBrief({
      pull: PULL,
      trigger: 'comment',
      failed: [],
      worktree: '/tmp/pr-w1',
      comments: many,
    })
    expect(brief).toContain('（其余 2 条可用 pr_comments 查看）')
    expect(brief).not.toContain('comment 21')
    expect(brief.indexOf('comment 1 ')).toBeGreaterThan(0)
  })
})

describe('auto-fix service', () => {
  it('adds a watched pull request and lists it', () => {
    const service = setup()
    const status = addWatch(service)
    expect(status.watches).toHaveLength(1)
    expect(status.watches[0]).toMatchObject({
      repo: 'o/r',
      prNumber: 12,
      enabled: true,
      triggers: ['ci', 'conflict'],
      maxAttempts: 3,
    })
    expect(service.status().paused).toBe(false)
  })

  it('starts a watch for a pull request from a normal session', async () => {
    const service = setup()
    storage.projects.create({ projectId: 'p1', name: 'demo', path: projectPath })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: projectPath,
      title: 'demo',
    })

    const watch = await service.watchFromSession('s1', { repo: 'o/r', prNumber: 12 })

    expect(watch).toMatchObject({
      repo: 'o/r',
      prNumber: 12,
      projectPath,
      triggers: ['ci', 'conflict'],
    })
    expect(pulls).toHaveBeenCalledWith({ repo: 'o/r', number: 12 })
    expect(service.status().watches).toHaveLength(1)
  })

  it('does not watch when the pull request cannot be read', async () => {
    const service = setup()
    pulls.mockRejectedValueOnce(new RpcError('github.not_connected'))
    storage.projects.create({ projectId: 'p1', name: 'demo', path: projectPath })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: projectPath,
      title: 'demo',
    })

    await expect(service.watchFromSession('s1', { repo: 'o/r', prNumber: 12 })).rejects.toThrow(
      /github.not_connected/,
    )
    expect(service.status().watches).toHaveLength(0)
  })

  it('rejects a duplicate watch and more than the limit', () => {
    const service = setup()
    addWatch(service)
    expect(() => addWatch(service)).toThrow(RpcError)
    for (let index = 0; index < 20; index += 1) {
      storage.autoFix.watches.create({
        watchId: `w-${index}`,
        repo: `o/r${index}`,
        prNumber: 1,
        projectPath,
        triggers: ['ci'],
        maxAttempts: 3,
      })
    }
    expect(() => addWatch(service, { repo: 'o/other' })).toThrow(/autofix.too_many/)
  })

  it('opens an auto-fix session in a worktree when CI fails', async () => {
    const service = seedWatch(setup())
    await service.poll()

    const watch = storage.autoFix.watches.get('w1')!
    expect(watch.attempts).toBe(1)
    expect(watch.lastSignature).toBe('abcdef1234567890:test')
    const jobs = storage.autoFix.jobs.list()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ trigger: 'ci', status: 'running', attempt: 1 })
    expect(jobs[0]!.sessionId).toBe('id-3')

    const session = storage.sessions.get('id-3')!
    expect(session).toMatchObject({ kind: 'auto-fix', title: '自动修复 o/r#12' })
    expect(session.workspacePath).toBe(join(root, 'pr-w1'))
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'id-3',
        content: [
          expect.objectContaining({ type: 'text', text: expect.stringContaining('git_push') }),
        ],
      }),
    )
    expect(logs).toHaveBeenCalledWith({ repo: 'o/r', checkRunId: 1 })
    // 工作区目录由 git worktree add 创建，这里断言调用参数而不依赖真实 Git。
    expect(gitRun).toHaveBeenCalledWith(
      expect.arrayContaining(['worktree', 'add', '--detach', join(root, 'pr-w1')]),
      { allowFail: true },
    )
  })

  it('does not repair the same head commit twice', async () => {
    const service = seedWatch(setup())
    await service.poll()
    await service.poll()
    expect(storage.autoFix.jobs.list()).toHaveLength(1)
    expect(prompt).toHaveBeenCalledTimes(1)
  })

  it('triggers on a merge conflict and records the head commit', async () => {
    const service = seedWatch(setup({ pull: { ...PULL, checks: [], mergeableState: 'dirty' } }))
    await service.poll()
    const job = storage.autoFix.jobs.list()[0]!
    expect(job).toMatchObject({ trigger: 'conflict', signature: 'abcdef1234567890' })
  })

  it('gives up and disables the watch once attempts are exhausted', async () => {
    const service = seedWatch(setup(), { attempts: 3, maxAttempts: 3 })
    await service.poll()
    expect(prompt).not.toHaveBeenCalled()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.jobs.list()[0]).toMatchObject({
      status: 'gave_up',
      trigger: 'ci',
      attempt: 3,
    })
  })

  it('disables a watch whose pull request was closed', async () => {
    const service = seedWatch(setup({ pull: { ...PULL, state: 'closed' } }))
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.jobs.list()).toEqual([])
  })

  it('reclaims the worktree once the pull request is closed', async () => {
    const service = setup({ pull: { ...PULL, state: 'closed' } })
    const directory = seedSession(service, { status: 'pushed' })
    writeFileSync(join(directory, 'leftover.txt'), 'x')
    await service.poll()
    await flushTimers()
    expect(existsSync(directory)).toBe(false)
    expect(gitRun).toHaveBeenCalledWith(
      expect.arrayContaining(['worktree', 'remove', '--force', directory]),
      { allowFail: true },
    )
  })

  it('reclaims the worktree after giving up', async () => {
    const service = seedWatch(setup(), { attempts: 3, maxAttempts: 3 })
    const directory = join(root, 'pr-w1')
    mkdirSync(directory, { recursive: true })
    await service.poll()
    await flushTimers()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(existsSync(directory)).toBe(false)
  })

  it('defers worktree cleanup while the repair session is still running', async () => {
    let busy = true
    const service = setup({
      pull: { ...PULL, state: 'closed' },
      isSessionBusy: () => busy,
    })
    const directory = seedSession(service, { status: 'pushed' })
    await service.poll()
    await flushTimers()
    // 会话还在用它：目录保留，等空闲后再回收。
    expect(existsSync(directory)).toBe(true)

    busy = false
    await service.poll()
    await flushTimers()
    expect(existsSync(directory)).toBe(false)
  })

  it('marks the job failed when the repair run completes without pushing', async () => {
    const service = seedWatch(setup())
    await service.poll()
    const job = storage.autoFix.jobs.list()[0]!
    events.publish([
      {
        v: 1,
        sessionId: job.sessionId!,
        runId: job.sessionId!,
        ts: clock,
        type: 'turn.completed',
        payload: { durationMs: 5 },
      },
    ])
    expect(storage.autoFix.jobs.get(job.jobId)).toMatchObject({
      status: 'failed',
      detail: '修复完成但未推送提交',
    })
  })

  it('keeps the job pushed when repair ends after nothing-to-push on an in-sync head', async () => {
    const service = seedWatch(setup({ token: 'secret-token' }))
    await service.poll()
    const job = storage.autoFix.jobs.list()[0]!
    mkdirSync(join(root, 'pr-w1'), { recursive: true })
    gitByStep({ head: { code: 0, stdout: Buffer.from(`${PULL.headSha}\n`), stderr: '' } })
    await expect(service.push(job.sessionId!)).rejects.toThrow(/autofix.nothing_to_push/)
    expect(storage.autoFix.jobs.get(job.jobId)).toMatchObject({
      status: 'pushed',
      detail: '远端已包含等价修复，无需推送',
    })
    events.publish([
      {
        v: 1,
        sessionId: job.sessionId!,
        runId: job.sessionId!,
        ts: clock,
        type: 'turn.completed',
        payload: { durationMs: 5 },
      },
    ])
    expect(storage.autoFix.jobs.get(job.jobId)).toMatchObject({
      status: 'pushed',
      detail: '远端已包含等价修复，无需推送',
    })
  })

  it('marks the job failed when the run fails or the session crashes', async () => {
    const service = seedWatch(setup())
    await service.poll()
    const first = storage.autoFix.jobs.list()[0]!
    events.publish([
      {
        v: 1,
        sessionId: first.sessionId!,
        runId: first.sessionId!,
        ts: clock,
        type: 'turn.aborted',
        payload: { reason: 'user' },
      },
    ])
    expect(storage.autoFix.jobs.get(first.jobId)!.status).toBe('failed')
  })

  it('reports a worktree failure without leaking remote credentials', async () => {
    const service = seedWatch(setup())
    const remote = ['https://user:', 'hunter2', '@host/repo'].join('')
    gitRun.mockResolvedValueOnce(gitResult(1, `fatal: ${remote} not found`))
    await service.poll()
    const job = storage.autoFix.jobs.list()[0]!
    expect(job.status).toBe('failed')
    expect(job.detail).toContain('***@')
    expect(job.detail).not.toContain('hunter2')
    expect(prompt).not.toHaveBeenCalled()
  })

  it('keeps polling after a GitHub error and reports it', async () => {
    const service = seedWatch(setup())
    pulls.mockRejectedValueOnce(new RpcError('github.network'))
    await service.poll()
    expect(errors).toHaveLength(1)
    expect(storage.autoFix.jobs.list()).toEqual([])
    await service.poll()
    expect(storage.autoFix.jobs.list()).toHaveLength(1)
  })

  it('skips evaluation while paused and resumes after unpausing', async () => {
    const service = seedWatch(setup())
    service.setPaused({ paused: true })
    await service.poll()
    expect(storage.autoFix.jobs.list()).toEqual([])
    service.setPaused({ paused: false })
    await service.poll()
    expect(storage.autoFix.jobs.list()).toHaveLength(1)
  })

  it('remembers the paused flag across service restarts', async () => {
    const service = seedWatch(setup())
    service.setPaused({ paused: true })
    expect(storage.autoFix.paused()).toBe(true)

    const restarted = restartService()
    expect(restarted.status().paused).toBe(true)
    await restarted.poll()
    expect(storage.autoFix.jobs.list()).toEqual([])

    restarted.setPaused({ paused: false })
    expect(storage.autoFix.paused()).toBe(false)
    await restarted.poll()
    expect(storage.autoFix.jobs.list()).toHaveLength(1)
  })

  it('persists user removals and stops every watch of a removed project', async () => {
    const service = seedWatch(setup())
    storage.autoFix.watches.create({
      watchId: 'w2',
      repo: 'o/other',
      prNumber: 13,
      projectPath: join(tmpdir(), 'cairn-auto-fix-other'),
      triggers: ['conflict'],
      maxAttempts: 3,
    })

    await service.removeProjectWatches({ projectPath })

    expect(storage.autoFix.watches.list().map((watch) => watch.watchId)).toEqual(['w2'])
    expect(storage.autoFix.dismissals.has('pull:o/r#12')).toBe(true)
    expect(storage.autoFix.dismissals.has('pull:o/other#13')).toBe(false)

    // 重启后仍然记得：自动发现不会把用户的移除再补回来。
    const restarted = restartService()
    expect(restarted.status().watches.map((watch) => watch.watchId)).toEqual(['w2'])
    expect(storage.autoFix.dismissals.has('pull:o/r#12')).toBe(true)
  })

  it('cancels active repairs when paused and gives the attempt back', () => {
    const service = seedWatch(setup())
    storage.autoFix.jobs.create({
      jobId: 'j1',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'abcdef1234567890:test',
      status: 'running',
      attempt: 2,
      sessionId: 's1',
    })
    storage.autoFix.watches.update('w1', { attempts: 2, lastSignature: 'abcdef1234567890:test' })
    const listener = vi.fn()
    service.subscribe(listener)

    service.setPaused({ paused: true })

    const job = storage.autoFix.jobs.get('j1')!
    expect(job.status).toBe('cancelled')
    expect(job.detail).toBe('paused')
    const watch = storage.autoFix.watches.get('w1')!
    expect(watch.attempts).toBe(1)
    expect(watch.lastSignature).toBeUndefined()
    expect(abort).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(listener).toHaveBeenCalled()
  })

  it('does not open a session when paused while preparing the worktree', async () => {
    const service = seedWatch(setup())
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('fetch')) service.setPaused({ paused: true })
      return gitResult()
    })

    await service.poll()

    expect(storage.autoFix.jobs.list().map((job) => job.status)).toEqual(['cancelled'])
    expect(storage.autoFix.watches.get('w1')!.attempts).toBe(0)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('polls right away when resuming', async () => {
    const service = seedWatch(setup())
    service.setPaused({ paused: true })
    expect(storage.autoFix.jobs.list()).toEqual([])

    service.setPaused({ paused: false })

    await vi.waitFor(() => expect(storage.autoFix.jobs.list()).toHaveLength(1))
  })

  it('re-enables a watch and re-evaluates the same commit', async () => {
    const service = seedWatch(setup())
    service.updateWatch({ watchId: 'w1', enabled: false })
    service.updateWatch({ watchId: 'w1', enabled: true })
    expect(storage.autoFix.watches.get('w1')!.lastSignature).toBeUndefined()
  })

  it('removes the watch, its jobs and its worktree', async () => {
    const service = seedWatch(setup())
    await service.poll()
    mkdirSync(join(root, 'pr-w1'), { recursive: true })
    await service.removeWatch({ watchId: 'w1' })
    expect(storage.autoFix.watches.list()).toEqual([])
    expect(storage.autoFix.jobs.list()).toEqual([])
    expect(gitRun).toHaveBeenCalledWith(
      ['-C', projectPath, 'worktree', 'remove', '--force', join(root, 'pr-w1')],
      { allowFail: true },
    )
    expect(existsSync(join(root, 'pr-w1'))).toBe(false)
  })

  it('marks jobs left running by the previous process as failed on start', () => {
    const service = seedWatch(setup())
    storage.autoFix.jobs.create({
      jobId: 'old-job',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'abcdef1234567890:test',
      status: 'running',
      attempt: 1,
    })
    service.start()
    service.stop()
    expect(storage.autoFix.jobs.get('old-job')!.status).toBe('failed')
    expect(storage.autoFix.jobs.get('old-job')!.detail).toBe('interrupted')
  })

  it('notifies subscribers when watches or jobs change', async () => {
    const service = seedWatch(setup())
    const listener = vi.fn()
    const off = service.subscribe(listener)
    await service.poll()
    expect(listener).toHaveBeenCalled()
    off()
    listener.mockClear()
    service.setPaused({ paused: true })
    expect(listener).not.toHaveBeenCalled()
  })

  it('only refreshes the timestamp when nothing needs repair', async () => {
    const service = seedWatch(
      setup({
        pull: {
          ...PULL,
          checks: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }],
        },
      }),
    )
    await service.poll()
    expect(storage.autoFix.jobs.list()).toEqual([])
    expect(storage.autoFix.watches.get('w1')!.lastEvaluatedAt).toBe(clock)
  })

  it('marks jobs failed when a run fails or the session crashes', async () => {
    const service = seedWatch(setup())
    storage.autoFix.watches.create({
      watchId: 'w2',
      repo: 'o/r',
      prNumber: 13,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    await service.poll()
    const failed = storage.autoFix.jobs.list().find((job) => job.watchId === 'w1')!
    const crashed = storage.autoFix.jobs.list().find((job) => job.watchId === 'w2')!
    events.publish([
      {
        v: 1,
        sessionId: failed.sessionId!,
        runId: failed.sessionId!,
        ts: clock,
        type: 'turn.failed',
        payload: { error: { code: 'run.internal_error' }, retryable: true },
      },
    ])
    events.publish([
      {
        v: 1,
        sessionId: crashed.sessionId!,
        runId: crashed.sessionId!,
        ts: clock,
        type: 'session.crashed',
        payload: { error: { code: 'host.crashed' } },
      },
    ])
    expect(storage.autoFix.jobs.get(failed.jobId)!.status).toBe('failed')
    expect(storage.autoFix.jobs.get(crashed.jobId)).toMatchObject({
      status: 'failed',
      detail: '修复会话异常退出',
    })
  })

  it('ignores completion events for finished or removed jobs', async () => {
    const service = seedWatch(setup())
    await service.poll()
    const job = storage.autoFix.jobs.list()[0]!
    storage.autoFix.jobs.update(job.jobId, { status: 'passed' })
    const completed = [
      {
        v: 1 as const,
        sessionId: job.sessionId!,
        runId: job.sessionId!,
        ts: clock,
        type: 'turn.completed' as const,
        payload: { durationMs: 1 },
      },
    ]
    events.publish(completed)
    expect(storage.autoFix.jobs.get(job.jobId)!.status).toBe('passed')
    await service.removeWatch({ watchId: 'w1' })
    events.publish(completed)
    expect(storage.autoFix.jobs.list()).toEqual([])
  })

  it('reuses an existing worktree and resets it to the head commit', async () => {
    const service = seedWatch(setup())
    mkdirSync(join(root, 'pr-w1'), { recursive: true })
    await service.poll()
    expect(gitRun).toHaveBeenCalledWith(
      ['-C', join(root, 'pr-w1'), 'reset', '--hard', 'abcdef1234567890'],
      { allowFail: true },
    )
    expect(storage.autoFix.jobs.list()[0]!.status).toBe('running')
  })

  it('fails the job when the commit is missing or the worktree cannot be prepared', async () => {
    const missing = seedWatch(setup())
    gitRun.mockResolvedValueOnce(gitResult()).mockResolvedValueOnce(gitResult(1, 'not found'))
    await missing.poll()
    const missingJob = storage.autoFix.jobs.list()[0]!
    expect(missingJob.status).toBe('failed')
    expect(missingJob.detail).toContain('找不到')
    expect(prompt).not.toHaveBeenCalled()
  })

  it('fails the job when the existing worktree cannot be reset', async () => {
    const service = seedWatch(setup())
    mkdirSync(join(root, 'pr-w1'), { recursive: true })
    gitRun
      .mockResolvedValueOnce(gitResult())
      .mockResolvedValueOnce(gitResult())
      .mockResolvedValueOnce(gitResult(1, 'reset failed'))
    await service.poll()
    expect(storage.autoFix.jobs.list()[0]!.detail).toContain('重置监视工作区失败')
  })

  it('fails the job when the worktree cannot be created', async () => {
    const service = seedWatch(setup())
    gitRun
      .mockResolvedValueOnce(gitResult())
      .mockResolvedValueOnce(gitResult())
      .mockResolvedValueOnce(gitResult(1, 'add failed'))
    await service.poll()
    expect(storage.autoFix.jobs.list()[0]!.detail).toContain('创建监视工作区失败')
  })

  it('reports a non-Error failure as text', async () => {
    const service = seedWatch(setup())
    gitRun.mockRejectedValueOnce('plain failure')
    await service.poll()
    expect(storage.autoFix.jobs.list()[0]!.detail).toBe('plain failure')
  })

  it('starts the repair even when the failure log cannot be read', async () => {
    const service = seedWatch(setup())
    logs.mockRejectedValueOnce(new RpcError('github.log_unavailable'))
    await service.poll()
    expect(errors).toHaveLength(1)
    expect(storage.autoFix.jobs.list()[0]!.status).toBe('running')
    const brief = (prompt.mock.calls[0]![0] as { content: [{ text: string }] }).content[0].text
    expect(brief).not.toContain('```')
  })

  it('reports an error thrown by a subscriber', async () => {
    const service = seedWatch(setup())
    service.subscribe(() => {
      throw new Error('listener failed')
    })
    await service.poll()
    expect(errors.length).toBeGreaterThan(0)
    expect(storage.autoFix.jobs.list()[0]!.status).toBe('running')
  })

  it('updates triggers and attempts without re-enabling the watch', () => {
    const service = seedWatch(setup())
    const status = service.updateWatch({ watchId: 'w1', triggers: ['ci'], maxAttempts: 5 })
    expect(status.watches[0]).toMatchObject({ triggers: ['ci'], maxAttempts: 5, enabled: true })
  })

  it('rejects removing an unknown watch', async () => {
    const service = seedWatch(setup())
    await expect(service.removeWatch({ watchId: 'missing' })).rejects.toThrow(/storage.not_found/)
  })

  it('prunes the worktree list when removal fails', async () => {
    const service = seedWatch(setup())
    mkdirSync(join(root, 'pr-w1'), { recursive: true })
    gitRun.mockResolvedValueOnce(gitResult(1, 'locked'))
    await service.removeWatch({ watchId: 'w1' })
    expect(gitRun).toHaveBeenCalledWith(['-C', projectPath, 'worktree', 'prune'], {
      allowFail: true,
    })
  })

  it('reclaims worktrees of disabled and orphaned watches on start', async () => {
    const service = seedWatch(setup({ pull: GREEN }))
    storage.autoFix.watches.create({
      watchId: 'off',
      repo: 'o/r',
      prNumber: 13,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.autoFix.watches.update('off', { enabled: false })
    mkdirSync(join(root, 'pr-w1'), { recursive: true })
    mkdirSync(join(root, 'pr-off'), { recursive: true })
    mkdirSync(join(root, 'pr-gone'), { recursive: true })

    service.start()
    await vi.waitFor(() => {
      expect(existsSync(join(root, 'pr-off'))).toBe(false)
      expect(existsSync(join(root, 'pr-gone'))).toBe(false)
    })
    expect(existsSync(join(root, 'pr-w1'))).toBe(true)
    expect(gitRun).toHaveBeenCalledWith(
      ['-C', projectPath, 'worktree', 'remove', '--force', join(root, 'pr-off')],
      { allowFail: true },
    )
    service.stop()
  })

  it('locates the project behind an orphan worktree before reclaiming it', async () => {
    const service = seedWatch(setup({ pull: GREEN }))
    const repo = join(root, 'repo')
    mkdirSync(join(root, 'pr-gone'), { recursive: true })
    mkdirSync(join(root, 'pr-weird'), { recursive: true })
    mkdirSync(join(root, 'pr-broken'), { recursive: true })
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse') && args.includes('--git-common-dir')) {
        if (args[1] === join(root, 'pr-gone')) {
          return { code: 0, stdout: Buffer.from(`${join(repo, '.git')}\n`), stderr: '' }
        }
        if (args[1] === join(root, 'pr-broken')) return gitResult(1)
        return { code: 0, stdout: Buffer.from('missing\n'), stderr: '' }
      }
      return gitResult()
    })

    service.start()
    await vi.waitFor(() => {
      for (const name of ['pr-gone', 'pr-weird', 'pr-broken']) {
        expect(existsSync(join(root, name))).toBe(false)
      }
    })
    expect(gitRun).toHaveBeenCalledWith(
      ['-C', repo, 'worktree', 'remove', '--force', join(root, 'pr-gone')],
      { allowFail: true },
    )
    expect(gitRun).toHaveBeenCalledWith(['-C', repo, 'worktree', 'prune'], { allowFail: true })
    service.stop()
  })

  it('starts when the worktrees directory is missing', () => {
    const service = seedWatch(setup({ pull: GREEN }))
    rmSync(root, { recursive: true, force: true })
    expect(() => service.start()).not.toThrow()
    service.stop()
  })

  it('skips disabled watches and stops evaluating mid-poll', async () => {
    const service = seedWatch(setup())
    storage.autoFix.watches.create({
      watchId: 'off',
      repo: 'o/r',
      prNumber: 1,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.autoFix.watches.update('off', { enabled: false })
    storage.autoFix.watches.create({
      watchId: 'w2',
      repo: 'o/r',
      prNumber: 2,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    pulls.mockImplementationOnce(async () => {
      service.stop()
      return {
        ...PULL,
        checks: [{ id: 9, name: 'ok', status: 'completed', conclusion: 'success' }],
      }
    })
    await service.poll()
    expect(pulls).toHaveBeenCalledTimes(1)
    expect(storage.autoFix.jobs.list()).toEqual([])
  })

  it('names a project after the repository when the path has no base name', async () => {
    const service = setup()
    storage.autoFix.watches.create({
      watchId: 'w1',
      repo: 'o/r',
      prNumber: 12,
      projectPath: '/',
      triggers: ['ci'],
      maxAttempts: 3,
    })
    await service.poll()
    expect(storage.projects.list().find((project) => project.path === '/')?.name).toBe('o/r')
  })

  it('keeps polling when no error reporter is configured', async () => {
    storage = createMemoryStorage()
    events = createSessionEventService({ storage })
    pulls = vi.fn(async () => {
      throw new RpcError('github.network')
    })
    const github = autoFixGithubStub({
      pullRequest: pulls,
      checkLog: vi.fn(),
      reviewComments: vi.fn(async () => []),
    })
    const sessions = { prompt: vi.fn(), abort: vi.fn() } as unknown as Pick<
      SessionManager,
      'prompt' | 'abort'
    >
    const git = { binary: 'git', run: vi.fn(async () => gitResult()) } as unknown as GitRunner
    const service = createAutoFixService({
      storage,
      events,
      github,
      sessions,
      git,
      worktreesRoot: root,
    })
    storage.autoFix.watches.create({
      watchId: 'w1',
      repo: 'o/r',
      prNumber: 12,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    await expect(service.poll()).resolves.toBeUndefined()
    expect(storage.autoFix.jobs.list()).toEqual([])
  })

  it('uses the default interval, clock and ids', async () => {
    vi.useFakeTimers()
    try {
      storage = createMemoryStorage()
      events = createSessionEventService({ storage })
      pulls = vi.fn(async () => PULL)
      logs = vi.fn(async () => ({ text: '', truncated: false }))
      prompt = vi.fn(() => ({ messageId: 'm1' }))
      const git = {
        binary: 'git',
        run: vi.fn(async () => gitResult()),
      } as unknown as GitRunner
      const github = autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: vi.fn(async () => []),
      })
      const sessions = { prompt, abort: vi.fn() } as unknown as Pick<
        SessionManager,
        'prompt' | 'abort'
      >
      const service = createAutoFixService({
        storage,
        events,
        github,
        sessions,
        git,
        worktreesRoot: root,
      })
      storage.autoFix.watches.create({
        watchId: 'w1',
        repo: 'o/r',
        prNumber: 12,
        projectPath,
        triggers: ['ci'],
        maxAttempts: 3,
      })
      service.start()
      service.start()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(storage.autoFix.jobs.list()).toHaveLength(1)
      expect(storage.autoFix.watches.get('w1')!.lastEvaluatedAt).toBeTypeOf('number')
      service.stop()
      service.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('auto-fix conflicts and review comments (M8-04)', () => {
  const dirty = { ...PULL, checks: [], mergeableState: 'dirty' }

  it('merges the base branch into the worktree and lists conflicts in the brief', async () => {
    const service = seedWatch(setup({ pull: dirty }))
    gitByStep({ merge: gitResult(1, 'CONFLICT (content)'), unmerged: ['src/a.ts', 'src/b.ts'] })

    await service.poll()

    expect(gitRun).toHaveBeenCalledWith(
      expect.arrayContaining(['merge', '--no-edit', 'origin/main']),
      { allowFail: true },
    )
    const job = storage.autoFix.jobs.list()[0]!
    expect(job).toMatchObject({ trigger: 'conflict', status: 'running' })
    const text = prompt.mock.calls[0]![0].content[0].text as string
    expect(text).toContain('- src/a.ts')
    expect(text).toContain('- src/b.ts')
    expect(text).toContain('不要 rebase')
  })

  it('continues without a file list when the merge left nothing unmerged', async () => {
    const service = seedWatch(setup({ pull: dirty }))
    gitByStep({ unmergedCode: 1 })

    await service.poll()

    expect(storage.autoFix.jobs.list()[0]).toMatchObject({
      trigger: 'conflict',
      status: 'running',
    })
    const text = prompt.mock.calls[0]![0].content[0].text as string
    expect(text).toContain('（没有未合并文件）')
  })

  it('fails the job when the base branch cannot be merged at all', async () => {
    const service = seedWatch(setup({ pull: dirty }))
    gitByStep({ merge: gitResult(1, 'not something we can merge') })

    await service.poll()

    const job = storage.autoFix.jobs.list()[0]!
    expect(job.status).toBe('failed')
    expect(job.detail).toContain('not something we can merge')
    expect(prompt).not.toHaveBeenCalled()
  })

  it('baselines existing comments without starting a repair', async () => {
    const service = seedWatch(
      setup({ comments: [{ id: 5, author: 'ann', body: 'old comment' }] }),
      { triggers: ['comment'] },
    )

    await service.poll()

    expect(comments).toHaveBeenCalledWith({ repo: 'o/r', number: 12 })
    expect(storage.autoFix.watches.get('w1')!.lastCommentId).toBe(5)
    expect(storage.autoFix.jobs.list()).toEqual([])
    expect(prompt).not.toHaveBeenCalled()
  })

  it('starts a repair for comments newer than the last handled id', async () => {
    const service = seedWatch(
      setup({
        comments: [
          { id: 6, author: 'ann', body: 'old comment' },
          { id: 8, author: 'bob', body: 'Please fix this', path: 'src/a.ts', line: 3 },
        ],
      }),
      { triggers: ['comment'] },
    )
    storage.autoFix.watches.update('w1', { lastCommentId: 6 })

    await service.poll()

    expect(storage.autoFix.jobs.list()[0]).toMatchObject({
      trigger: 'comment',
      status: 'running',
    })
    expect(storage.autoFix.watches.get('w1')!.lastCommentId).toBe(8)
    const text = prompt.mock.calls[0]![0].content[0].text as string
    expect(text).toContain('@bob（src/a.ts:3）：Please fix this')
    expect(text).not.toContain('old comment')
  })

  it('does not repair the same comments twice', async () => {
    const service = seedWatch(setup({ comments: [{ id: 9, author: 'ann', body: 'fix please' }] }), {
      triggers: ['comment'],
    })
    // 基线已经建立（0）：第一轮处理新意见，第二轮不再重复。
    storage.autoFix.watches.update('w1', { lastCommentId: 0 })

    await service.poll()
    await service.poll()

    expect(storage.autoFix.jobs.list()).toHaveLength(1)
    expect(prompt).toHaveBeenCalledTimes(1)
  })

  it('reports a comment read failure without treating it as no comments', async () => {
    const service = seedWatch(setup(), { triggers: ['comment'] })
    comments.mockRejectedValueOnce(new RpcError('github.network'))

    await service.poll()

    expect(errors).toHaveLength(1)
    expect(storage.autoFix.watches.get('w1')!.lastCommentId).toBeUndefined()
    expect(storage.autoFix.jobs.list()).toEqual([])
  })

  it('does not read comments unless the trigger is enabled', async () => {
    const service = seedWatch(setup())
    await service.poll()
    expect(comments).not.toHaveBeenCalled()
  })
})

describe('auto-fix git tools (M8-03)', () => {
  it('exposes the session context only for auto-fix sessions', () => {
    const service = setup()
    seedSession(service)
    expect(service.contextFor('s1')).toEqual({ repo: 'o/r', prNumber: 12 })
    expect(service.contextFor('missing')).toBeUndefined()
    storage.autoFix.watches.remove('w1')
    expect(service.contextFor('s1')).toBeUndefined()
  })

  it('commits in the watch worktree with the controlled identity', async () => {
    const service = setup()
    const directory = seedSession(service)
    gitByStep({ head: { code: 0, stdout: Buffer.from('abc1234\n'), stderr: '' } })

    await expect(service.commit('s1', { message: 'fix: test' })).resolves.toEqual({
      sha: 'abc1234',
    })
    expect(gitRun).toHaveBeenCalledWith(['-C', directory, 'add', '-A'], { allowFail: true })
    expect(gitRun).toHaveBeenCalledWith(
      [
        '-C',
        directory,
        '-c',
        'user.name=Cairn',
        '-c',
        'user.email=cairn@users.noreply.github.com',
        'commit',
        '--signoff',
        '-m',
        'fix: test',
      ],
      { allowFail: true },
    )
  })

  it('refuses to commit outside an auto-fix session or without a worktree', async () => {
    const service = setup()
    await expect(service.commit('s1', { message: 'x' })).rejects.toThrow(/autofix.not_auto_fix/)

    seedSession(service, { directory: false })
    await expect(service.commit('s1', { message: 'x' })).rejects.toThrow(/autofix.commit_failed/)
    expect(gitRun).not.toHaveBeenCalled()
  })

  it('reports add, commit and head-reading failures', async () => {
    const service = setup()
    seedSession(service)

    gitRun.mockResolvedValueOnce(gitResult(1, 'add failed'))
    await expect(service.commit('s1', { message: 'x' })).rejects.toMatchObject({
      code: 'autofix.commit_failed',
    })

    gitRun.mockResolvedValueOnce(gitResult())
    gitRun.mockResolvedValueOnce(gitResult(1, 'nothing to commit'))
    await expect(service.commit('s1', { message: 'x' })).rejects.toMatchObject({
      code: 'autofix.commit_failed',
    })

    gitRun.mockResolvedValueOnce(gitResult())
    gitRun.mockResolvedValueOnce(gitResult())
    gitRun.mockResolvedValueOnce({ code: 0, stdout: Buffer.from('  \n'), stderr: '' })
    await expect(service.commit('s1', { message: 'x' })).rejects.toMatchObject({
      code: 'autofix.commit_failed',
    })

    gitRun.mockResolvedValueOnce(gitResult())
    gitRun.mockResolvedValueOnce(gitResult())
    gitRun.mockResolvedValueOnce(gitResult(1, 'no head'))
    await expect(service.commit('s1', { message: 'x' })).rejects.toMatchObject({
      code: 'autofix.commit_failed',
    })
  })

  it('pushes only the PR head branch via origin first and falls back to token keeping secrets out of arguments', async () => {
    const service = setup({ token: 'secret-token' })
    const directory = seedSession(service)
    gitByStep()

    await expect(service.push('s1')).resolves.toEqual({ sha: 'local123', branch: 'fix' })
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('pushed')
    expect(gitRun).toHaveBeenCalledWith(['-C', directory, 'fetch', '--no-tags', 'origin'], {
      allowFail: true,
    })
    expect(gitRun).toHaveBeenCalledWith(
      ['-C', directory, 'merge-base', '--is-ancestor', PULL.headSha, 'HEAD'],
      { allowFail: true },
    )
    const originPush = gitRun.mock.calls.find(([args]) => (args as string[]).includes('push'))!
    expect(originPush[0]).toEqual([
      '-C',
      directory,
      'push',
      '--no-verify',
      'origin',
      'HEAD:refs/heads/fix',
    ])

    // When native origin push fails, falls back to https URL with token in env only
    gitRun.mockReset()
    let pushAttempts = 0
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('cat-file')) return gitResult()
      if (args.includes('merge-base')) return gitResult()
      if (args.includes('rev-parse'))
        return { code: 0, stdout: Buffer.from('local123\n'), stderr: '' }
      if (args.includes('push')) {
        pushAttempts += 1
        return pushAttempts === 1 ? gitResult(1, 'auth needed') : gitResult()
      }
      return gitResult()
    })
    await expect(service.push('s1')).resolves.toEqual({ sha: 'local123', branch: 'fix' })
    const fallbackPush = gitRun.mock.calls
      .filter(([args]) => (args as string[]).includes('push'))
      .at(-1)!
    const argv = fallbackPush[0] as string[]
    expect(argv).toEqual([
      '-C',
      directory,
      'push',
      '--no-verify',
      'https://github.com/o/r.git',
      'HEAD:refs/heads/fix',
    ])
    expect(argv.join(' ')).not.toContain('secret-token')
    const env = (fallbackPush[1] as { env: Record<string, string> }).env
    const basic = Buffer.from('x-access-token:secret-token').toString('base64')
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    })
  })

  it('denies a closed pull request, a missing head and rewritten history', async () => {
    const service = setup({ token: 'secret-token' })
    seedSession(service)

    pulls.mockResolvedValueOnce({ ...PULL, state: 'closed' })
    gitByStep()
    await expect(service.push('s1')).rejects.toThrow(/autofix.push_denied/)

    gitByStep({ catFile: gitResult(1) })
    await expect(service.push('s1')).rejects.toThrow(/autofix.push_denied/)

    gitByStep({ ancestor: gitResult(1) })
    await expect(service.push('s1')).rejects.toThrow(/autofix.push_denied/)
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('running')
  })

  it('refuses to push a pull request from a fork', async () => {
    const service = setup({ token: 'secret-token' })
    seedSession(service)
    gitByStep()
    const { headRepo: _headRepo, ...withoutHeadRepo } = PULL

    pulls.mockResolvedValueOnce({ ...PULL, headRepo: 'someone/o-r' })
    await expect(service.push('s1')).rejects.toThrow(/autofix.push_denied/)

    pulls.mockResolvedValueOnce(withoutHeadRepo)
    await expect(service.push('s1')).rejects.toThrow(/autofix.push_denied/)
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('running')
  })

  it('reports nothing to push and missing credentials', async () => {
    const withToken = setup({ token: 'secret-token' })
    seedSession(withToken)
    gitByStep({ head: { code: 0, stdout: Buffer.from(`${PULL.headSha}\n`), stderr: '' } })
    await expect(withToken.push('s1')).rejects.toThrow(/autofix.nothing_to_push/)
    expect(storage.autoFix.jobs.get('j1')).toMatchObject({
      status: 'pushed',
      detail: '远端已包含等价修复，无需推送',
    })

    const withoutToken = setup()
    seedSession(withoutToken)
    // Native git works without any GitHub token
    gitByStep()
    await expect(withoutToken.push('s1')).resolves.toEqual({ sha: 'local123', branch: 'fix' })

    // Both native push and missing token fail cleanly
    gitByStep({ push: gitResult(1, 'auth failed') })
    await expect(withoutToken.push('s1')).rejects.toMatchObject({
      code: 'autofix.push_failed',
      params: { reason: 'auth failed' },
    })

    const brokenToken = setup()
    seedSession(brokenToken)
    gitByStep({ push: gitResult(1, 'auth failed') })
    const failing = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: vi.fn(async () => []),
      }),
      sessions: { prompt, abort: vi.fn() } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      githubToken: async () => Promise.reject(new Error('cannot read the key')),
    })
    await expect(failing.push('s1')).rejects.toMatchObject({
      code: 'autofix.push_failed',
      params: { reason: 'cannot read the key' },
    })
  })

  it('reports fetch, GitHub, head-reading and push failures', async () => {
    const service = setup({ token: 'secret-token' })
    seedSession(service)

    gitByStep({ fetch: gitResult(1, 'offline') })
    await expect(service.push('s1')).rejects.toMatchObject({ code: 'autofix.push_failed' })

    gitByStep()
    pulls.mockRejectedValueOnce(new RpcError('github.network'))
    await expect(service.push('s1')).rejects.toMatchObject({ code: 'autofix.push_failed' })

    gitByStep({ head: { code: 0, stdout: Buffer.from('\n'), stderr: '' } })
    await expect(service.push('s1')).rejects.toMatchObject({ code: 'autofix.push_failed' })

    gitByStep({ push: gitResult(1, 'remote rejected') })
    await expect(service.push('s1')).rejects.toMatchObject({ code: 'autofix.push_failed' })
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('running')
  })

  it('refuses to push outside an auto-fix session or without a worktree', async () => {
    const service = setup({ token: 'secret-token' })
    await expect(service.push('s1')).rejects.toThrow(/autofix.not_auto_fix/)
    seedSession(service, { directory: false })
    await expect(service.push('s1')).rejects.toThrow(/autofix.push_failed/)
  })
})

describe('auto-fix recheck (M8-03)', () => {
  it('marks a pushed job passed and notifies when all checks are green', async () => {
    const onJobFinished = vi.fn()
    const autoFix = setup({ pull: GREEN, onJobFinished })
    seedSession(autoFix, { status: 'pushed' })

    await autoFix.poll()

    expect(storage.autoFix.jobs.get('j1')!.status).toBe('passed')
    expect(pulls).toHaveBeenCalledTimes(1)
    expect(onJobFinished).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'j1', status: 'passed' }),
      expect.objectContaining({ watchId: 'w1' }),
    )
    expect(prompt).not.toHaveBeenCalled()
  })

  it('closes out older pushed attempts when the checks pass', async () => {
    const onJobFinished = vi.fn()
    const service = setup({ pull: GREEN, onJobFinished })
    seedSession(service, { status: 'pushed' })
    storage.autoFix.jobs.create({
      jobId: 'j2',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'older',
      status: 'pushed',
      attempt: 2,
    })

    await service.poll()

    expect(storage.autoFix.jobs.get('j1')!.status).toBe('passed')
    expect(storage.autoFix.jobs.get('j2')!.status).toBe('passed')
    expect(onJobFinished).toHaveBeenCalledTimes(1)
  })

  it('keeps waiting while checks are still running or the branch conflicts', async () => {
    const stillRunning = setup({
      pull: { ...GREEN, checks: [{ id: 3, name: 'slow', status: 'running' }] },
    })
    seedSession(stillRunning, { status: 'pushed' })
    await stillRunning.poll()
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('pushed')

    const conflicting = setup({ pull: { ...GREEN, mergeableState: 'dirty' } })
    seedSession(conflicting, { status: 'pushed' })
    await conflicting.poll()
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('pushed')
  })

  it('starts another repair when the pushed commit still fails', async () => {
    const service = setup()
    seedSession(service, { status: 'pushed' })
    await service.poll()
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('pushed')
    expect(
      storage.autoFix.jobs
        .list()
        .map((job) => job.status)
        .sort(),
    ).toEqual(['pushed', 'running'])
  })

  it('does not mark anything passed without a pushed job', async () => {
    const service = setup({ pull: GREEN })
    seedSession(service, { status: 'failed' })
    await service.poll()
    expect(storage.autoFix.jobs.get('j1')!.status).toBe('failed')
    expect(storage.autoFix.jobs.list()).toHaveLength(1)
  })

  it('notifies when giving up and survives a failing notification', async () => {
    const onJobFinished = vi.fn(() => {
      throw new Error('notification failed')
    })
    const service = seedWatch(setup({ onJobFinished }), { attempts: 3, maxAttempts: 3 })
    await service.poll()

    const job = storage.autoFix.jobs.list()[0]!
    expect(job.status).toBe('gave_up')
    expect(onJobFinished).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: job.jobId, status: 'gave_up' }),
      expect.objectContaining({ watchId: 'w1' }),
    )
    expect(errors).toHaveLength(1)
  })
})

describe('auto-fix outstanding job settlement', () => {
  it('settles older pushed attempts when giving up and avoids a duplicate gave_up row', async () => {
    const onJobFinished = vi.fn()
    const service = seedWatch(setup({ onJobFinished }), { attempts: 3, maxAttempts: 3 })
    storage.autoFix.jobs.create({
      jobId: 'j-pushed-1',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'push-1',
      status: 'pushed',
      attempt: 1,
    })
    storage.autoFix.jobs.create({
      jobId: 'j-pushed-2',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'push-2',
      status: 'pushed',
      attempt: 2,
    })
    storage.autoFix.jobs.create({
      jobId: 'j-failed-3',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'fail-3',
      status: 'failed',
      attempt: 3,
    })
    storage.autoFix.jobs.update('j-failed-3', { detail: '修复完成但未推送提交' })

    await service.poll()

    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.jobs.get('j-pushed-1')!.status).toBe('gave_up')
    expect(storage.autoFix.jobs.get('j-pushed-2')!.status).toBe('gave_up')
    expect(storage.autoFix.jobs.get('j-failed-3')!.status).toBe('failed')
    expect(
      storage.autoFix.jobs.list({ watchId: 'w1' }).filter((j) => j.status === 'gave_up'),
    ).toHaveLength(2)
    expect(onJobFinished).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'j-pushed-2', status: 'gave_up' }),
      expect.objectContaining({ watchId: 'w1' }),
    )
  })

  it('keeps watching after merge when main CI on the merge commit fails', async () => {
    const mergeSha = 'cccccccccccccccccccccccccccccccccccccccc'
    const service = setup({
      pull: {
        ...GREEN,
        state: 'closed',
        merged: true,
        mergeCommitSha: mergeSha,
      },
    })
    seedWatch(service)
    commitChecks.mockResolvedValueOnce([
      { id: 9, name: 'linux', status: 'completed', conclusion: 'failure' },
    ])
    await service.poll()
    const watch = storage.autoFix.watches.get('w1')!
    expect(watch.enabled).toBe(true)
    expect(watch.postMergeSha).toBe(mergeSha)
    expect(prompt).toHaveBeenCalled()
  })

  it('rejects merge when the watch id is unknown', async () => {
    const service = setup()
    await expect(service.mergePullRequest({ watchId: 'missing' })).rejects.toMatchObject({
      code: 'autofix.merge_not_eligible',
    })
    await expect(service.enableAutoMerge({ watchId: 'missing' })).rejects.toMatchObject({
      code: 'autofix.merge_not_eligible',
    })
  })

  it('resumes post-merge monitoring after a service restart', async () => {
    const mergeSha = '1212121212121212121212121212121212121212'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'ci', status: 'completed', conclusion: 'failure' },
    ])
    const restarted = restartService()
    await restarted.poll()
    expect(commitChecks).toHaveBeenCalledWith(
      expect.objectContaining({ sha: mergeSha, repo: 'o/r' }),
    )
  })

  it('does not start post-merge repair after the poller stops', async () => {
    const mergeSha = 'bcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbc'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'cov', status: 'completed', conclusion: 'failure' },
    ])
    service.start()
    service.stop()
    await service.poll()
    expect(prompt).not.toHaveBeenCalled()
  })

  it('defers post-merge repair until a concurrent slot is free', async () => {
    const mergeSha = 'abababababababababababababababababababab'
    setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    const service = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: comments,
        commitCheckRuns: commitChecks,
      }),
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      maxConcurrent: 1,
      now: () => clock,
      onError: (error) => errors.push(error),
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    storage.autoFix.watches.create({
      watchId: 'w2',
      repo: 'o/r2',
      prNumber: 99,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.autoFix.jobs.create({
      jobId: 'j-block',
      watchId: 'w2',
      trigger: 'ci',
      signature: 'block',
      status: 'running',
      attempt: 1,
    })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'cov', status: 'completed', conclusion: 'failure' },
    ])
    await service.poll()
    expect(storage.autoFix.jobs.list({ watchId: 'w1' })).toHaveLength(0)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('updates lastEvaluatedAt when the merge commit has no check runs yet', async () => {
    const mergeSha = '3333333333333333333333333333333333333333'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    commitChecks.mockResolvedValue([])
    clock = 9_000
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.lastEvaluatedAt).toBe(9_000)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('records lastEvaluatedAt while post-merge checks stay green with no open repair', async () => {
    const mergeSha = '8888888888888888888888888888888888888888'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha, enabled: true })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'ci', status: 'completed', conclusion: 'success' },
    ])
    clock = 5_000
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.lastEvaluatedAt).toBe(5_000)
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(true)
  })

  it('does not start post-merge repair while auto-fix is paused', async () => {
    const mergeSha = '7777777777777777777777777777777777777777'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'ci', status: 'completed', conclusion: 'failure' },
    ])
    service.setPaused({ paused: true })
    await service.poll()
    expect(storage.autoFix.jobs.list({ watchId: 'w1' })).toEqual([])
    expect(prompt).not.toHaveBeenCalled()
  })

  it('rejects merge and auto-merge for draft pull requests', async () => {
    const service = seedWatch(setup({ pull: { ...GREEN, draft: true } }))
    await expect(service.mergePullRequest({ watchId: 'w1' })).rejects.toMatchObject({
      code: 'autofix.merge_not_eligible',
    })
    await expect(service.enableAutoMerge({ watchId: 'w1' })).rejects.toMatchObject({
      code: 'autofix.merge_not_eligible',
    })
  })

  it('rejects merge for watches that are not tied to a pull request', async () => {
    const service = setup()
    service.addWatch({ repo: 'local/r', branch: 'feat/x', projectPath, triggers: ['ci'] })
    const watchId = storage.autoFix.watches.list().find((w) => w.branch === 'feat/x')!.watchId
    await expect(service.mergePullRequest({ watchId })).rejects.toMatchObject({
      code: 'autofix.merge_not_eligible',
    })
  })

  it('rejects merge when checks on the head are stale or empty', async () => {
    const service = seedWatch(
      setup({
        pull: { ...GREEN, baseSha: undefined, checks: [], mergeableState: 'clean' },
      }),
    )
    await expect(service.mergePullRequest({ watchId: 'w1' })).rejects.toMatchObject({
      code: 'autofix.merge_not_eligible',
    })
    expect(mergePr).not.toHaveBeenCalled()
  })

  it('merges only when head is up to date and checks on the head are green', async () => {
    const service = seedWatch(setup({ pull: GREEN }))
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('merge-base') && args.includes('--is-ancestor')) return gitResult()
      return gitResult()
    })
    await service.mergePullRequest({ watchId: 'w1' })
    expect(mergePr).toHaveBeenCalledWith(expect.objectContaining({ repo: 'o/r', number: 12 }))
  })

  it('rejects merge when the local repo does not contain the base commit on the head', async () => {
    const service = seedWatch(setup({ pull: GREEN }))
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('merge-base') && args.includes('--is-ancestor'))
        return gitResult(1, 'stale')
      return gitResult()
    })
    await expect(service.mergePullRequest({ watchId: 'w1' })).rejects.toMatchObject({
      code: 'autofix.merge_not_eligible',
    })
    expect(mergePr).not.toHaveBeenCalled()
  })

  it('enables auto-merge when the merge gate passes', async () => {
    const service = seedWatch(setup({ pull: GREEN }))
    storage.autoFix.watches.update('w1', { remoteHost: 'github.enterprise.com' })
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('merge-base') && args.includes('--is-ancestor')) return gitResult()
      return gitResult()
    })
    await service.enableAutoMerge({ watchId: 'w1' })
    expect(enableAuto).toHaveBeenCalledWith(
      expect.objectContaining({ repo: 'o/r', number: 12, host: 'github.enterprise.com' }),
    )
    await service.mergePullRequest({ watchId: 'w1' })
    expect(mergePr).toHaveBeenCalledWith(expect.objectContaining({ host: 'github.enterprise.com' }))
  })

  it('maps auto-merge API failures to autofix.auto_merge_failed', async () => {
    const service = seedWatch(setup({ pull: GREEN }))
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('merge-base') && args.includes('--is-ancestor')) return gitResult()
      return gitResult()
    })
    enableAuto.mockRejectedValueOnce(new Error('policy blocked'))
    await expect(service.enableAutoMerge({ watchId: 'w1' })).rejects.toMatchObject({
      code: 'autofix.auto_merge_failed',
    })
  })

  it('maps merge API failures to autofix.merge_failed', async () => {
    const service = seedWatch(setup({ pull: GREEN }))
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('merge-base') && args.includes('--is-ancestor')) return gitResult()
      return gitResult()
    })
    mergePr.mockRejectedValueOnce(new Error('merge blocked'))
    await expect(service.mergePullRequest({ watchId: 'w1' })).rejects.toMatchObject({
      code: 'autofix.merge_failed',
    })
  })

  it('fails pushed jobs when a pull request closes without merging', async () => {
    const onJobFinished = vi.fn()
    const service = setup({
      pull: { ...PULL, state: 'closed', merged: false, checks: [], baseSha: undefined },
      onJobFinished,
    })
    seedWatch(service)
    storage.autoFix.jobs.create({
      jobId: 'j-pushed',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'sig',
      status: 'pushed',
      attempt: 1,
    })
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.jobs.get('j-pushed')!.status).toBe('failed')
  })

  it('disables a merged pull request watch when CI is not being tracked', async () => {
    const service = setup({
      pull: {
        ...GREEN,
        state: 'closed',
        merged: true,
        mergeCommitSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
    })
    seedWatch(service, { triggers: ['comment'] })
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.watches.get('w1')!.postMergeSha).toBeUndefined()
  })

  it('reports errors when post-merge evaluation cannot load the pull request', async () => {
    const mergeSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    pulls.mockRejectedValueOnce(new RpcError(GithubErrorCode.Network))
    await service.poll()
    expect(errors.length).toBeGreaterThan(0)
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(true)
  })

  it('stops post-merge monitoring when the same failure signature was already handled', async () => {
    const mergeSha = '6666666666666666666666666666666666666666'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    const failureSig = `${mergeSha}:linux`.slice(0, 900)
    storage.autoFix.watches.update('w1', {
      postMergeSha: mergeSha,
      lastSignature: failureSig,
    })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'linux', status: 'completed', conclusion: 'failure' },
    ])
    await service.poll()
    expect(prompt).not.toHaveBeenCalled()
    expect(storage.autoFix.watches.get('w1')!.lastEvaluatedAt).toBeDefined()
  })

  it('gives up post-merge repair when attempts are exhausted', async () => {
    const mergeSha = '9999999999999999999999999999999999999999'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service, { attempts: 3, maxAttempts: 3 })
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'linux', status: 'completed', conclusion: 'failure' },
    ])
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
  })

  it('skips post-merge evaluation while a repair job is still running', async () => {
    const mergeSha = 'ffffffffffffffffffffffffffffffffffffffff'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    storage.autoFix.jobs.create({
      jobId: 'j-running',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'sig',
      status: 'running',
      attempt: 1,
    })
    await service.poll()
    expect(commitChecks).not.toHaveBeenCalled()
  })

  it('backs off post-merge checks when the forge is rate limited', async () => {
    const mergeSha = '5555555555555555555555555555555555555555'
    const service = setup({
      pull: { ...GREEN, state: 'closed', merged: true, mergeCommitSha: mergeSha },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    commitChecks.mockRejectedValueOnce(
      new RpcError(GithubErrorCode.RateLimited, { resetAt: clock + 120_000 }),
    )
    const callsBefore = commitChecks.mock.calls.length
    await service.poll()
    await service.poll()
    expect(commitChecks.mock.calls.length).toBe(callsBefore + 1)
  })

  it('does not pass pushed jobs when the pull request head is behind its base', async () => {
    const service = setup({ pull: { ...GREEN, mergeableState: 'behind' } })
    seedWatch(service)
    storage.autoFix.jobs.create({
      jobId: 'j-pushed',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'sig',
      status: 'pushed',
      attempt: 1,
    })
    await service.poll()
    expect(storage.autoFix.jobs.get('j-pushed')!.status).toBe('pushed')
    expect(pulls).toHaveBeenCalled()
  })

  it('keeps post-merge watch when merge-commit checks cannot be loaded', async () => {
    const mergeSha = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
    const service = setup({
      pull: {
        ...GREEN,
        state: 'closed',
        merged: true,
        mergeCommitSha: mergeSha,
      },
    })
    seedWatch(service)
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha })
    commitChecks.mockRejectedValueOnce(new RpcError(GithubErrorCode.Network))
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(true)
    expect(errors.length).toBeGreaterThan(0)
  })

  it('finishes post-merge monitoring when checks on the merge commit pass', async () => {
    const mergeSha = 'dddddddddddddddddddddddddddddddddddddddd'
    const service = setup({
      pull: {
        ...GREEN,
        state: 'closed',
        merged: true,
        mergeCommitSha: mergeSha,
      },
    })
    seedWatch(service)
    storage.autoFix.jobs.create({
      jobId: 'j-pushed',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'sig',
      status: 'pushed',
      attempt: 1,
    })
    storage.autoFix.watches.update('w1', { postMergeSha: mergeSha, enabled: true })
    commitChecks.mockResolvedValue([
      { id: 1, name: 'coverage', status: 'completed', conclusion: 'success' },
    ])
    await service.poll()
    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.watches.get('w1')!.postMergeSha).toBeUndefined()
    expect(storage.autoFix.jobs.get('j-pushed')!.status).toBe('passed')
  })

  it('marks pushed jobs passed when the pull request was closed with green checks', async () => {
    const onJobFinished = vi.fn()
    const service = setup({ pull: { ...GREEN, state: 'closed' }, onJobFinished })
    seedWatch(service)
    storage.autoFix.jobs.create({
      jobId: 'j-pushed',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'sig',
      status: 'pushed',
      attempt: 1,
    })

    await service.poll()

    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.jobs.get('j-pushed')!.status).toBe('passed')
    expect(onJobFinished).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'j-pushed', status: 'passed' }),
      expect.objectContaining({ watchId: 'w1' }),
    )
  })

  it('marks pushed jobs failed when the pull request was closed without green checks', async () => {
    const service = setup({ pull: { ...PULL, state: 'closed' } })
    seedWatch(service)
    storage.autoFix.jobs.create({
      jobId: 'j-pushed',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'sig',
      status: 'pushed',
      attempt: 1,
    })

    await service.poll()

    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.jobs.get('j-pushed')!.status).toBe('failed')
    expect(storage.autoFix.jobs.get('j-pushed')!.detail).toMatch(/closed/i)
  })

  it('settles outstanding jobs when the watch is disabled manually', () => {
    const service = seedWatch(setup())
    storage.autoFix.jobs.create({
      jobId: 'j-pushed',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'sig',
      status: 'pushed',
      attempt: 1,
    })
    storage.autoFix.jobs.create({
      jobId: 'j-running',
      watchId: 'w1',
      trigger: 'ci',
      signature: 'run',
      status: 'running',
      attempt: 2,
      sessionId: 's-run',
    })

    service.updateWatch({ watchId: 'w1', enabled: false })

    expect(storage.autoFix.watches.get('w1')!.enabled).toBe(false)
    expect(storage.autoFix.jobs.get('j-pushed')!.status).toBe('failed')
    expect(storage.autoFix.jobs.get('j-running')!.status).toBe('failed')
  })

  it('reconciles stuck pushed jobs on disabled watches when the service starts', () => {
    const service = setup()
    storage.autoFix.watches.create({
      watchId: 'w-stale',
      repo: 'o/r',
      prNumber: 99,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.autoFix.watches.update('w-stale', { enabled: false })
    storage.autoFix.jobs.create({
      jobId: 'j-stale',
      watchId: 'w-stale',
      trigger: 'ci',
      signature: 'old',
      status: 'pushed',
      attempt: 1,
    })

    service.start()

    expect(storage.autoFix.jobs.get('j-stale')!.status).toBe('failed')
    service.stop()
  })

  it('reconciles stuck jobs on disabled watches during poll even when evaluation is skipped', async () => {
    const service = setup()
    storage.autoFix.watches.create({
      watchId: 'w-off',
      repo: 'o/r',
      prNumber: 88,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.autoFix.watches.update('w-off', { enabled: false })
    storage.autoFix.jobs.create({
      jobId: 'j-queued',
      watchId: 'w-off',
      trigger: 'ci',
      signature: 'q',
      status: 'queued',
      attempt: 1,
    })
    await service.poll()
    expect(storage.autoFix.jobs.get('j-queued')!.status).toBe('failed')
    expect(pulls).not.toHaveBeenCalled()
  })
})

describe('background auto-fix enhancements', () => {
  it('parses owner/repo from GitHub HTTPS and SSH remotes', () => {
    expect(parseGithubRepoFromRemote('https://github.com/acme/app.git')).toBe('acme/app')
    expect(parseGithubRepoFromRemote('https://github.com/acme/app/')).toBe('acme/app')
    expect(parseGithubRepoFromRemote('git@github.com:acme/app.git')).toBe('acme/app')
    expect(parseGithubRepoFromRemote('ssh://git@github.com/acme/app.git')).toBe('acme/app')
    expect(parseGithubRepoFromRemote('https://gitlab.com/acme/app.git')).toBeUndefined()
    expect(parseGithubRepoFromRemote('')).toBeUndefined()
  })

  it('links ignored project dependencies into the worktree', async () => {
    const localProject = mkdtempSync(join(tmpdir(), 'cairn-autofix-proj-'))
    try {
      mkdirSync(join(localProject, 'node_modules'))
      mkdirSync(join(localProject, '.venv'))
      const service = setup()
      const status = addWatch(service, { projectPath: localProject })
      const worktreeDir = join(root, `pr-${status.watches[0]!.watchId}`)
      gitRun.mockImplementation(async (args: string[]) => {
        if (args.includes('worktree') && args.includes('add')) {
          mkdirSync(worktreeDir, { recursive: true })
        }
        if (args.includes('check-ignore')) {
          // 模拟 node_modules 被 gitignore 忽略，.venv 未忽略
          return gitResult(args.includes('node_modules') ? 0 : 1)
        }
        return gitResult()
      })

      await service.poll()

      expect(lstatSync(join(worktreeDir, 'node_modules')).isSymbolicLink()).toBe(true)
      expect(readlinkSync(join(worktreeDir, 'node_modules'))).toBe(
        join(localProject, 'node_modules'),
      )
      expect(existsSync(join(worktreeDir, '.venv'))).toBe(false)
    } finally {
      rmSync(localProject, { recursive: true, force: true })
    }
  })

  it('includes previous attempt summaries in repairBrief on retries', async () => {
    const service = setup()
    const watch = storage.autoFix.watches.create({
      watchId: 'w1',
      repo: 'o/r',
      prNumber: 12,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.projects.create({ projectId: 'p1', name: 'demo', path: projectPath })
    storage.sessions.create({
      sessionId: 's-prev',
      projectId: 'p1',
      workspacePath: join(root, 'pr-w1'),
      title: '自动修复 o/r#12',
      kind: 'auto-fix',
    })
    events.publish([
      {
        v: 1,
        sessionId: 's-prev',
        runId: 'r1',
        ts: 100,
        type: 'message.assistant.completed',
        payload: {
          messageId: 'a1',
          content: [{ type: 'text', text: 'Tried fixing import path in login.ts' }],
          model: { providerId: 'p', modelId: 'm' },
        },
      },
    ])
    storage.autoFix.jobs.create({
      jobId: 'j-prev',
      watchId: watch.watchId,
      sessionId: 's-prev',
      trigger: 'ci',
      signature: 'old:test',
      status: 'pushed',
      attempt: 1,
    })
    storage.autoFix.watches.update(watch.watchId, { attempts: 1, lastSignature: 'old:test' })

    await service.poll()

    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        content: [
          expect.objectContaining({
            text: expect.stringContaining('Tried fixing import path in login.ts'),
          }),
        ],
      }),
    )
  })

  it('caps concurrent repairs and backs off on rate limits', async () => {
    setup()
    const github = autoFixGithubStub({
      pullRequest: pulls,
      checkLog: logs,
      reviewComments: comments,
    })
    const service = createAutoFixService({
      storage,
      events,
      github,
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      maxConcurrent: 1,
      now: () => clock,
      createId: (() => {
        let seq = 0
        return () => `id-${++seq}`
      })(),
      onError: (error) => errors.push(error),
    })
    service.addWatch({ repo: 'o/r1', prNumber: 1, projectPath })
    service.addWatch({ repo: 'o/r2', prNumber: 2, projectPath })
    await service.poll()
    expect(storage.autoFix.jobs.list().filter((j) => j.status === 'running')).toHaveLength(1)

    pulls.mockRejectedValueOnce(
      new RpcError(GithubErrorCode.RateLimited, { resetAt: clock + 120_000 }),
    )
    await service.poll()
    const callsAfterLimit = pulls.mock.calls.length
    await service.poll()
    expect(pulls.mock.calls.length).toBe(callsAfterLimit)
  })

  it('auto-discovers open PRs on active project branches and respects user removal', async () => {
    setup()
    storage.projects.create({ projectId: 'p1', name: 'demo', path: projectPath })
    const openPullRequestByBranch = vi.fn(async () => ({
      number: 77,
      title: 'Fix login',
      draft: false,
      headRef: 'feat/login',
    }))
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse'))
        return { code: 0, stdout: Buffer.from('feat/login\n'), stderr: '' }
      if (args.includes('remote')) {
        return { code: 0, stdout: Buffer.from('git@github.com:o/r.git\n'), stderr: '' }
      }
      return gitResult()
    })
    const service = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: comments,
        openPullRequestByBranch,
      }),
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      now: () => clock,
      createId: () => 'w-auto',
      onError: (error) => errors.push(error),
    })

    await service.poll()
    expect(storage.autoFix.watches.findByPullRequest('o/r', 77)).toBeDefined()

    await service.removeWatch({ watchId: 'w-auto' })
    clock += 10 * 60_000
    await service.poll()
    expect(storage.autoFix.watches.findByPullRequest('o/r', 77)).toBeUndefined()
  })

  it('serves checkLog and allComments for an active auto-fix session and resets attempts on retry', async () => {
    const allComments = vi.fn(async () => [
      { id: 5, author: 'bot', body: 'check style', source: 'issue' as const },
    ])
    setup()
    logs.mockResolvedValue({ text: '0123456789abcdef', truncated: false })
    const service = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: comments,
        allComments,
      }),
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      now: () => clock,
      createId: () => 'id-1',
      onError: (error) => errors.push(error),
    })
    const watch = storage.autoFix.watches.create({
      watchId: 'w1',
      repo: 'o/r',
      prNumber: 12,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.autoFix.watches.update(watch.watchId, { enabled: false, attempts: 3 })
    storage.projects.create({ projectId: 'p1', name: 'demo', path: projectPath })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: join(root, 'pr-w1'),
      title: '自动修复 o/r#12',
      kind: 'auto-fix',
    })
    storage.autoFix.jobs.create({
      jobId: 'j1',
      watchId: 'w1',
      sessionId: 's1',
      trigger: 'ci',
      signature: 'sig',
      status: 'running',
      attempt: 1,
    })

    await expect(service.checkLog('s1', { offsetChars: 2, maxChars: 4 })).resolves.toEqual({
      checkRunId: 1,
      checkName: 'test',
      totalChars: 16,
      offsetChars: 2,
      text: '2345',
      truncated: true,
    })
    await expect(service.checkLog('s1', { checkName: 'test', maxChars: 6 })).resolves.toEqual({
      checkRunId: 1,
      checkName: 'test',
      totalChars: 16,
      offsetChars: 10,
      text: 'abcdef',
      truncated: true,
    })
    await expect(service.checkLog('s1', { checkRunId: 1 })).resolves.toMatchObject({
      checkRunId: 1,
      text: '0123456789abcdef',
    })
    pulls.mockResolvedValueOnce(GREEN)
    await expect(service.checkLog('s1', {})).rejects.toMatchObject({
      code: 'github.log_unavailable',
    })
    await expect(service.comments('s1')).resolves.toEqual({
      comments: [{ id: 5, author: 'bot', body: 'check style', source: 'issue' }],
    })

    const updated = service.updateWatch({ watchId: 'w1', enabled: true })
    expect(updated.watches[0]).toMatchObject({ enabled: true, attempts: 0 })
  })

  it('falls back to githubToken for git fetch and discovers PRs after normal turns', async () => {
    setup({ token: 'gh-pat' })
    storage.projects.create({ projectId: 'p1', name: 'demo', path: projectPath })
    storage.sessions.create({
      sessionId: 'normal-s1',
      projectId: 'p1',
      workspacePath: projectPath,
      title: 'normal',
      kind: 'normal',
    })
    const openPullRequestByBranch = vi.fn(async () => ({
      number: 88,
      title: 'Auto PR',
      draft: false,
      headRef: 'feat/auto',
    }))
    let fetchAttempt = 0
    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('fetch')) {
        fetchAttempt += 1
        return fetchAttempt === 1 ? gitResult(1, 'auth failed') : gitResult(0)
      }
      if (args.includes('rev-parse') && args.includes('--abbrev-ref')) {
        return { code: 0, stdout: Buffer.from('feat/auto\n'), stderr: '' }
      }
      if (args.includes('remote')) {
        return { code: 0, stdout: Buffer.from('https://github.com/o/r.git\n'), stderr: '' }
      }
      return gitResult()
    })

    const service = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: comments,
        openPullRequestByBranch,
      }),
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      githubToken: async () => 'gh-pat',
      now: () => clock,
      createId: (() => {
        let i = 0
        return () => `id-${++i}`
      })(),
      onError: (error) => errors.push(error),
    })

    events.publish([
      {
        v: 1,
        sessionId: 'normal-s1',
        runId: 'r1',
        ts: clock,
        type: 'turn.completed',
        payload: { durationMs: 5 },
      },
    ])
    await vi.waitFor(() =>
      expect(storage.autoFix.watches.findByPullRequest('o/r', 88)).toBeDefined(),
    )
    await vi.waitFor(() => expect(prompt).toHaveBeenCalled())
    expect(gitRun).toHaveBeenCalledWith(
      ['-C', projectPath, 'fetch', '--no-tags', 'origin'],
      expect.objectContaining({ env: expect.objectContaining({ GIT_CONFIG_COUNT: '1' }) }),
    )
    service.stop()
  })

  it('parses GitHub remote URLs and handles discovery edge cases, watch validation, and log offsets', async () => {
    expect(parseGithubRepoFromRemote('')).toBeUndefined()
    expect(parseGithubRepoFromRemote('https://gitlab.com/o/r.git')).toBeUndefined()
    expect(parseGithubRepoFromRemote('git@github.com:o/r.git')).toBe('o/r')
    expect(parseGithubRepoFromRemote('git@gitlab.com:o/r.git')).toBeUndefined()
    expect(parseGithubRepoFromRemote('git@github.com:invalid')).toBeUndefined()

    const service = setup()
    // Active / archived / removed projects
    storage.projects.create({ projectId: 'p-arch', name: 'arch', path: join(root, 'arch') })
    storage.projects.update('p-arch', { archived: true })
    storage.projects.create({ projectId: 'p-main', name: 'main', path: join(root, 'main-proj') })
    storage.projects.create({ projectId: 'p-bad', name: 'bad', path: join(root, 'bad-proj') })
    storage.projects.create({ projectId: 'p-ok', name: 'ok', path: projectPath })

    const openPullRequestByBranch = vi.fn(
      async () =>
        undefined as
          | {
              number: number
              title: string
              draft: boolean
              headRef: string
            }
          | undefined,
    )

    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes(join(root, 'main-proj')) && args.includes('rev-parse')) {
        return { code: 0, stdout: Buffer.from('main\n'), stderr: '' }
      }
      if (args.includes(join(root, 'bad-proj')) && args.includes('rev-parse')) {
        return gitResult(1, 'not a git repo')
      }
      if (args.includes('rev-parse')) {
        return { code: 0, stdout: Buffer.from('feat/x\n'), stderr: '' }
      }
      if (args.includes('remote')) {
        return { code: 0, stdout: Buffer.from('git@github.com:o/r.git\n'), stderr: '' }
      }
      return gitResult()
    })

    const svc = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: comments,
        openPullRequestByBranch,
      }),
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      now: () => clock,
      createId: (() => {
        let i = 0
        return () => `id-${++i}`
      })(),
      onError: (error) => errors.push(error),
    })

    // First poll: draft PR ignored; NotConnected error ignored quietly; generic error reported
    openPullRequestByBranch.mockResolvedValueOnce({
      number: 50,
      title: 'Draft',
      draft: true,
      headRef: 'feat/x',
    })
    await svc.poll()
    expect(storage.autoFix.watches.findByPullRequest('o/r', 50)).toBeUndefined()

    // Within discoveryIntervalMs, poll should throttle without calling openPullRequestByBranch again
    await svc.poll()
    expect(openPullRequestByBranch).toHaveBeenCalledTimes(1)

    // Advance past discoveryIntervalMs and test NotConnected vs unexpected error + dismissedPrs
    clock += 300_001
    openPullRequestByBranch.mockRejectedValueOnce(new RpcError(GithubErrorCode.NotConnected))
    await svc.poll()
    expect(errors).toHaveLength(0)

    clock += 300_001
    openPullRequestByBranch.mockRejectedValueOnce(new Error('network boom'))
    await svc.poll()
    expect(errors).toHaveLength(1)

    // Add watch via normal session & verify non-normal / missing session validation
    storage.sessions.create({
      sessionId: 'norm',
      projectId: 'p-ok',
      workspacePath: projectPath,
      title: 'norm',
      kind: 'normal',
    })
    storage.sessions.create({
      sessionId: 'af',
      projectId: 'p-ok',
      workspacePath: projectPath,
      title: 'af',
      kind: 'auto-fix',
    })
    await expect(
      svc.watchFromSession('missing', { repo: 'o/r', prNumber: 77 }),
    ).rejects.toMatchObject({ code: 'storage.not_found' })
    await expect(svc.watchFromSession('af', { repo: 'o/r', prNumber: 77 })).rejects.toBeInstanceOf(
      RpcError,
    )
    const created = await svc.watchFromSession('norm', {
      repo: 'o/r',
      prNumber: 77,
      triggers: ['ci'],
    })
    expect(created.triggers).toEqual(['ci'])

    // Removing the watch dismisses it from auto-discovery
    svc.removeWatch({ watchId: created.watchId })
    clock += 300_001
    openPullRequestByBranch.mockResolvedValueOnce({
      number: 77,
      title: 'Dismissed',
      draft: false,
      headRef: 'feat/x',
    })
    await svc.poll()
    expect(storage.autoFix.watches.findByPullRequest('o/r', 77)).toBeUndefined()

    // Test checkLog offset + reviewComments fallback on svc (where allComments is undefined)
    storage.autoFix.watches.create({
      watchId: 'w-log',
      repo: 'o/r',
      prNumber: 12,
      projectPath,
      triggers: ['ci'],
      maxAttempts: 3,
    })
    storage.autoFix.jobs.create({
      jobId: 'j-log',
      watchId: 'w-log',
      sessionId: 's-log',
      trigger: 'ci',
      signature: 'sig',
      attempt: 1,
      status: 'running',
    })
    await expect(svc.checkLog('s-log', { checkName: 'missing-name' })).rejects.toMatchObject({
      code: 'github.log_unavailable',
    })
    logs.mockResolvedValueOnce({ text: '0123456789', truncated: false })
    const slice = await svc.checkLog('s-log', {
      checkRunId: 99,
      offsetChars: 2,
      maxChars: 4,
    })
    expect(slice).toEqual({
      checkRunId: 99,
      checkName: '#99',
      totalChars: 10,
      offsetChars: 2,
      text: '2345',
      truncated: true,
    })
    await expect(svc.comments('s-log')).resolves.toEqual({ comments: [] })

    svc.stop()
    service.stop()
  })

  it('handles rate limit backoff without resetAt, multi-check logs, prior job context, and remote fallbacks', async () => {
    const onJobFinished = vi.fn(() => {
      throw new Error('notify boom')
    })
    const service = setup({
      onJobFinished,
      pull: {
        ...PULL,
        headSha: 'multi-sha',
        checks: [
          { id: 101, name: 'lint', status: 'completed', conclusion: 'failure' },
          { id: 102, name: 'unit', status: 'completed', conclusion: 'timed_out' },
        ],
      },
    })
    const openPullRequestByBranch = vi.fn(async () => ({
      number: 12,
      title: 'Already watched',
      draft: false,
      headRef: 'feat/multi',
    }))
    storage.projects.create({ projectId: 'p-rem-fail', name: 'rf', path: join(root, 'rf') })
    storage.projects.create({ projectId: 'p-rem-bad', name: 'rb', path: join(root, 'rb') })
    storage.projects.create({ projectId: 'p-watched', name: 'pw', path: projectPath })

    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes(join(root, 'rf')) && args.includes('remote'))
        return gitResult(1, 'no origin')
      if (args.includes(join(root, 'rb')) && args.includes('remote')) {
        return { code: 0, stdout: Buffer.from('https://gitlab.com/o/r.git\n'), stderr: '' }
      }
      if (args.includes('rev-parse')) {
        return { code: 0, stdout: Buffer.from('feat/multi\n'), stderr: '' }
      }
      if (args.includes('remote')) {
        return { code: 0, stdout: Buffer.from('https://github.com/o/r.git\n'), stderr: '' }
      }
      return gitResult()
    })

    const svc = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: comments,
        openPullRequestByBranch,
      }),
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      now: () => clock,
      createId: (() => {
        let i = 0
        return () => `id-${++i}`
      })(),
      onError: (error) => errors.push(error),
      onJobFinished,
    })

    // Add watch #12 with prior finished jobs (one with assistant image+text message, one without detail)
    const watchId = svc.addWatch({ repo: 'o/r', prNumber: 12, projectPath }).watches[0]!.watchId
    storage.sessions.create({
      sessionId: 'prior-s',
      projectId: 'p-watched',
      workspacePath: projectPath,
      title: 'prior',
      kind: 'auto-fix',
    })
    events.publish([
      {
        v: 1,
        sessionId: 'prior-s',
        runId: 'r-p',
        ts: clock,
        type: 'message.assistant.completed',
        payload: {
          messageId: 'm-p',
          model: { providerId: 'p', modelId: 'm' },
          content: [
            { type: 'image', blobRef: 'b1', mimeType: 'image/png' },
            { type: 'text', text: '   checked lint error   ' },
          ],
        },
      },
    ])
    storage.autoFix.jobs.create({
      jobId: 'j-prior-1',
      watchId,
      sessionId: 'prior-s',
      trigger: 'ci',
      signature: 'old-sig',
      status: 'failed',
      attempt: 1,
    })

    // First poll: already watched -> skipped in discoverProject; multi-check logs where 1st throws & 2nd returns text
    logs
      .mockRejectedValueOnce(new Error('log fetch failed'))
      .mockResolvedValueOnce({ text: 'timed out in suite', truncated: false })
    await svc.poll()
    expect(prompt).toHaveBeenCalledTimes(1)
    const firstBrief = (prompt.mock.calls[0]![0] as { content: { text: string }[] }).content[0]!
      .text
    expect(firstBrief).toContain('checked lint error')
    expect(firstBrief).toContain('[check: unit (id=102)]')

    // Complete job as pushed -> green check triggers onJobFinished (which throws -> caught via reportError)
    const runningJob = storage.autoFix.jobs
      .list({ watchId })
      .find((job) => job.status === 'running')!
    events.publish([
      {
        v: 1,
        sessionId: runningJob.sessionId!,
        runId: 'r1',
        ts: clock,
        type: 'turn.completed',
        payload: { durationMs: 10 },
      },
    ])
    // Let turn handler mark failed (no push), or mark job pushed manually to exercise onJobFinished throw
    storage.autoFix.jobs.update(runningJob.jobId, { status: 'pushed' })
    pulls.mockResolvedValueOnce({
      ...PULL,
      state: 'open',
      checks: [{ id: 101, name: 'lint', status: 'completed', conclusion: 'success' }],
    })
    await svc.poll()
    expect(onJobFinished).toHaveBeenCalledTimes(1)

    // RateLimited without resetAt uses default backoff
    clock += 300_001
    openPullRequestByBranch.mockRejectedValueOnce(new RpcError(GithubErrorCode.RateLimited))
    await svc.poll()
    const callsAfterLimit = pulls.mock.calls.length
    await svc.poll()
    expect(pulls).toHaveBeenCalledTimes(callsAfterLimit)

    svc.stop()
    service.stop()
  })

  it('supports pure-git branch discovery, merge-tree conflicts, local verifyCommand, and native git_push without tokens', async () => {
    expect(parseGitRemote('git@gitlab.corp.com:team/sub/app.git')).toEqual({
      host: 'gitlab.corp.com',
      repo: 'team/sub/app',
      forge: 'gitlab',
    })
    expect(parseGitRemote('ssh://git@git.internal.local/org/repo.git')).toEqual({
      host: 'git.internal.local',
      repo: 'org/repo',
      forge: 'git',
    })
    expect(parseGitRemote('/srv/git/my-repo.git')).toEqual({
      repo: 'srv/git/my-repo',
      forge: 'git',
    })

    setup()
    storage.projects.create({ projectId: 'p-priv', name: 'priv', path: projectPath })
    storage.sessions.create({
      sessionId: 'norm-priv',
      projectId: 'p-priv',
      workspacePath: projectPath,
      title: 'norm',
      kind: 'normal',
    })

    let headSha = 'aaaa111'
    let mergeTreeConflict = true
    const runVerify = vi.fn(async () =>
      headSha === 'aaaa111'
        ? { code: 1, output: 'FAIL src/a.test.ts' }
        : { code: 0, output: 'PASS' },
    )
    const onJobFinished = vi.fn()

    gitRun.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse') && args.includes('--abbrev-ref')) {
        return { code: 0, stdout: Buffer.from('feat/private\n'), stderr: '' }
      }
      if (args.includes('remote') && args.includes('get-url')) {
        return {
          code: 0,
          stdout: Buffer.from('ssh://git@git.company.internal/core/app.git\n'),
          stderr: '',
        }
      }
      if (args.includes('symbolic-ref')) {
        return { code: 0, stdout: Buffer.from('refs/remotes/origin/main\n'), stderr: '' }
      }
      if (args.includes('ls-remote')) {
        return { code: 0, stdout: Buffer.from(`${headSha}\trefs/heads/feat/private\n`), stderr: '' }
      }
      if (args.includes('rev-parse') && args.includes('refs/remotes/origin/feat/private')) {
        return { code: 0, stdout: Buffer.from(`${headSha}\n`), stderr: '' }
      }
      if (args.includes('rev-parse') && args.includes('refs/remotes/origin/main')) {
        return { code: 0, stdout: Buffer.from('bbbb222\n'), stderr: '' }
      }
      if (args.includes('merge-base') && args.includes('--is-ancestor')) {
        return args.includes('HEAD') ? gitResult(0) : gitResult(1)
      }
      if (args.includes('merge-tree') && args.includes('--write-tree')) {
        return mergeTreeConflict ? gitResult(1, 'CONFLICT') : gitResult(0)
      }
      if (args.includes('merge-tree')) {
        return {
          code: 0,
          stdout: Buffer.from(mergeTreeConflict ? 'changed in both\n' : ''),
          stderr: '',
        }
      }
      if (args.includes('rev-parse') && args.includes('HEAD')) {
        return { code: 0, stdout: Buffer.from('cccc333\n'), stderr: '' }
      }
      if (args.includes('diff') && args.includes('--diff-filter=U')) {
        return { code: 0, stdout: Buffer.from('README.md\n'), stderr: '' }
      }
      if (args.includes('worktree') && args.includes('add')) {
        const dir = args[args.indexOf('--detach') + 1]
        if (dir) mkdirSync(dir, { recursive: true })
      }
      return gitResult()
    })

    const svc = createAutoFixService({
      storage,
      events,
      github: autoFixGithubStub({
        pullRequest: pulls,
        checkLog: logs,
        reviewComments: comments,
      }),
      sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: { binary: 'git', run: gitRun } as unknown as GitRunner,
      worktreesRoot: root,
      runVerify,
      onJobFinished,
      now: () => clock,
      createId: (() => {
        let i = 0
        return () => `pg-${++i}`
      })(),
      onError: (error) => errors.push(error),
    })

    // Auto-discovery picks up private bare-git pushed branch purely via ls-remote
    await svc.poll()
    const discovered = storage.autoFix.watches.findByBranch?.(projectPath, 'feat/private')
    expect(discovered).toBeDefined()
    expect(discovered?.forge).toBe('git')
    expect(discovered?.prNumber).toBeUndefined()

    // First poll already started a conflict repair session purely via git merge-tree
    const job1 = storage.autoFix.jobs.list({ watchId: discovered!.watchId })[0]!
    expect(job1).toMatchObject({ trigger: 'conflict', status: 'running' })
    expect(svc.contextFor(job1.sessionId!)).toEqual({
      repo: 'core/app',
      branch: 'feat/private',
    })
    await expect(svc.comments(job1.sessionId!)).resolves.toEqual({ comments: [] })
    await expect(svc.checkLog(job1.sessionId!, {})).rejects.toMatchObject({
      code: 'github.log_unavailable',
    })

    // Pure git push works natively without GitHub token
    await expect(svc.push(job1.sessionId!)).resolves.toEqual({
      sha: 'cccc333',
      branch: 'feat/private',
    })
    headSha = 'cccc333'
    mergeTreeConflict = false
    await svc.poll()
    expect(storage.autoFix.jobs.get(job1.jobId)?.status).toBe('passed')
    expect(onJobFinished).toHaveBeenCalledTimes(1)

    // Remove and watch explicitly via watchFromSession with local verifyCommand
    await svc.removeWatch({ watchId: discovered!.watchId })
    headSha = 'aaaa111'
    const watchViaTool = await svc.watchFromSession('norm-priv', {
      verifyCommand: 'pnpm test',
    })
    expect(watchViaTool).toMatchObject({
      repo: 'core/app',
      branch: 'feat/private',
      baseBranch: 'main',
      verifyCommand: 'pnpm test',
      forge: 'git',
    })
    await svc.poll()
    const verifyJob = storage.autoFix.jobs.list({ watchId: watchViaTool.watchId })[0]!
    expect(verifyJob.trigger).toBe('ci')
    const verifyPrompt = (prompt.mock.calls.at(-1)![0] as { content: { text: string }[] })
      .content[0]!.text
    expect(verifyPrompt).toContain('FAIL src/a.test.ts')

    // After pushing fixed commit, verify passes -> marked passed
    await svc.push(verifyJob.sessionId!)
    headSha = 'cccc333'
    await svc.poll()
    expect(storage.autoFix.jobs.get(verifyJob.jobId)?.status).toBe('passed')

    // Edge cases: legacy 3-arg merge-tree fallback (merge-tree --write-tree exit code 2),
    // master fallback baseBranch, upgrading pure-git watch to PR watch, and real defaultRunVerify
    expect(parseGitRemote('git@github.corp.com:org/app.git')).toEqual({
      host: 'github.corp.com',
      repo: 'org/app',
      forge: 'github',
    })
    expect(parseGitRemote('git@github.com:')).toBeUndefined()

    const bareDir = mkdtempSync(join(tmpdir(), 'cairn-verify-real-'))
    try {
      gitRun.mockImplementation(async (args: string[]) => {
        if (args.includes('symbolic-ref')) return gitResult(1)
        if (args.includes('rev-parse') && args.includes('refs/remotes/origin/main')) {
          return gitResult(1)
        }
        if (args.includes('rev-parse') && args.includes('refs/remotes/origin/master')) {
          return { code: 0, stdout: Buffer.from('mast111\n'), stderr: '' }
        }
        if (args.includes('rev-parse') && args.includes('refs/remotes/origin/feat/real')) {
          return { code: 0, stdout: Buffer.from('head111\n'), stderr: '' }
        }
        if (args.includes('rev-parse') && args.includes('--abbrev-ref')) {
          return { code: 0, stdout: Buffer.from('feat/real\n'), stderr: '' }
        }
        if (args.includes('remote')) {
          return { code: 0, stdout: Buffer.from('https://github.com/o/r.git\n'), stderr: '' }
        }
        if (args.includes('merge-base') && args.includes('--is-ancestor')) return gitResult(1)
        if (args.includes('merge-tree') && args.includes('--write-tree'))
          return gitResult(2, 'usage')
        if (args.includes('merge-base'))
          return { code: 0, stdout: Buffer.from('base000\n'), stderr: '' }
        if (args.includes('merge-tree')) {
          return { code: 0, stdout: Buffer.from('<<<<<<< conflict\n'), stderr: '' }
        }
        if (args.includes('worktree') && args.includes('add')) {
          const dir = args[args.indexOf('--detach') + 1]
          if (dir) mkdirSync(dir, { recursive: true })
        }
        return gitResult()
      })

      const openPr = vi.fn(
        async () =>
          undefined as
            | {
                number: number
                title: string
                draft: boolean
                headRef: string
              }
            | undefined,
      )
      const realSvc = createAutoFixService({
        storage,
        events,
        github: autoFixGithubStub({
          pullRequest: pulls,
          checkLog: logs,
          reviewComments: comments,
          openPullRequestByBranch: openPr,
        }),
        sessions: { prompt, abort } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
        git: { binary: 'git', run: gitRun } as unknown as GitRunner,
        worktreesRoot: bareDir,
        now: () => clock,
        createId: (() => {
          let k = 0
          return () => `real-${++k}`
        })(),
        onError: (error) => errors.push(error),
      })

      // Pure-git watch added without repo/prNumber, running real Node verifyCommand that fails
      realSvc.addWatch({
        projectPath: bareDir,
        branch: 'feat/real',
        verifyCommand: `${JSON.stringify(process.execPath)} -e "console.error('real test fail'); process.exit(2)"`,
        maxAttempts: 1,
      })
      await realSvc.poll()
      const realWatch = storage.autoFix.watches.findByBranch!(bareDir, 'feat/real')!
      expect(realWatch.attempts).toBe(1)

      // Force conflict check on maxAttempts -> gave_up via legacy merge-tree
      storage.autoFix.jobs.update(
        storage.autoFix.jobs.list({ watchId: realWatch.watchId })[0]!.jobId,
        {
          status: 'failed',
        },
      )
      storage.autoFix.watches.update(realWatch.watchId, {
        lastSignature: 'head111:ok',
        verifyCommand: null,
      })
      await realSvc.poll()
      expect(storage.autoFix.watches.get(realWatch.watchId)?.enabled).toBe(false)

      // Upgrading pure-git branch watch to PR watch when PR is later discovered
      storage.projects.update('p-priv', { archived: true })
      openPr.mockResolvedValueOnce({
        number: 303,
        title: 'Upgraded PR',
        draft: false,
        headRef: 'feat/real',
      })
      clock += 300_001
      await realSvc.poll()
      expect(storage.autoFix.watches.get(realWatch.watchId)?.prNumber).toBe(303)

      realSvc.stop()
    } finally {
      rmSync(bareDir, { recursive: true, force: true })
    }

    svc.stop()
  })

  it('covers pure-git edge branches, default verify runner, discovery limits, and watchFromSession fallbacks', async () => {
    expect(parseGitRemote('')).toBeUndefined()
    expect(parseGitRemote('https://github.com/')).toBeUndefined()
    expect(parseGitRemote('git@github.com:')).toBeUndefined()
    expect(parseGitRemote('https://gitlab.example.com/group/app/')).toEqual({
      host: 'gitlab.example.com',
      repo: 'group/app',
      forge: 'gitlab',
    })
    expect(parseGitRemote('C:\\code\\local-repo.git')).toEqual({
      repo: 'code/local-repo',
      forge: 'git',
    })

    // Default runVerify runner + pure-git evaluation edge cases in a real temp repo
    const tempBase = mkdtempSync(join(tmpdir(), 'cairn-autofix-edge-'))
    const bareRemote = join(tempBase, 'remote.git')
    const workRepo = join(tempBase, 'repo')
    const worktreesRoot = join(tempBase, 'wt')
    const runRealGit = (args: string[]) => execFileSync('git', args, { timeout: 10_000 })

    try {
      await runRealGit(['init', '--bare', bareRemote])
      await runRealGit(['init', '-b', 'main', workRepo])
      await runRealGit(['-C', workRepo, 'config', 'user.email', 'test@cairn.local'])
      await runRealGit(['-C', workRepo, 'config', 'user.name', 'Cairn Test'])
      writeFileSync(join(workRepo, 'file.txt'), 'base\n')
      await runRealGit(['-C', workRepo, 'add', '.'])
      await runRealGit(['-C', workRepo, 'commit', '-m', 'init'])
      await runRealGit(['-C', workRepo, 'remote', 'add', 'origin', bareRemote])
      await runRealGit(['-C', workRepo, 'push', '-u', 'origin', 'main'])
      await runRealGit(['-C', workRepo, 'checkout', '-b', 'feat/local-only'])
      writeFileSync(join(workRepo, 'file.txt'), 'feature\n')
      await runRealGit(['-C', workRepo, 'commit', '-am', 'feat change'])

      const edgeStorage = createMemoryStorage()
      edgeStorage.projects.create({
        projectId: 'p-edge',
        name: 'edge',
        path: workRepo,
      })
      const realGit: GitRunner = {
        binary: 'git',
        run: (args) =>
          new Promise((res) => {
            execFile(
              'git',
              [...args],
              { encoding: 'buffer', maxBuffer: 10 * 1024 * 1024 },
              (err, stdout, stderr) => {
                const code =
                  err && typeof (err as { code?: unknown }).code === 'number'
                    ? (err as { code: number }).code
                    : err
                      ? 1
                      : 0
                res({
                  code,
                  stdout: Buffer.from(stdout ?? ''),
                  stderr: (stderr ?? '').toString('utf8'),
                })
              },
            )
          }),
      }
      const edgeErrors: unknown[] = []
      const defaultRunnerSvc = createAutoFixService({
        storage: edgeStorage,
        events: createSessionEventService({ storage: edgeStorage }),
        github: autoFixGithubStub({
          pullRequest: async () => {
            throw new RpcError('github.not_connected')
          },
          checkLog: async () => ({ text: '', truncated: false }),
          reviewComments: async () => [],
          openPullRequestByBranch: async () => undefined,
        }),
        sessions: {
          prompt: vi.fn(() => ({ messageId: 'm-edge' })),
          abort: vi.fn(async () => undefined),
        } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
        git: realGit,
        worktreesRoot,
        intervalMs: 60_000,
        maxConcurrent: 0,
        onError: (err) => edgeErrors.push(err),
      })

      // Detached HEAD rejects watchFromSession when branch is not provided
      const userSess = edgeStorage.sessions.create({
        sessionId: 'sess-user',
        projectId: 'p-edge',
        workspacePath: workRepo,
        title: 'user',
        model: { providerId: 'p', modelId: 'm' },
      })
      await runRealGit(['-C', workRepo, 'checkout', '--detach', 'HEAD'])
      await expect(defaultRunnerSvc.watchFromSession(userSess.sessionId, {})).rejects.toMatchObject(
        { code: 'autofix.push_failed' },
      )

      // Auto-resolve current branch and run real defaultRunVerify (both failure and success)
      await runRealGit(['-C', workRepo, 'checkout', 'feat/local-only'])
      const autoWatch = await defaultRunnerSvc.watchFromSession(userSess.sessionId, {
        verifyCommand: `"${process.execPath}" -e "process.stderr.write('bad'); process.exit(2)"`,
      })
      expect(autoWatch.branch).toBe('feat/local-only')
      expect(autoWatch.triggers).toEqual(['ci', 'conflict'])

      // First poll runs real defaultRunVerify -> non-zero -> starts job and sets lastSignature to :verify;
      // mark that job failed while another running job saturates maxConcurrent (1), so second poll exercises
      // else-if (lastSignature === verifySig) AND activeJobCount() >= maxConcurrent
      await defaultRunnerSvc.poll()
      const firstJobs = edgeStorage.autoFix.jobs.list({ watchId: autoWatch.watchId })
      expect(firstJobs.length).toBeGreaterThan(0)
      const afterVerifyFail = edgeStorage.autoFix.watches.get(autoWatch.watchId)!
      expect(afterVerifyFail.lastSignature).toMatch(/:verify$/)

      edgeStorage.autoFix.jobs.update(firstJobs[0]!.jobId, { status: 'failed' })
      const blockerWatch = edgeStorage.autoFix.watches.create({
        watchId: 'w-blocker',
        repo: 'local/blocker',
        forge: 'git',
        branch: 'blocker',
        projectPath: workRepo,
        triggers: ['conflict'],
        maxAttempts: 3,
      })
      edgeStorage.autoFix.watches.update(blockerWatch.watchId, { enabled: false })
      const blockerJob = edgeStorage.autoFix.jobs.create({
        jobId: 'j-blocker',
        watchId: blockerWatch.watchId,
        signature: 'sig',
        trigger: 'conflict',
        status: 'running',
        attempt: 1,
        sessionId: 's-blocker',
      })
      await defaultRunnerSvc.poll()
      edgeStorage.autoFix.jobs.update(blockerJob.jobId, { status: 'failed' })

      // Verify passing via defaultRunVerify
      edgeStorage.autoFix.watches.update(autoWatch.watchId, {
        verifyCommand: `"${process.execPath}" -e "console.log('ok')"`,
        lastSignature: null,
      })
      await defaultRunnerSvc.poll()
      expect(edgeErrors).toEqual([])
      expect(edgeStorage.autoFix.watches.get(autoWatch.watchId)?.lastSignature).toMatch(/:ok$/)

      // watch with missing branch evaluates safely; duplicate branch & removed watch error cleanly
      const noBranch = edgeStorage.autoFix.watches.create({
        watchId: 'w-nobranch',
        repo: 'local/repo',
        forge: 'git',
        projectPath: workRepo,
        triggers: ['conflict'],
        maxAttempts: 3,
      })
      await defaultRunnerSvc.poll()
      expect(edgeStorage.autoFix.watches.get(noBranch.watchId)?.lastEvaluatedAt).toBeTypeOf(
        'number',
      )

      expect(() =>
        defaultRunnerSvc.addWatch({
          projectPath: workRepo,
          branch: 'feat/local-only',
        }),
      ).toThrow()

      // Dismissing pure-git branch suppresses auto-rediscovery
      await defaultRunnerSvc.removeWatch({ watchId: autoWatch.watchId })
      await defaultRunnerSvc.removeWatch({ watchId: noBranch.watchId })
      await defaultRunnerSvc.push('missing-sess').catch(() => {})
      expect(edgeErrors).toEqual([])
      defaultRunnerSvc.stop()
    } finally {
      rmSync(tempBase, { recursive: true, force: true })
    }

    // Mocked git branches for conflict detection, discovery fallbacks, and pure-git push edge cases
    const mockStorage = createMemoryStorage()
    mockStorage.projects.create({
      projectId: 'p-mock',
      name: 'mock',
      path: '/repo/mock',
    })
    const errors: unknown[] = []
    let mode: 'ancestor-ok' | 'modern-ok' | 'mb-fail' | 'mb-empty' | 'legacy-added' | 'fetch-fail' =
      'ancestor-ok'
    let remoteBranch = 'feat/m'
    let lsRemoteOut = 'sha1\trefs/heads/feat/m\n'

    const mockGit: GitRunner = {
      binary: 'git',
      async run(args) {
        const repoDir = args[1] ?? ''
        if (args.includes('symbolic-ref')) {
          return {
            code: 0,
            stdout: Buffer.from(
              repoDir === '/repo/local-remote' ? 'refs/remotes/origin/\n' : 'refs/heads/invalid\n',
            ),
            stderr: '',
          }
        }
        if (args.includes('remote') && args.includes('get-url')) {
          if (repoDir === '/repo/local-remote') {
            return { code: 0, stdout: Buffer.from('/tmp/bare-local.git\n'), stderr: '' }
          }
          return remoteBranch === 'no-remote'
            ? { code: 1, stdout: Buffer.alloc(0), stderr: 'none' }
            : { code: 0, stdout: Buffer.from('https://gitlab.corp.com/grp/app.git\n'), stderr: '' }
        }
        if (args.includes('rev-parse') && args.includes('--abbrev-ref')) {
          return { code: 0, stdout: Buffer.from(`${remoteBranch}\n`), stderr: '' }
        }
        if (args.includes('rev-parse') && args[args.length - 1] === 'HEAD') {
          return { code: 0, stdout: Buffer.from('sha-local\n'), stderr: '' }
        }
        if (args.includes('ls-remote')) {
          return { code: 0, stdout: Buffer.from(lsRemoteOut), stderr: '' }
        }
        if (args.includes('fetch')) {
          return mode === 'fetch-fail'
            ? { code: 1, stdout: Buffer.alloc(0), stderr: 'fetch err' }
            : { code: 0, stdout: Buffer.alloc(0), stderr: '' }
        }
        if (args.includes('rev-parse') && args.includes('--verify')) {
          const ref = args[args.length - 1] ?? ''
          if (ref.startsWith('refs/remotes/origin/feat/')) {
            return { code: 1, stdout: Buffer.alloc(0), stderr: '' }
          }
          if (ref.startsWith('refs/heads/')) {
            return lsRemoteOut === ''
              ? { code: 1, stdout: Buffer.alloc(0), stderr: '' }
              : { code: 0, stdout: Buffer.from('head-sha\n'), stderr: '' }
          }
          if (ref === 'refs/remotes/origin/main') {
            return mode === 'fetch-fail'
              ? { code: 1, stdout: Buffer.alloc(0), stderr: '' }
              : { code: 0, stdout: Buffer.from('base-sha\n'), stderr: '' }
          }
          return { code: 1, stdout: Buffer.alloc(0), stderr: '' }
        }
        if (args.includes('--is-ancestor')) {
          return { code: mode === 'ancestor-ok' ? 0 : 1, stdout: Buffer.alloc(0), stderr: '' }
        }
        if (args.includes('--write-tree')) {
          if (mode === 'modern-ok') return { code: 0, stdout: Buffer.alloc(0), stderr: '' }
          return { code: 2, stdout: Buffer.alloc(0), stderr: 'unsupported' }
        }
        if (args.includes('merge-base')) {
          if (mode === 'mb-fail') return { code: 1, stdout: Buffer.alloc(0), stderr: '' }
          if (mode === 'mb-empty') return { code: 0, stdout: Buffer.from('\n'), stderr: '' }
          return { code: 0, stdout: Buffer.from('mb-sha\n'), stderr: '' }
        }
        if (args.includes('merge-tree')) {
          return {
            code: 0,
            stdout: Buffer.from(mode === 'legacy-added' ? 'added in both\n' : ''),
            stderr: '',
          }
        }
        if (args.includes('push')) return { code: 0, stdout: Buffer.alloc(0), stderr: '' }
        return { code: 0, stdout: Buffer.alloc(0), stderr: '' }
      },
    }

    const mockWtRoot = mkdtempSync(join(tmpdir(), 'cairn-mock-wt-'))
    let finderError: unknown = new RpcError('github.not_connected')
    const mockSvc = createAutoFixService({
      storage: mockStorage,
      events: createSessionEventService({ storage: mockStorage }),
      github: autoFixGithubStub({
        pullRequest: async () => ({
          repo: 'grp/app',
          number: 99,
          title: 'PR',
          url: 'https://gitlab.corp.com/grp/app/-/merge_requests/99',
          state: 'open',
          draft: false,
          headRef: 'feat/m',
          headSha: 'h1',
          headRepo: 'grp/app',
          baseRef: 'main',
          checks: [],
        }),
        checkLog: async () => ({ text: '', truncated: false }),
        reviewComments: async () => [],
        openPullRequestByBranch: async () => {
          throw finderError
        },
      }),
      sessions: {
        prompt: vi.fn(() => ({ messageId: 'm-m' })),
        abort: vi.fn(async () => undefined),
      } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
      git: mockGit,
      runVerify: async () => ({ code: 0, output: '' }),
      worktreesRoot: mockWtRoot,
      onError: (e) => errors.push(e),
    })

    try {
      // Discovery hits NotConnected -> falls back to ls-remote; fetch-fail reports error in evaluate
      await mockSvc.poll()
      const createdWatch = mockStorage.autoFix.watches.findByBranch?.('/repo/mock', 'feat/m')
      expect(createdWatch?.forge).toBe('git')

      for (const nextMode of [
        'fetch-fail',
        'ancestor-ok',
        'modern-ok',
        'mb-fail',
        'mb-empty',
        'legacy-added',
      ] as const) {
        mode = nextMode
        await mockSvc.poll()
      }
      expect(errors.length).toBeGreaterThan(0)

      // Missing target branch on pure-git push & empty ls-remote / no-remote / non-NotConnected discovery
      lsRemoteOut = ''
      remoteBranch = 'no-remote'
      await mockSvc.poll()
      remoteBranch = 'main'
      await mockSvc.poll()

      finderError = new RpcError('github.network')
      mockStorage.autoFix.watches.update(createdWatch!.watchId, { branch: undefined as never })
      mockStorage.autoFix.jobs.create({
        jobId: 'j-missing-branch',
        watchId: createdWatch!.watchId,
        signature: 's',
        trigger: 'conflict',
        status: 'running',
        attempt: 1,
        sessionId: 'sess-missing-branch',
      })
      mkdirSync(join(mockWtRoot, `pr-${createdWatch!.watchId}`), { recursive: true })
      await expect(mockSvc.push('sess-missing-branch')).rejects.toMatchObject({
        code: 'autofix.push_failed',
      })
      // Empty string branch & pure-git push when origin/<branch> does not yet exist
      mockStorage.autoFix.watches.update(createdWatch!.watchId, { branch: '' })
      await expect(mockSvc.push('sess-missing-branch')).rejects.toMatchObject({
        code: 'autofix.push_failed',
      })
      mockStorage.autoFix.watches.update(createdWatch!.watchId, {
        branch: 'feat/brand-new',
        forge: 'git',
      })
      await expect(mockSvc.push('sess-missing-branch')).resolves.toMatchObject({
        branch: 'feat/brand-new',
      })

      // Enterprise host PR watch: logs(), comments(), and push() pass remoteHost through
      const entWatch = mockStorage.autoFix.watches.create({
        watchId: 'w-ent-pr',
        repo: 'grp/app',
        prNumber: 99,
        branch: 'feat/m',
        baseBranch: 'main',
        forge: 'gitlab',
        remoteHost: 'gitlab.corp.com',
        projectPath: '/repo/mock',
        triggers: ['ci'],
        maxAttempts: 3,
      })
      mockStorage.autoFix.jobs.create({
        jobId: 'j-ent-pr',
        watchId: entWatch.watchId,
        signature: 's-ent',
        trigger: 'ci',
        status: 'running',
        attempt: 1,
        sessionId: 'sess-ent-pr',
      })
      mkdirSync(join(mockWtRoot, `pr-${entWatch.watchId}`), { recursive: true })
      await expect(mockSvc.checkLog('sess-ent-pr', { checkRunId: 1 })).resolves.toMatchObject({
        checkRunId: 1,
        text: '',
      })
      await expect(mockSvc.comments('sess-ent-pr')).resolves.toEqual({ comments: [] })
      await expect(mockSvc.push('sess-ent-pr')).rejects.toMatchObject({
        code: 'autofix.push_denied',
      })

      // PR-mode watchFromSession with explicit triggers, verifyCommand, baseBranch, and branch
      const userSess = mockStorage.sessions.create({
        sessionId: 'sess-user-ent',
        projectId: 'p-mock',
        workspacePath: '/repo/mock',
        title: 'user',
        model: { providerId: 'p', modelId: 'm' },
      })
      const entFromSession = await mockSvc.watchFromSession(userSess.sessionId, {
        repo: 'grp/app',
        prNumber: 199,
        branch: 'feat/m-199',
        baseBranch: 'main',
        verifyCommand: 'pnpm test',
        triggers: ['ci'],
      })
      expect(entFromSession.remoteHost).toBe('gitlab.corp.com')

      // Empty origin HEAD ref + branch === baseBranch suppression + local-path project discovery
      remoteBranch = 'custom-base'
      mockStorage.projects.create({
        projectId: 'p-local-remote',
        name: 'local-remote',
        path: '/repo/local-remote',
      })
      await mockSvc.poll()

      // Watch limit checks in createWatch (TooMany) and discoverProject
      const existingCount = mockStorage.autoFix.watches.list().length
      for (let i = existingCount; i < AUTO_FIX_MAX_WATCHES; i++) {
        mockStorage.autoFix.watches.create({
          watchId: `w-pad-${i}`,
          repo: `o/pad-${i}`,
          branch: `b-${i}`,
          forge: 'git',
          projectPath: `/repo/pad-${i}`,
          triggers: ['conflict'],
          maxAttempts: 3,
        })
      }
      expect(() => mockSvc.addWatch({ projectPath: '/repo/overflow', branch: 'feat/x' })).toThrow()
      mockStorage.projects.create({
        projectId: 'p-overflow',
        name: 'overflow',
        path: '/repo/overflow',
      })
      await mockSvc.poll()

      // Pausing mid-evaluation skips startRepair & cancelActiveJobs ignores non-string/failing aborts
      const pauseRef: { svc?: { setPaused: (x: { paused: boolean }) => void } } = {}
      const pauseStorage = createMemoryStorage()
      const pauseSvc = createAutoFixService({
        storage: pauseStorage,
        events: createSessionEventService({ storage: pauseStorage }),
        github: autoFixGithubStub({
          pullRequest: async () => PULL,
          checkLog: async () => ({ text: '', truncated: false }),
          reviewComments: async () => [],
        }),
        sessions: {
          prompt: vi.fn(() => ({ messageId: 'm-p' })),
          abort: vi.fn(async () => {
            throw new Error('abort failed')
          }),
        } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
        git: mockGit,
        runVerify: async () => {
          pauseRef.svc?.setPaused({ paused: true })
          return { code: 1, output: 'failed while pausing' }
        },
        worktreesRoot: mockWtRoot,
        onError: () => {},
      })
      pauseRef.svc = pauseSvc
      const pw = pauseStorage.autoFix.watches.create({
        watchId: 'w-pause-mid',
        repo: 'local/p',
        branch: 'feat/m',
        forge: 'git',
        projectPath: '/repo/mock',
        verifyCommand: 'test',
        triggers: ['ci'],
        maxAttempts: 3,
      })
      await pauseSvc.poll()
      expect(pauseStorage.autoFix.jobs.list({ watchId: pw.watchId })).toEqual([])
      // Also cancel an active job whose session abort rejects
      pauseSvc.setPaused({ paused: false })
      pauseStorage.autoFix.jobs.create({
        jobId: 'j-abort-err',
        watchId: pw.watchId,
        signature: 's',
        trigger: 'ci',
        status: 'running',
        attempt: 1,
        sessionId: 's-abort-err',
      })
      pauseSvc.setPaused({ paused: true })
      expect(pauseStorage.autoFix.jobs.get('j-abort-err')?.status).toBe('cancelled')
      // session.crashed + normal turn.completed while paused + prior job with empty & non-empty assistant msg + comment watch fail + check failure
      const crashStorage = createMemoryStorage()
      const crashEvents = createSessionEventService({ storage: crashStorage })
      let failChecks = true
      const crashSvc = createAutoFixService({
        storage: crashStorage,
        events: crashEvents,
        github: autoFixGithubStub({
          pullRequest: async () => ({
            ...PULL,
            checks: failChecks
              ? [{ id: 1, name: 'c', status: 'completed', conclusion: 'timed_out' }]
              : [],
          }),
          checkLog: async () => ({ text: 'err', truncated: false }),
          reviewComments: async () => {
            throw new RpcError('github.network')
          },
        }),
        sessions: {
          prompt: vi.fn(() => ({ messageId: 'm-crash' })),
          abort: vi.fn(async () => undefined),
        } as unknown as Pick<SessionManager, 'prompt' | 'abort'>,
        git: {
          binary: 'git',
          run: async (args) => {
            if (args.includes('push')) return { code: 1, stdout: Buffer.alloc(0), stderr: '' }
            if (
              args.includes('symbolic-ref') ||
              args.includes('remote') ||
              args.includes('--abbrev-ref')
            ) {
              return { code: 1, stdout: Buffer.alloc(0), stderr: 'no' }
            }
            if (args.includes('cat-file') || args.includes('--is-ancestor')) {
              return { code: 0, stdout: Buffer.alloc(0), stderr: '' }
            }
            if (args[args.length - 1] === 'HEAD') {
              return { code: 0, stdout: Buffer.from('headsha\n'), stderr: '' }
            }
            return { code: 0, stdout: Buffer.from('diffsha\n'), stderr: '' }
          },
        },
        worktreesRoot: mockWtRoot,
        githubToken: async () => 'tok',
        onError: () => {},
      })
      const crashWatch = crashStorage.autoFix.watches.create({
        watchId: 'w-crash',
        repo: 'org/deep/sub',
        prNumber: 77,
        branch: 'feat/crash',
        baseBranch: 'main',
        forge: 'github',
        remoteHost: 'github.corp.com',
        projectPath: '/repo/crash',
        triggers: ['ci', 'comment'],
        maxAttempts: 5,
      })
      const normProj = crashStorage.projects.create({
        projectId: 'p-crash',
        name: 'crash',
        path: '/repo/crash',
      })
      // Prior finished job whose session emitted empty text then non-empty assistant message
      crashStorage.sessions.create({
        sessionId: 'sess-prior',
        projectId: normProj.projectId,
        workspacePath: '/repo/crash',
        title: 'prior',
        model: { providerId: 'p', modelId: 'm' },
      })
      crashEvents.publish([
        {
          v: 1,
          sessionId: 'sess-prior',
          runId: 'sess-prior',
          ts: 1,
          type: 'message.assistant.completed',
          payload: {
            messageId: 'a1',
            content: [{ type: 'text', text: '   ' }],
            model: { providerId: 'p', modelId: 'm' },
          },
        },
        {
          v: 1,
          sessionId: 'sess-prior',
          runId: 'sess-prior',
          ts: 2,
          type: 'message.assistant.completed',
          payload: {
            messageId: 'a2',
            content: [{ type: 'text', text: 'Attempt summary note' }],
            model: { providerId: 'p', modelId: 'm' },
          },
        },
      ])
      crashStorage.autoFix.jobs.create({
        jobId: 'j-prior',
        watchId: crashWatch.watchId,
        signature: 'old',
        trigger: 'ci',
        status: 'failed',
        attempt: 1,
        sessionId: 'sess-prior',
      })
      crashStorage.autoFix.jobs.update('j-prior', { detail: 'prior err' })
      // Active pushed job on timed_out PR -> hits checksGreen failure branch (line 443)
      const pushedJob = crashStorage.autoFix.jobs.create({
        jobId: 'j-pushed',
        watchId: crashWatch.watchId,
        signature: 'sig-p',
        trigger: 'ci',
        status: 'pushed',
        attempt: 2,
      })
      failChecks = true
      await crashSvc.poll()
      expect(crashStorage.autoFix.jobs.get(pushedJob.jobId)?.status).toBe('pushed')

      // Trigger new repair on crashWatch, then emit session.crashed -> marks failed
      const jobsAfter = crashStorage.autoFix.jobs.list({ watchId: crashWatch.watchId })
      const runningCrash = jobsAfter.find((j) => j.status === 'running')
      if (runningCrash?.sessionId) {
        crashEvents.publish([
          {
            v: 1,
            sessionId: runningCrash.sessionId,
            runId: runningCrash.sessionId,
            ts: 10,
            type: 'session.crashed',
            payload: { error: { code: 'host.crashed' } },
          },
        ])
        expect(crashStorage.autoFix.jobs.get(runningCrash.jobId)?.status).toBe('failed')
      }

      // Root '/' addWatch + no-remote pure-git push failure + paused turn.completed + watchFromSession fallback without remote
      crashSvc.addWatch({ projectPath: '/', branch: 'feat/root' })
      const normSess = crashStorage.sessions.create({
        sessionId: 'sess-norm-crash',
        projectId: normProj.projectId,
        workspacePath: '/repo/crash',
        title: 'n',
        model: { providerId: 'p', modelId: 'm' },
      })
      const pureNoRemote = await crashSvc.watchFromSession(normSess.sessionId, {
        branch: 'feat/no-remote',
        baseBranch: 'main',
        triggers: ['ci'],
      })
      expect(pureNoRemote.repo).toBe('crash')
      const badRepoWatch = crashStorage.autoFix.watches.create({
        watchId: 'w-bad-repo',
        repo: 'a/b/c',
        branch: 'feat/bad',
        forge: 'git',
        projectPath: '/repo/bad',
        triggers: ['ci'],
        maxAttempts: 3,
      })
      crashStorage.autoFix.jobs.create({
        jobId: 'j-norep-push',
        watchId: badRepoWatch.watchId,
        signature: 's',
        trigger: 'ci',
        status: 'running',
        attempt: 1,
        sessionId: 'sess-norep-push',
      })
      mkdirSync(join(mockWtRoot, `pr-${badRepoWatch.watchId}`), { recursive: true })
      await expect(crashSvc.push('sess-norep-push')).rejects.toMatchObject({
        code: 'autofix.push_failed',
      })
      crashSvc.setPaused({ paused: true })
      crashEvents.publish([
        {
          v: 1,
          sessionId: normSess.sessionId,
          runId: normSess.sessionId,
          ts: 11,
          type: 'turn.completed',
          payload: { durationMs: 5 },
        },
      ])
      crashSvc.stop()
      pauseSvc.stop()
    } finally {
      mockSvc.stop()
      rmSync(mockWtRoot, { recursive: true, force: true })
    }
  })
})
