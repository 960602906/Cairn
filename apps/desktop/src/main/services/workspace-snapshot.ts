/**
 * 被回收的会话工作区快照：把工作区当前文件保存到项目影子仓库的独立引用
 * `refs/cairn/worktree-snapshots/<sessionId>`，并把恢复所需的元数据记在影子仓库目录内。
 * `workspaces.cleanup` 只删工作区目录、元数据与子运行检查点，不会删除这里的引用与记录。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createGitRunner, isolatedGitEnv, openShadowRepo, type GitRunner } from '@cairn/checkpoint'
import { WorkspaceError, WorkspaceErrorCode } from './workspace-errors.js'
import { COMMIT, SAFE_ID, isNotFound } from './workspace-paths.js'

export interface WorktreeSnapshotMeta {
  readonly sessionId: string
  readonly workspacePath: string
  readonly baseCommit: string
  readonly mode: 'worktree' | 'export'
  readonly createdAt: number
  readonly commit: string
}

export interface WorktreeSnapshotGitOptions {
  readonly gitBinary?: string
  readonly gitEnv?: Readonly<Record<string, string>>
  readonly env?: Readonly<Record<string, string | undefined>>
}

const SNAPSHOT_DIR = 'cairn-worktree-snapshots'

export const worktreeSnapshotRef = (sessionId: string) =>
  `refs/cairn/worktree-snapshots/${sessionId}`

const snapshotMetaFile = (gitDir: string, sessionId: string) =>
  path.join(gitDir, SNAPSHOT_DIR, `${sessionId}.json`)

function gitFor(gitDir: string, options: WorktreeSnapshotGitOptions = {}): GitRunner {
  return createGitRunner({
    ...(options.gitBinary !== undefined ? { binary: options.gitBinary } : {}),
    env: isolatedGitEnv(
      options.env ?? process.env,
      path.join(gitDir, 'no-global-config'),
      options.gitEnv,
    ),
  })
}

export async function saveWorktreeSnapshot(input: {
  readonly gitDir: string
  readonly workspacePath: string
  readonly sessionId: string
  readonly baseCommit: string
  readonly mode: 'worktree' | 'export'
  readonly createdAt: number
  readonly gitOptions?: WorktreeSnapshotGitOptions
}): Promise<WorktreeSnapshotMeta> {
  if (!SAFE_ID.test(input.sessionId) || !COMMIT.test(input.baseCommit)) {
    throw new WorkspaceError(WorkspaceErrorCode.Failed, 'cannot snapshot workspace', {
      sessionId: input.sessionId,
    })
  }
  const gitOptions = input.gitOptions ?? {}
  const repo = await openShadowRepo({
    gitDir: input.gitDir,
    workTree: input.workspacePath,
    ref: worktreeSnapshotRef(input.sessionId),
    ...(gitOptions.gitBinary !== undefined ? { gitBinary: gitOptions.gitBinary } : {}),
    ...(gitOptions.gitEnv !== undefined ? { gitEnv: gitOptions.gitEnv } : {}),
    ...(gitOptions.env !== undefined ? { env: gitOptions.env } : {}),
  })
  const result = await repo.checkpoint('session worktree snapshot')
  const meta: WorktreeSnapshotMeta = {
    sessionId: input.sessionId,
    workspacePath: input.workspacePath,
    baseCommit: input.baseCommit,
    mode: input.mode,
    createdAt: input.createdAt,
    commit: result.commit,
  }
  const file = snapshotMetaFile(input.gitDir, input.sessionId)
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await fsp.writeFile(temp, JSON.stringify(meta))
  await fsp.rename(temp, file)
  return meta
}

/** 读取快照元数据并核对引用仍存在；不存在或格式不对时返回 undefined。 */
export async function loadWorktreeSnapshot(input: {
  readonly gitDir: string
  readonly sessionId: string
  readonly gitOptions?: WorktreeSnapshotGitOptions
}): Promise<WorktreeSnapshotMeta | undefined> {
  if (!SAFE_ID.test(input.sessionId)) return undefined
  const file = snapshotMetaFile(input.gitDir, input.sessionId)
  let raw: string
  try {
    raw = await fsp.readFile(file, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw error
  }
  let parsed: Partial<WorktreeSnapshotMeta>
  try {
    parsed = JSON.parse(raw) as Partial<WorktreeSnapshotMeta>
  } catch {
    return undefined
  }
  if (
    parsed.sessionId !== input.sessionId ||
    typeof parsed.workspacePath !== 'string' ||
    !path.isAbsolute(parsed.workspacePath) ||
    typeof parsed.baseCommit !== 'string' ||
    !COMMIT.test(parsed.baseCommit) ||
    (parsed.mode !== 'worktree' && parsed.mode !== 'export') ||
    typeof parsed.createdAt !== 'number' ||
    !Number.isFinite(parsed.createdAt) ||
    typeof parsed.commit !== 'string' ||
    !COMMIT.test(parsed.commit)
  ) {
    return undefined
  }
  const git = gitFor(input.gitDir, input.gitOptions)
  const resolved = await git.run(
    [
      '--git-dir',
      input.gitDir,
      'rev-parse',
      '--verify',
      `${worktreeSnapshotRef(input.sessionId)}^{commit}`,
    ],
    { allowFail: true },
  )
  if (resolved.code !== 0) return undefined
  const commit = resolved.stdout.toString('utf8').trim()
  if (!COMMIT.test(commit)) return undefined
  return { ...parsed, commit } as WorktreeSnapshotMeta
}

/** 删除会话对应的快照引用与元数据；会话被彻底删除时调用。 */
export async function deleteWorktreeSnapshot(input: {
  readonly gitDir: string
  readonly sessionId: string
  readonly gitOptions?: WorktreeSnapshotGitOptions
  readonly onError?: (error: unknown) => void
}): Promise<void> {
  if (!SAFE_ID.test(input.sessionId)) return
  try {
    const git = gitFor(input.gitDir, input.gitOptions)
    await git.run(
      ['--git-dir', input.gitDir, 'update-ref', '-d', worktreeSnapshotRef(input.sessionId)],
      {
        allowFail: true,
      },
    )
  } catch (error) {
    input.onError?.(error)
  }
  try {
    await fsp.rm(snapshotMetaFile(input.gitDir, input.sessionId), { force: true })
  } catch (error) {
    input.onError?.(error)
  }
}

/** 找出某个检查点根目录下保存了指定会话快照的项目影子仓库。 */
export async function findSnapshotRepos(
  checkpointsRoot: string,
  sessionId: string,
): Promise<string[]> {
  if (!SAFE_ID.test(sessionId)) return []
  let entries
  try {
    entries = await fsp.readdir(checkpointsRoot, { withFileTypes: true })
  } catch (error) {
    if (isNotFound(error)) return []
    throw error
  }
  const repos: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.git')) continue
    const gitDir = path.join(checkpointsRoot, entry.name)
    try {
      await fsp.lstat(snapshotMetaFile(gitDir, sessionId))
      repos.push(gitDir)
    } catch (error) {
      if (!isNotFound(error)) throw error
    }
  }
  return repos
}
