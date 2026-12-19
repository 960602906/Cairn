import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGitRunner, type GitRunner } from '@cairn/checkpoint'
import { createMemoryStorage } from '@cairn/storage'
import { createGitLogService } from './git-log-service.js'
import {
  collectNumstatInto,
  parsePorcelainEntries,
  readWorkingTreeStatus,
  type NumstatEntry,
} from './git-worktree-status.js'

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

describe('git-worktree-status', () => {
  it('parses porcelain v1 status codes, renames, copies, and unmerged entries', () => {
    const raw = [
      'M  src/staged.ts',
      ' M src/unstaged.ts',
      'MM src/both.ts',
      'A  src/added.ts',
      ' D src/deleted.ts',
      'R  src/new-name.ts',
      'src/old-name.ts',
      'C  src/copied.ts',
      'src/source.ts',
      'UU src/conflict.ts',
      '?? src/untracked.ts',
      '!! dist/ignored.js',
      '',
    ].join('\0')

    const parsed = parsePorcelainEntries(raw)
    expect(parsed.summary).toEqual({
      staged: 6,
      unstaged: 4,
      untracked: 1,
      total: 9,
    })
    expect(parsed.entries.find((e) => e.path === 'src/new-name.ts')?.oldPath).toBe(
      'src/old-name.ts',
    )
    expect(parsed.entries.find((e) => e.path === 'src/copied.ts')?.oldPath).toBe('src/source.ts')
  })

  it('accumulates numstat entries including renames and binary flags', () => {
    const map = new Map<string, NumstatEntry>()
    collectNumstatInto('3\t1\tsrc/both.ts\0\0\t\0', map, true)
    collectNumstatInto(
      ['2\t4\tsrc/both.ts', '-\t-\tbin.png', '1\t0\t', 'old.ts', 'new.ts', ''].join('\0'),
      map,
      true,
    )
    collectNumstatInto('-\t-\tsrc/both.ts\0badline\0', map, true)

    expect(map.get('src/both.ts')).toEqual({ added: 0, removed: 0, binary: true })
    expect(map.get('bin.png')).toEqual({ added: 0, removed: 0, binary: true })
    expect(map.get('new.ts')).toEqual({ added: 1, removed: 0, binary: false })
  })

  it('reads workingStatus on real git repositories across clean, dirty, unborn, and non-repo states', async () => {
    const repoDir = makeDir('cairn-wt-repo-')
    const plainDir = makeDir('cairn-wt-plain-')
    const outsideDir = makeDir('cairn-wt-outside-')
    const git = createGitRunner({ env: { PATH: process.env['PATH'] ?? '' } })

    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: repoDir })
    storage.projects.create({ projectId: 'p2', name: 'Plain', path: plainDir })
    const service = createGitLogService({ git, storage })

    const nonRepo = await service.workingStatus({ projectId: 'p2' })
    expect(nonRepo).toEqual({
      isRepo: false,
      working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
      files: [],
    })

    // 空仓库尚未有首个提交
    await git.run(['init', '-b', 'main'], { cwd: repoDir })
    await git.run(['config', 'user.name', 'Alice'], { cwd: repoDir })
    await git.run(['config', 'user.email', 'alice@example.com'], { cwd: repoDir })

    const cleanEmpty = await service.workingStatus({ projectId: 'p1' })
    expect(cleanEmpty).toEqual({
      isRepo: true,
      currentBranch: 'main',
      working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
      files: [],
    })

    mkdirSync(path.join(repoDir, 'src', 'nested'), { recursive: true })
    writeFileSync(path.join(repoDir, 'src', 'nested', 'hello.ts'), 'export const a = 1\n')
    writeFileSync(path.join(repoDir, 'empty.txt'), '')
    writeFileSync(path.join(repoDir, 'no-newline.txt'), 'line1\nline2')
    writeFileSync(path.join(repoDir, 'raw.bin'), Buffer.from([0x00, 0x01, 0x02]))
    await git.run(['add', 'src/nested/hello.ts'], { cwd: repoDir })
    writeFileSync(
      path.join(repoDir, 'src', 'nested', 'hello.ts'),
      'export const a = 1\nexport const b = 2\n',
    )

    const unbornDirty = await service.workingStatus({ projectId: 'p1' })
    expect(unbornDirty.isRepo).toBe(true)
    expect(unbornDirty.currentBranch).toBe('main')
    const hello = unbornDirty.files.find((f) => f.path === 'src/nested/hello.ts')
    expect(hello).toMatchObject({
      code: 'A',
      kind: 'create',
      staged: true,
      unstaged: true,
      untracked: false,
      added: 2,
      removed: 0,
    })
    expect(unbornDirty.files.find((f) => f.path === 'empty.txt')).toMatchObject({
      code: '?',
      untracked: true,
      added: 0,
    })
    expect(unbornDirty.files.find((f) => f.path === 'no-newline.txt')).toMatchObject({
      code: '?',
      untracked: true,
      added: 2,
    })
    expect(unbornDirty.files.find((f) => f.path === 'raw.bin')).toMatchObject({
      code: '?',
      untracked: true,
      binary: true,
    })

    // 指向仓库外的未跟踪符号链接不会泄露仓库外行数
    if (process.platform !== 'win32') {
      writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret1\nsecret2\n')
      symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(repoDir, 'escape-link.txt'))
      const withSymlink = await service.workingStatus({ projectId: 'p1' })
      expect(withSymlink.files.find((f) => f.path === 'escape-link.txt')?.added).toBe(0)
      rmSync(path.join(repoDir, 'escape-link.txt'))
    }

    // 提交后测试常规有 HEAD 的修改、删除、重命名
    await git.run(['add', '.'], { cwd: repoDir })
    await git.run(['commit', '-m', 'init'], { cwd: repoDir })

    writeFileSync(path.join(repoDir, 'no-newline.txt'), 'line1\nchanged\nline3\n')
    rmSync(path.join(repoDir, 'empty.txt'))
    await git.run(['mv', 'src/nested/hello.ts', 'src/nested/renamed.ts'], { cwd: repoDir })

    const headDirty = await service.workingStatus({ projectId: 'p1' })
    expect(headDirty.files.find((f) => f.path === 'no-newline.txt')).toMatchObject({
      code: 'M',
      staged: false,
      unstaged: true,
    })
    expect(headDirty.files.find((f) => f.path === 'empty.txt')).toMatchObject({
      code: 'D',
      kind: 'delete',
    })
    expect(headDirty.files.find((f) => f.path === 'src/nested/renamed.ts')).toMatchObject({
      code: 'R',
      oldPath: 'src/nested/hello.ts',
      staged: true,
    })
  })

  it('handles copy and conflict codes via stubbed git runner', async () => {
    const repoDir = makeDir('cairn-wt-stub-')
    const out = (code: number, stdout: string) => ({
      code,
      stdout: Buffer.from(stdout),
      stderr: '',
    })
    const git: GitRunner = {
      binary: 'git',
      run: async (args) => {
        if (args[0] === 'status') {
          return out(0, 'C  copy.ts\0orig.ts\0UU conflict.ts\0?? vanished.txt\0?? ../outside.txt\0')
        }
        if (args[0] === 'symbolic-ref') return out(1, '')
        return out(1, '')
      },
    }
    const res = await readWorkingTreeStatus(git, repoDir)
    expect(res.currentBranch).toBeUndefined()
    expect(res.files.slice(0, 2)).toEqual([
      {
        path: 'copy.ts',
        oldPath: 'orig.ts',
        kind: 'create',
        code: 'C',
        staged: true,
        unstaged: false,
        untracked: false,
        added: 0,
        removed: 0,
      },
      {
        path: 'conflict.ts',
        kind: 'modify',
        code: 'U',
        staged: true,
        unstaged: true,
        untracked: false,
        added: 0,
        removed: 0,
      },
    ])
  })
})
