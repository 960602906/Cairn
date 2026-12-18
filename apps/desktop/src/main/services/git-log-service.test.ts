import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGitRunner, type GitRunner } from '@cairn/checkpoint'
import { GIT_WORKING_TREE_REF } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './event-service.js'
import {
  computeGitGraphLayout,
  createGitLogService,
  deriveRemoteCommitUrlPrefix,
  GitLogErrorCode,
  parseWorkingPorcelain,
} from './git-log-service.js'

const tempDirs: string[] = []
function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('deriveRemoteCommitUrlPrefix & parseWorkingPorcelain', () => {
  it('derives commit URL prefixes for GitHub, GitLab, and Gitee', () => {
    expect(deriveRemoteCommitUrlPrefix('https://github.com/org/repo.git')).toBe(
      'https://github.com/org/repo/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('git@github.com:org/repo.git')).toBe(
      'https://github.com/org/repo/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('git@gitlab.com:group/sub/repo.git')).toBe(
      'https://gitlab.com/group/sub/repo/-/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('https://gitee.com/team/app')).toBe(
      'https://gitee.com/team/app/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('/local/path/repo')).toBeUndefined()
    expect(deriveRemoteCommitUrlPrefix('https://git.internal.corp/a/b.git')).toBeUndefined()
    expect(deriveRemoteCommitUrlPrefix('https://github.com/single')).toBeUndefined()
    expect(deriveRemoteCommitUrlPrefix('  ')).toBeUndefined()
    expect(deriveRemoteCommitUrlPrefix('ftp://github.com/org/repo.git')).toBeUndefined()
    expect(deriveRemoteCommitUrlPrefix('ssh://git@github.com/org/repo.git')).toBe(
      'https://github.com/org/repo/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('http://gitlab.example.com/group/repo.git')).toBe(
      'https://gitlab.example.com/group/repo/-/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('git@sub.github.com:org/repo.git')).toBe(
      'https://sub.github.com/org/repo/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('https://gitee.com/team/app///')).toBe(
      'https://gitee.com/team/app/commit/',
    )
    expect(deriveRemoteCommitUrlPrefix('not a url')).toBeUndefined()
    expect(deriveRemoteCommitUrlPrefix('https://example.com/a/b')).toBeUndefined()
  })

  it('parses porcelain status entries accurately', () => {
    const raw = [
      'M  staged.ts',
      ' M unstaged.ts',
      'MM both.ts',
      'R  new.ts\0old.ts',
      ' C copied.ts\0source.ts',
      ' D deleted.ts',
      'A  added.ts',
      '?? untracked.ts',
      '!! ignored.log',
      'M',
      '',
    ].join('\0')
    expect(parseWorkingPorcelain(raw)).toEqual({
      staged: 4,
      unstaged: 4,
      untracked: 1,
      total: 8,
    })
  })
})

describe('computeGitGraphLayout', () => {
  it('handles empty and single-root histories', () => {
    expect(computeGitGraphLayout([])).toEqual([])
    expect(computeGitGraphLayout([{ sha: 'root', parents: [] }])).toEqual([
      { lane: 0, color: 0, rails: [], edges: [] },
    ])
  })

  it('reuses an interior empty lane when a fork happens after a root commit', () => {
    const rows = computeGitGraphLayout([
      { sha: 'm', parents: ['a', 'b'] },
      { sha: 'a', parents: [] },
      { sha: 'b', parents: ['c', 'd'] },
    ])
    // a 是根部提交，lane 0 空出；b 分叉时优先复用这个内部空列，而不是追加新列。
    expect(rows[2]!.lane).toBe(1)
    expect(rows[2]!.edges).toEqual([
      { fromCol: 1, toCol: 0, direction: 'out', color: expect.any(Number) },
    ])
  })

  it('computes symmetrical swimlanes and converges at the parent commit row', () => {
    const rows = computeGitGraphLayout([
      { sha: 'c4', parents: ['c2', 'c3'] },
      { sha: 'c3', parents: ['c1'] },
      { sha: 'c2', parents: ['c1'] },
      { sha: 'c1', parents: [] },
    ])
    expect(rows).toHaveLength(4)
    // Merge commit spawns lane 1 for c3 while keeping c2 on trunk lane 0
    expect(rows[0]!.lane).toBe(0)
    expect(rows[0]!.edges).toEqual([{ fromCol: 0, toCol: 1, direction: 'out', color: 1 }])
    // c3 sits in lane 1 while lane 0 passes straight through toward c2
    expect(rows[1]!.lane).toBe(1)
    expect(rows[1]!.rails.some((r) => r.col === 0 && r.top && r.bottom)).toBe(true)
    expect(rows[1]!.rails.some((r) => r.col === 1 && r.top && r.bottom)).toBe(true)
    // c2 stays on trunk lane 0 without collapsing prematurely; lane 1 continues down to c1
    expect(rows[2]!.lane).toBe(0)
    expect(rows[2]!.edges).toEqual([])
    expect(rows[2]!.rails.some((r) => r.col === 1 && r.top && r.bottom)).toBe(true)
    // At root c1, lane 1 converges horizontally ('in') into lane 0's commit node
    expect(rows[3]!.lane).toBe(0)
    expect(rows[3]!.edges).toEqual([{ fromCol: 1, toCol: 0, direction: 'in', color: 1 }])
    expect(rows[3]!.rails.every((r) => !r.bottom)).toBe(true)
  })

  it('holds every swimlane vertically until its target row without partial non-node rails', () => {
    const rows = computeGitGraphLayout([
      { sha: 'm', parents: ['a', 'b'] },
      { sha: 'a', parents: ['base'] },
      { sha: 'b', parents: ['base'] },
      { sha: 'base', parents: [] },
    ])
    // The fork to b starts at m's node and runs straight down lane 1 until b's row.
    expect(rows[0]!.lane).toBe(0)
    expect(rows[0]!.edges).toEqual([{ fromCol: 0, toCol: 1, direction: 'out', color: 1 }])
    expect(rows[2]!.lane).toBe(1)
    // Non-node lanes only ever appear as full-height rails; half-rails are drawn by edges instead.
    for (const row of rows) {
      for (const rail of row.rails) {
        if (rail.col !== row.lane) expect(rail.top && rail.bottom).toBe(true)
      }
    }
    // Both branches converge at the base row, not somewhere in between.
    expect(rows[1]!.edges).toEqual([])
    expect(rows[2]!.edges).toEqual([])
    expect(rows[3]!.edges).toEqual([{ fromCol: 1, toCol: 0, direction: 'in', color: 1 }])
  })

  it('joins an already tracked parent lane instead of spawning a duplicate', () => {
    const rows = computeGitGraphLayout([
      { sha: 'x', parents: ['b'] },
      { sha: 'm', parents: ['a', 'b'] },
      { sha: 'a', parents: ['base'] },
      { sha: 'b', parents: ['base'] },
      { sha: 'base', parents: [] },
    ])
    // x opens lane 0 for b; m starts its own lane 1 and merges horizontally into lane 0.
    expect(rows[0]!.lane).toBe(0)
    expect(rows[1]!.lane).toBe(1)
    expect(rows[1]!.edges).toEqual([{ fromCol: 1, toCol: 0, direction: 'out', color: 0 }])
    expect(rows[2]!.lane).toBe(1)
    expect(rows[3]!.lane).toBe(0)
    expect(rows[4]!.edges).toEqual([{ fromCol: 1, toCol: 0, direction: 'in', color: 1 }])
  })

  it('fans out octopus merge parents and reuses lanes already tracking them', () => {
    const rows = computeGitGraphLayout([
      { sha: 'm', parents: ['a', 'b', 'c'] },
      { sha: 'x', parents: ['b'] },
      { sha: 'y', parents: ['c'] },
      { sha: 'a', parents: ['base'] },
      { sha: 'b', parents: ['base'] },
      { sha: 'c', parents: ['base'] },
      { sha: 'base', parents: [] },
    ])
    expect(rows[0]!.edges).toEqual([
      { fromCol: 0, toCol: 1, direction: 'out', color: 1 },
      { fromCol: 0, toCol: 2, direction: 'out', color: 2 },
    ])
    // m already opened lanes 1/2 for b/c; x and y keep their own first-parent lanes and only
    // converge when b/c's rows arrive, instead of merging mid-row.
    expect(rows[1]!.edges).toEqual([])
    expect(rows[2]!.edges).toEqual([])
    expect(rows[4]!.edges).toEqual([{ fromCol: 3, toCol: 1, direction: 'in', color: 3 }])
    expect(rows[5]!.edges).toEqual([{ fromCol: 4, toCol: 2, direction: 'in', color: 4 }])
    // All three pending base lanes converge on the base row.
    expect(rows[6]!.edges).toEqual([
      { fromCol: 1, toCol: 0, direction: 'in', color: 1 },
      { fromCol: 2, toCol: 0, direction: 'in', color: 2 },
    ])
  })

  it('caps the lane count at 12 and reuses the rightmost column for extra parents', () => {
    const parents = Array.from({ length: 13 }, (_, i) => `p${i}`)
    const rows = computeGitGraphLayout([{ sha: 'm', parents }])
    expect(rows[0]!.lane).toBe(0)
    // 12 个非首父提交各占一条泳道，第 13 个没有空列时按约定复用最右侧一列。
    expect(rows[0]!.edges).toHaveLength(12)
    expect(rows[0]!.edges[0]).toEqual({ fromCol: 0, toCol: 1, direction: 'out', color: 1 })
    expect(rows[0]!.edges[11]).toEqual({ fromCol: 0, toCol: 11, direction: 'out', color: 4 })
  })

  it('converges lanes and spawns a merge parent in the same row', () => {
    const rows = computeGitGraphLayout([
      { sha: 'c0', parents: ['z'] },
      { sha: 'c1', parents: ['z'] },
      { sha: 'z', parents: ['q', 'w'] },
    ])
    // 两条泳道在 z 行汇入；合并父提交不能复用刚空出的列，新起一条引出边。
    expect(rows[2]!.lane).toBe(0)
    expect(rows[2]!.edges).toEqual([
      { fromCol: 1, toCol: 0, direction: 'in', color: 1 },
      { fromCol: 0, toCol: 1, direction: 'out', color: 2 },
    ])
  })

  it('ignores duplicated parents', () => {
    const rows = computeGitGraphLayout([{ sha: 'm', parents: ['a', 'a'] }])
    expect(rows[0]!.edges).toEqual([])
  })

  it('falls back to the node lane when all 12 lanes are blocked by converging parents', () => {
    // 12 条轨道先全部指向同一个父提交；该提交所在行汇入后又分叉出 12 个父提交，
    // 前 11 个分叉依次复用空出的列，最后一个只能回退到节点自身列。
    const commits = [
      ...Array.from({ length: 12 }, (_, i) => ({ sha: `c${i}`, parents: ['X'] })),
      {
        sha: 'X',
        parents: ['p0', ...Array.from({ length: 12 }, (_, i) => `e${i}`)],
      },
    ]
    const rows = computeGitGraphLayout(commits)
    const xRow = rows[12]!
    expect(xRow.lane).toBe(0)
    expect(xRow.edges).toContainEqual({
      fromCol: 0,
      toCol: 0,
      direction: 'out',
      color: expect.any(Number),
    })
  })
})

describe('createGitLogService (real git repo)', () => {
  it('reads commit graph, excludes refs/cairn/*, links Cairn sessions, and serves commit/working diffs', async () => {
    const repoDir = makeDir('cairn-gitlog-')
    const nonRepoDir = makeDir('cairn-nonrepo-')
    const emptyRepoDir = makeDir('cairn-gitlog-empty-')
    const missingRepoDir = path.join(nonRepoDir, 'does-not-exist')
    const git = createGitRunner({ env: { PATH: process.env['PATH'] ?? '' } })

    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: repoDir })
    storage.projects.create({ projectId: 'p2', name: 'Plain', path: nonRepoDir })
    storage.projects.create({ projectId: 'p3', name: 'Empty', path: emptyRepoDir })
    storage.projects.create({ projectId: 'p4', name: 'Missing', path: missingRepoDir })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: repoDir,
      title: 'Fix bug session',
    })
    const events = createSessionEventService({ storage })

    const service = createGitLogService({ git, storage, events })

    // Non-repo returns isRepo: false cleanly
    const nonRepo = await service.log({ projectId: 'p2' })
    expect(nonRepo.isRepo).toBe(false)

    // 未知项目与路径不存在的项目都按 ProjectNotFound 处理
    await expect(service.log({ projectId: 'missing' })).rejects.toMatchObject({
      code: GitLogErrorCode.ProjectNotFound,
    })
    await expect(service.log({ projectId: 'p4' })).rejects.toMatchObject({
      code: GitLogErrorCode.ProjectNotFound,
    })

    // 空仓库（尚无提交）返回工作区状态而不是报错；无 HEAD 时详情退回 index/worktree numstat
    await git.run(['init', '-b', 'main'], { cwd: emptyRepoDir })
    const emptyLog = await service.log({ projectId: 'p3' })
    expect(emptyLog).toMatchObject({
      isRepo: true,
      currentBranch: 'main',
      branches: [],
      commits: [],
      hasMore: false,
    })
    writeFileSync(path.join(emptyRepoDir, 'staged.txt'), 'staged\n')
    writeFileSync(path.join(emptyRepoDir, 'unstaged.txt'), 'unstaged\n')
    writeFileSync(path.join(emptyRepoDir, 'buf.dat'), Buffer.from([0x00, 0x01, 0x02]))
    await git.run(['add', 'staged.txt', 'buf.dat'], { cwd: emptyRepoDir })
    const emptyDetail = await service.commitDetail({ projectId: 'p3', sha: GIT_WORKING_TREE_REF })
    expect(emptyDetail.files.map((f) => f.path).sort()).toEqual([
      'buf.dat',
      'staged.txt',
      'unstaged.txt',
    ])
    expect(emptyDetail.files.find((f) => f.path === 'buf.dat')?.binary).toBe(true)

    // Initialize git repo
    await git.run(['init', '-b', 'main'], { cwd: repoDir })
    await git.run(['config', 'user.name', 'Alice'], { cwd: repoDir })
    await git.run(['config', 'user.email', 'alice@example.com'], { cwd: repoDir })
    await git.run(['remote', 'add', 'origin', 'https://github.com/acme/cairn.git'], {
      cwd: repoDir,
    })

    const turnStart = Date.now()
    writeFileSync(path.join(repoDir, 'hello.txt'), 'line 1\n')
    await git.run(['add', 'hello.txt'], { cwd: repoDir })
    await git.run(['commit', '-m', 'feat: initial hello'], { cwd: repoDir })
    const c1Sha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()

    // Create a branch, commit, merge, tag, and an internal refs/cairn/* commit that must be excluded!
    await git.run(['checkout', '-b', 'feat/branch'], { cwd: repoDir })
    writeFileSync(path.join(repoDir, 'hello.txt'), 'line 1\nline 2\n')
    writeFileSync(path.join(repoDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]))
    await git.run(['add', '.'], { cwd: repoDir })
    await git.run(['commit', '-m', 'feat: update on branch'], { cwd: repoDir })
    const branchSha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()

    // Create an internal shadow ref pointing to an orphan commit; it must NOT appear in gitLog!
    await git.run(['checkout', '--orphan', 'temp-cairn'], { cwd: repoDir })
    writeFileSync(path.join(repoDir, 'shadow.txt'), 'internal')
    await git.run(['add', 'shadow.txt'], { cwd: repoDir })
    await git.run(['commit', '-m', 'internal checkpoint'], { cwd: repoDir })
    const internalSha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()
    await git.run(['update-ref', 'refs/cairn/checkpoints/s1', internalSha], { cwd: repoDir })
    await git.run(['checkout', 'main'], { cwd: repoDir })
    await git.run(['branch', '-D', 'temp-cairn'], { cwd: repoDir })

    await git.run(['merge', '--no-ff', 'feat/branch', '-m', 'Merge branch feat/branch'], {
      cwd: repoDir,
    })
    const mergeSha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()
    await git.run(['tag', '-a', 'v0.1.0', '-m', 'release 0.1.0'], { cwd: repoDir })
    await git.run(['tag', 'lightweight'], { cwd: repoDir })

    const turnEnd = Date.now()
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: turnStart - 1000,
        type: 'turn.started',
        payload: {},
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: turnEnd + 1000,
        type: 'turn.completed',
        payload: { durationMs: 100 },
      },
    ])

    // Add uncommitted working changes
    writeFileSync(path.join(repoDir, 'hello.txt'), 'line 1\nline 2\nworking edit\n')
    writeFileSync(path.join(repoDir, 'untracked.md'), '# Draft\n')

    const log = await service.log({ projectId: 'p1', limit: 2 })
    expect(log.isRepo).toBe(true)
    expect(log.currentBranch).toBe('main')
    expect(log.remoteCommitUrlPrefix).toBe('https://github.com/acme/cairn/commit/')
    expect(log.working).toEqual({ staged: 0, unstaged: 1, untracked: 1, total: 2 })
    expect(log.hasMore).toBe(true)
    expect(log.commits).toHaveLength(2)
    expect(log.commits[0]!.refs.some((r) => r.name === 'main' && r.current)).toBe(true)
    expect(log.commits[0]!.refs.some((r) => r.name === 'v0.1.0' && r.kind === 'tag')).toBe(true)
    expect(log.commits[0]!.session).toEqual({ sessionId: 's1', title: 'Fix bug session' })

    // Full list must NOT contain internal refs/cairn/* commit
    const fullLog = await service.log({ projectId: 'p1', limit: 20 })
    expect(fullLog.commits.some((c) => c.sha === internalSha)).toBe(false)

    // 远端跟踪引用显示为 remote 徽章（origin/HEAD 跳过）；detached HEAD 显示 HEAD 徽章
    await git.run(['update-ref', 'refs/remotes/origin/main', mergeSha], { cwd: repoDir })
    await git.run(['update-ref', 'refs/remotes/origin/HEAD', mergeSha], { cwd: repoDir })
    await git.run(['update-ref', 'refs/notes/test', mergeSha], { cwd: repoDir })
    const withRemotes = await service.log({ projectId: 'p1', limit: 5 })
    const headRefs = withRemotes.commits[0]!.refs
    expect(headRefs.some((r) => r.name === 'origin/main' && r.kind === 'remote')).toBe(true)
    expect(headRefs.some((r) => r.name === 'origin/HEAD')).toBe(false)
    expect(headRefs.some((r) => r.name === 'notes/test')).toBe(false)
    await git.run(['checkout', '--detach'], { cwd: repoDir })
    const detached = await service.log({ projectId: 'p1', limit: 5 })
    expect(detached.currentBranch).toBeUndefined()
    expect(detached.commits[0]!.refs.some((r) => r.name === 'HEAD' && r.kind === 'head')).toBe(true)
    await git.run(['checkout', 'main'], { cwd: repoDir })

    // Later pages keep the graph lanes computed from the beginning so appended rows stay continuous
    const secondPage = await service.log({ projectId: 'p1', limit: 2, skip: 2 })
    expect(secondPage.commits.map((c) => c.sha)).toEqual(
      fullLog.commits.slice(2, 4).map((c) => c.sha),
    )
    expect(secondPage.commits[0]!.graph).toEqual(fullLog.commits[2]!.graph)

    // Search filter
    const searched = await service.log({ projectId: 'p1', search: 'initial hello' })
    expect(searched.commits).toHaveLength(1)
    expect(searched.commits[0]!.sha).toBe(c1Sha)

    // Commit detail & fileDiff on root commit, branch commit (with binary), and WORKING
    const branchDetail = await service.commitDetail({ projectId: 'p1', sha: branchSha })
    expect(branchDetail.files.map((f) => f.path).sort()).toEqual(['bin.dat', 'hello.txt'])

    const textDiff = await service.fileDiff({
      projectId: 'p1',
      sha: branchSha,
      path: 'hello.txt',
    })
    expect(textDiff).toEqual({
      state: 'ready',
      before: 'line 1\n',
      after: 'line 1\nline 2\n',
    })

    const binDiff = await service.fileDiff({
      projectId: 'p1',
      sha: branchSha,
      path: 'bin.dat',
    })
    expect(binDiff).toEqual({ state: 'binary' })

    // Merge commits diff against their first parent instead of showing no files
    const mergeDetail = await service.commitDetail({ projectId: 'p1', sha: mergeSha })
    expect(mergeDetail.files.map((f) => f.path).sort()).toEqual(['bin.dat', 'hello.txt'])
    const mergeDiff = await service.fileDiff({
      projectId: 'p1',
      sha: mergeSha,
      path: 'hello.txt',
    })
    expect(mergeDiff).toEqual({
      state: 'ready',
      before: 'line 1\n',
      after: 'line 1\nline 2\n',
    })

    const rootDiff = await service.fileDiff({
      projectId: 'p1',
      sha: c1Sha,
      path: 'hello.txt',
    })
    expect(rootDiff).toEqual({
      state: 'ready',
      before: '',
      after: 'line 1\n',
    })

    const workingDetail = await service.commitDetail({
      projectId: 'p1',
      sha: GIT_WORKING_TREE_REF,
    })
    expect(workingDetail.files.map((f) => f.path).sort()).toEqual(['hello.txt', 'untracked.md'])

    const workingDiff = await service.fileDiff({
      projectId: 'p1',
      sha: GIT_WORKING_TREE_REF,
      path: 'hello.txt',
    })
    expect(workingDiff).toEqual({
      state: 'ready',
      before: 'line 1\nline 2\n',
      after: 'line 1\nline 2\nworking edit\n',
    })

    // 暂存的重命名在工作区详情里保留 oldPath；删除的文件 after 为空
    await git.run(['mv', 'hello.txt', 'hello-renamed.txt'], { cwd: repoDir })
    const renamedWorking = await service.commitDetail({
      projectId: 'p1',
      sha: GIT_WORKING_TREE_REF,
    })
    expect(renamedWorking.files.find((f) => f.path === 'hello-renamed.txt')?.oldPath).toBe(
      'hello.txt',
    )
    await git.run(['commit', '-m', 'chore: rename hello'], { cwd: repoDir })
    const renameSha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()
    const renameDetail = await service.commitDetail({ projectId: 'p1', sha: renameSha })
    expect(renameDetail.files.find((f) => f.path === 'hello-renamed.txt')).toMatchObject({
      kind: 'modify',
      oldPath: 'hello.txt',
    })

    rmSync(path.join(repoDir, 'hello-renamed.txt'))
    const deletedDetail = await service.commitDetail({
      projectId: 'p1',
      sha: GIT_WORKING_TREE_REF,
    })
    expect(deletedDetail.files.find((f) => f.path === 'hello-renamed.txt')?.kind).toBe('delete')
    expect(
      await service.fileDiff({
        projectId: 'p1',
        sha: GIT_WORKING_TREE_REF,
        path: 'hello-renamed.txt',
      }),
    ).toEqual({ state: 'ready', before: 'line 1\nline 2\n', after: '' })

    // 提交删除后，详情里显示 delete
    await git.run(['commit', '-a', '-m', 'chore: delete hello'], { cwd: repoDir })
    const deleteSha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()
    const deleteDetail = await service.commitDetail({ projectId: 'p1', sha: deleteSha })
    expect(deleteDetail.files.find((f) => f.path === 'hello-renamed.txt')?.kind).toBe('delete')

    // 超过 1 MB 的文本按 too_large 返回（提交内的 blob 与工作区文件都检查）
    writeFileSync(path.join(repoDir, 'big.txt'), 'x'.repeat(1024 * 1024 + 1))
    await git.run(['add', 'big.txt'], { cwd: repoDir })
    await git.run(['commit', '-m', 'chore: add big file'], { cwd: repoDir })
    const bigSha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()
    expect(await service.fileDiff({ projectId: 'p1', sha: bigSha, path: 'big.txt' })).toEqual({
      state: 'too_large',
    })
    writeFileSync(path.join(repoDir, 'big2.txt'), 'y'.repeat(1024 * 1024 + 1))
    expect(
      await service.fileDiff({ projectId: 'p1', sha: GIT_WORKING_TREE_REF, path: 'big2.txt' }),
    ).toEqual({ state: 'too_large' })
    // 修改前的 blob 也超过上限时同样返回 too_large
    writeFileSync(path.join(repoDir, 'big.txt'), 'x'.repeat(1024 * 1024 + 2))
    await git.run(['commit', '-am', 'chore: grow big file'], { cwd: repoDir })
    const bigSha2 = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()
    expect(await service.fileDiff({ projectId: 'p1', sha: bigSha2, path: 'big.txt' })).toEqual({
      state: 'too_large',
    })

    // 1970 年时间戳（0）保持 0，而不是被解析成 NaN
    await git.run(
      ['commit', '--allow-empty', '--date=1970-01-01T00:00:00Z', '-m', 'epoch commit'],
      { cwd: repoDir },
    )
    const epochSha = (await git.run(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout
      .toString('utf8')
      .trim()
    const epochLog = await service.log({ projectId: 'p1', limit: 1 })
    expect(epochLog.commits[0]!.authoredAt).toBe(0)
    expect((await service.commitDetail({ projectId: 'p1', sha: epochSha })).authoredAt).toBe(0)

    // 符号链接指向仓库外时按 InvalidPath 拒绝（Windows 创建符号链接需要额外权限，跳过）
    if (process.platform !== 'win32') {
      writeFileSync(path.join(nonRepoDir, 'outside.txt'), 'outside\n')
      symlinkSync(path.join(nonRepoDir, 'outside.txt'), path.join(repoDir, 'link.txt'))
      await expect(
        service.fileDiff({ projectId: 'p1', sha: GIT_WORKING_TREE_REF, path: 'link.txt' }),
      ).rejects.toMatchObject({ code: GitLogErrorCode.InvalidPath })
      rmSync(path.join(repoDir, 'link.txt'))
    }

    // 没有 origin 远端时详情前缀缺省；无效分支名会作为 git log 失败返回空列表
    await git.run(['remote', 'remove', 'origin'], { cwd: repoDir })
    const noRemote = await service.log({ projectId: 'p1', limit: 2 })
    expect(noRemote.remoteCommitUrlPrefix).toBeUndefined()
    const branchOnly = await service.log({ projectId: 'p1', branch: 'main', limit: 5 })
    expect(branchOnly.commits.length).toBeGreaterThan(0)
    const unknownBranch = await service.log({ projectId: 'p1', branch: 'no-such-branch' })
    expect(unknownBranch.isRepo).toBe(true)
    expect(unknownBranch.commits).toEqual([])
    // detached HEAD 下同样返回空列表，且不携带 currentBranch
    await git.run(['checkout', '--detach'], { cwd: repoDir })
    const detachedFailure = await service.log({ projectId: 'p1', branch: 'no-such-branch' })
    expect(detachedFailure.currentBranch).toBeUndefined()
    expect(detachedFailure.commits).toEqual([])
    await git.run(['checkout', 'main'], { cwd: repoDir })

    // 未提供事件服务时不做会话关联；缺省 git 时返回 Unavailable
    const noEvents = createGitLogService({ git, storage })
    const noEventsLog = await noEvents.log({ projectId: 'p1', limit: 1 })
    expect(noEventsLog.commits[0]!.session).toBeUndefined()
    const noGit = createGitLogService({ storage })
    await expect(noGit.log({ projectId: 'p1' })).rejects.toMatchObject({
      code: GitLogErrorCode.Unavailable,
    })

    // 空白分支名视为不过滤；相对路径会被规范化
    const blankBranch = await service.log({ projectId: 'p1', branch: '   ' })
    expect(blankBranch.isRepo).toBe(true)
    expect(await service.fileDiff({ projectId: 'p1', sha: c1Sha, path: './hello.txt' })).toEqual({
      state: 'ready',
      before: '',
      after: 'line 1\n',
    })

    // Validation errors
    await expect(service.log({ projectId: 'p1', branch: '--evil-flag' })).rejects.toMatchObject({
      code: GitLogErrorCode.InvalidRevision,
    })
    await expect(service.log({ projectId: 'p1', branch: 'main\u0001' })).rejects.toMatchObject({
      code: GitLogErrorCode.InvalidRevision,
    })
    await expect(service.commitDetail({ projectId: 'p1', sha: 'not-a-sha' })).rejects.toMatchObject(
      { code: GitLogErrorCode.InvalidRevision },
    )
    await expect(
      service.commitDetail({ projectId: 'p1', sha: 'f'.repeat(40) }),
    ).rejects.toMatchObject({ code: GitLogErrorCode.Failed })
    await expect(service.fileDiff({ projectId: 'p1', sha: c1Sha, path: '' })).rejects.toMatchObject(
      { code: GitLogErrorCode.InvalidPath },
    )
    await expect(
      service.fileDiff({ projectId: 'p1', sha: c1Sha, path: '.' }),
    ).rejects.toMatchObject({ code: GitLogErrorCode.InvalidPath })
    await expect(
      service.fileDiff({ projectId: 'p1', sha: c1Sha, path: '../escape.txt' }),
    ).rejects.toMatchObject({ code: GitLogErrorCode.InvalidPath })
  }, 20_000)

  it('attributes commits to an unfinished turn and leaves earlier commits unlinked', async () => {
    const repoDir = makeDir('cairn-gitlog-live-turn-')
    const git = createGitRunner({ env: { PATH: process.env['PATH'] ?? '' } })

    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: repoDir })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: repoDir,
      title: 'Live turn',
    })
    const events = createSessionEventService({ storage })
    const service = createGitLogService({ git, storage, events })

    await git.run(['init', '-b', 'main'], { cwd: repoDir })
    await git.run(['config', 'user.name', 'Alice'], { cwd: repoDir })
    await git.run(['config', 'user.email', 'alice@example.com'], { cwd: repoDir })
    writeFileSync(path.join(repoDir, 'old.txt'), 'old\n')
    await git.run(['add', '.'], { cwd: repoDir })
    await git.run(['commit', '-m', 'old commit', '--date=2020-01-01T00:00:00Z'], {
      cwd: repoDir,
    })

    // 只有 turn.started、没有结束事件：窗口从开始一直开到当前时间。
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: Date.now() - 60_000,
        type: 'turn.started',
        payload: {},
      },
    ])
    writeFileSync(path.join(repoDir, 'new.txt'), 'new\n')
    await git.run(['add', '.'], { cwd: repoDir })
    await git.run(['commit', '-m', 'new commit'], { cwd: repoDir })

    const log = await service.log({ projectId: 'p1', limit: 10 })
    const bySubject = new Map(log.commits.map((commit) => [commit.subject, commit]))
    expect(bySubject.get('new commit')?.session).toEqual({ sessionId: 's1', title: 'Live turn' })
    expect(bySubject.get('old commit')?.session).toBeUndefined()
  })

  it('skips empty ref lines and tolerates failed status/log commands', async () => {
    const repoDir = makeDir('cairn-gitlog-stub-')
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Stub', path: repoDir })
    const output = (code: number, stdout: string) => ({
      code,
      stdout: Buffer.from(stdout),
      stderr: '',
    })
    const git: GitRunner = {
      binary: 'git',
      run: async (args) => {
        if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
          return output(0, 'true\n')
        }
        if (args[0] === 'symbolic-ref') return output(0, 'main\n')
        if (args[0] === 'rev-parse' && args[1] === '--verify') {
          return output(0, `${'a'.repeat(40)}\n`)
        }
        if (args[0] === 'for-each-ref') {
          return output(0, `\n${'a'.repeat(40)}\trefs/heads/main\tcommit\t\n`)
        }
        return output(1, '')
      },
    }
    const service = createGitLogService({ git, storage })

    const log = await service.log({ projectId: 'p1' })
    expect(log.isRepo).toBe(true)
    expect(log.currentBranch).toBe('main')
    expect(log.branches).toEqual(['main'])
    expect(log.working.total).toBe(0)
    expect(log.commits).toEqual([])
    expect(log.hasMore).toBe(false)
  })

  it('rejects working-tree diffs reached through a link escaping the repo', async () => {
    const repoDir = makeDir('cairn-gitlog-link-')
    const outsideDir = makeDir('cairn-gitlog-outside-')
    writeFileSync(path.join(outsideDir, 'outside.txt'), 'outside\n')
    // Windows 上目录 junction 不需要管理员权限，realpath 会解析到仓库外。
    symlinkSync(outsideDir, path.join(repoDir, 'linkdir'), 'junction')
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: repoDir })
    const git: GitRunner = {
      binary: 'git',
      run: async () => ({ code: 1, stdout: Buffer.from(''), stderr: '' }),
    }
    const service = createGitLogService({ git, storage })
    await expect(
      service.fileDiff({
        projectId: 'p1',
        sha: GIT_WORKING_TREE_REF,
        path: 'linkdir/outside.txt',
      }),
    ).rejects.toMatchObject({ code: GitLogErrorCode.InvalidPath })
  })

  it('reads worktree session status and diff from the session workspace instead of the project root', async () => {
    const repoDir = makeDir('cairn-gitlog-worktree-repo-')
    const parentDir = makeDir('cairn-gitlog-worktree-parent-')
    const worktreeDir = path.join(parentDir, 'isolated')
    const git = createGitRunner({ env: { PATH: process.env['PATH'] ?? '' } })

    await git.run(['init', '-b', 'main'], { cwd: repoDir })
    await git.run(['config', 'user.name', 'Alice'], { cwd: repoDir })
    await git.run(['config', 'user.email', 'alice@example.com'], { cwd: repoDir })
    writeFileSync(path.join(repoDir, 'tracked.txt'), 'base\n')
    await git.run(['add', 'tracked.txt'], { cwd: repoDir })
    await git.run(['commit', '-m', 'init'], { cwd: repoDir })
    await git.run(['worktree', 'add', '--detach', worktreeDir], { cwd: repoDir })

    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: repoDir })
    storage.sessions.create({
      sessionId: 'wt1',
      projectId: 'p1',
      workspacePath: worktreeDir,
      title: 'Isolated',
    })
    const service = createGitLogService({ git, storage })

    // 项目主目录仍然干净；改动只存在于 worktree 会话工作区。
    const projectStatus = await service.workingStatus({ projectId: 'p1' })
    expect(projectStatus.files).toEqual([])

    writeFileSync(path.join(worktreeDir, 'tracked.txt'), 'changed in worktree\n')

    const worktreeStatus = await service.workingStatus({ projectId: 'p1', sessionId: 'wt1' })
    expect(worktreeStatus.files).toEqual([
      expect.objectContaining({ path: 'tracked.txt', code: 'M' }),
    ])

    const diff = await service.fileDiff({
      projectId: 'p1',
      sessionId: 'wt1',
      sha: GIT_WORKING_TREE_REF,
      path: 'tracked.txt',
    })
    expect(diff).toMatchObject({
      state: 'ready',
      before: 'base\n',
      after: 'changed in worktree\n',
    })

    await expect(
      service.workingStatus({ projectId: 'p1', sessionId: 'missing' }),
    ).rejects.toMatchObject({ code: GitLogErrorCode.SessionNotFound })
  })

  it('rejects worktree git requests for sessions of another project or without a workspace', async () => {
    const repoDir = makeDir('cairn-gitlog-session-guard-')
    const otherDir = makeDir('cairn-gitlog-session-other-')
    const git = createGitRunner({ env: { PATH: process.env['PATH'] ?? '' } })
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: repoDir })
    storage.projects.create({ projectId: 'p2', name: 'Other', path: otherDir })
    storage.sessions.create({
      sessionId: 'wt-other',
      projectId: 'p2',
      workspacePath: repoDir,
      title: 'Other project',
    })
    storage.sessions.create({
      sessionId: 'wt-empty',
      projectId: 'p1',
      workspacePath: '',
      title: 'Empty workspace',
    })
    const service = createGitLogService({ git, storage })

    await expect(
      service.workingStatus({ projectId: 'p1', sessionId: 'wt-other' }),
    ).rejects.toMatchObject({ code: GitLogErrorCode.SessionNotFound })
    await expect(
      service.workingStatus({ projectId: 'p1', sessionId: 'wt-empty' }),
    ).rejects.toMatchObject({ code: GitLogErrorCode.SessionNotFound })
  })
})
