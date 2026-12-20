/**
 * 隔离工作区（M4-08，ADR-0031，多 Agent 协作 §7）：写入类子 Agent 在应用数据目录中的独立副本中工作，
 * 结束后由改动集（M4-09）审阅与合并。
 *
 * - 基线是父工作区在委派时刻的检查点提交（影子仓库，ADR-0008）；优先用
 *   `git worktree add --detach` 从影子仓库检出，失败时从该提交导出文件（`read-tree` +
 *   `checkout-index`），项目本身不需要是 Git 仓库。
 * - 目录：`<worktrees>/<sessionId>/<runId>`；元数据放在同级的 `<runId>.workspace.json`，
 *   子运行自己的影子仓库放在 `<runId>.checkpoints.git`，都不会进入隔离工作区。
 * - `node_modules`、`.venv` 等依赖目录不复制，以只读目录联接（Windows junction）或目录符号链接共享。
 * - 并发上限（默认 15）与磁盘配额（默认 10 GiB）在创建时检查；达到上限时先按调用方给出的
 *   可回收信息与快照钩子回收旧会话工作区，回收失败的工作区仍占用名额。
 * - 清理失败（Windows 文件锁）保留元数据，下次启动 `sweep` 再试。
 * - 路径只在 `<worktrees>` 之内；run id / session id 只接受安全字符，避免 `..` 或绝对路径逃逸。
 */
import type { Dirent } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createGitRunner, isolatedGitEnv, type GitRunner } from '@cairn/checkpoint'
import { WorkspaceError, WorkspaceErrorCode } from './workspace-errors.js'
import {
  CHECKPOINT_SUFFIX,
  COMMIT,
  DEFAULT_DEPENDENCY_DIRS,
  META_SUFFIX,
  SAFE_ID,
  directorySize,
  gitPrefix,
  isInside,
  isNotFound,
  isSafeSharedDirEntry,
  pathExists,
  requireAbsolute,
  requireId,
} from './workspace-paths.js'

export { WorkspaceError, WorkspaceErrorCode, DEFAULT_DEPENDENCY_DIRS }

export type IsolatedWorkspaceMode = 'worktree' | 'export'

export interface IsolatedWorkspaceCheckpoint {
  /** 子运行自己的影子仓库（检查点以隔离目录为根）。 */
  readonly gitDir: string
  readonly ref: string
}

export interface IsolatedWorkspace {
  readonly path: string
  readonly mode: IsolatedWorkspaceMode
  readonly sessionId: string
  readonly runId: string
  readonly baseCommit: string
  readonly createdAt: number
  /** 只读共享的依赖目录（相对隔离工作区，`/` 分隔）。 */
  readonly sharedDirs: readonly string[]
  readonly checkpoint: IsolatedWorkspaceCheckpoint
}

export interface CreateIsolatedWorkspaceInput {
  readonly projectPath: string
  /** 项目影子仓库目录（`<checkpoints>/<projectId>.git`）。 */
  readonly gitDir: string
  readonly baseCommit: string
  readonly sessionId: string
  readonly runId: string
}

/** 回收会话工作区时的排序依据：已归档优先，其次按会话更新时间从旧到新。 */
export interface ReclaimOrder {
  readonly archived: boolean
  readonly updatedAt: number
}

export interface RestoreSessionWorkspaceInput {
  readonly projectPath: string
  readonly projectGitDir: string
  readonly sessionId: string
  readonly snapshotCommit: string
  readonly baseCommit: string
  readonly createdAt?: number
}

export interface WorkspaceServiceOptions {
  /** `<appData>/Cairn/worktrees`。 */
  readonly root: string
  readonly gitBinary?: string
  /** 随包 MinGit 的受控环境变量（M5-03）。 */
  readonly gitEnv?: Readonly<Record<string, string>>
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 同时存在的隔离工作区上限，默认 15。 */
  readonly maxConcurrent?: number
  /** 隔离工作区的总磁盘上限，默认 10 GiB。 */
  readonly maxDiskBytes?: number
  /** 不复制、改为只读共享的依赖目录，默认 `node_modules` 与 `.venv`。 */
  readonly dependencyDirs?: readonly string[]
  /** 测试用：替换 Git 调用；参数是导出回退时使用的索引文件。 */
  readonly git?: (indexFile?: string) => GitRunner
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
  /** 启动清扫时保留仍归属活跃会话的隔离工作区；返回 true 时不清理。 */
  readonly shouldKeep?: (workspace: IsolatedWorkspace) => boolean
  /** 能否回收这个隔离工作区；返回排序信息，undefined 表示不可回收。 */
  readonly reclaimInfo?: (workspace: IsolatedWorkspaceInfo) => ReclaimOrder | undefined
  /** 回收前保存快照；失败时跳过这个工作区，不删除它。 */
  readonly snapshotWorkspace?: (workspace: IsolatedWorkspaceInfo) => Promise<void>
  /** 工作区回收成功后记录状态。 */
  readonly onReclaimed?: (workspace: IsolatedWorkspaceInfo) => void | Promise<void>
}

export interface WorkspaceService {
  createIsolated(input: CreateIsolatedWorkspaceInput): Promise<IsolatedWorkspace>
  cleanup(runId: string): Promise<boolean>
  list(): Promise<IsolatedWorkspace[]>
  /** 按子运行 id 找隔离工作区（M4-09：改动集按基线与隔离目录计算）。找不到时为 undefined。 */
  get(runId: string): Promise<IsolatedWorkspaceInfo | undefined>
  /** 从快照恢复被回收的会话工作区到原路径，并重新登记元数据。 */
  restoreSession(input: RestoreSessionWorkspaceInput): Promise<IsolatedWorkspace>
  /** 启动时清扫上次留下的工作区（包括没有元数据的目录）。 */
  sweep(): Promise<number>
}

/** 隔离工作区加上它的影子仓库（M4-09：改动集需要按基线提交读出基线文件）。 */
export interface IsolatedWorkspaceInfo extends IsolatedWorkspace {
  /** 基线提交所在的影子仓库。 */
  readonly projectGitDir: string
}

interface WorkspaceMeta extends IsolatedWorkspace {
  /** 项目影子仓库：`git worktree remove` 与 `prune` 用它。 */
  readonly projectGitDir: string
}

export const DEFAULT_MAX_CONCURRENT = 15
const DEFAULT_MAX_DISK_BYTES = 10 * 1024 * 1024 * 1024

export function createWorkspaceService(options: WorkspaceServiceOptions): WorkspaceService {
  const root = requireAbsolute(options.root, 'root')
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT
  const maxDiskBytes = options.maxDiskBytes ?? DEFAULT_MAX_DISK_BYTES
  const dependencyDirs = options.dependencyDirs ?? DEFAULT_DEPENDENCY_DIRS
  const now = options.now ?? Date.now
  const onError = (error: unknown) => options.onError?.(error)
  const baseEnv = isolatedGitEnv(
    options.env ?? process.env,
    path.join(root, 'no-global-config'),
    options.gitEnv,
  )
  const runnerFor = (indexFile?: string): GitRunner =>
    options.git
      ? options.git(indexFile)
      : createGitRunner({
          ...(options.gitBinary !== undefined ? { binary: options.gitBinary } : {}),
          env: indexFile === undefined ? baseEnv : { ...baseEnv, GIT_INDEX_FILE: indexFile },
        })
  const git = runnerFor()
  /** 已创建、尚未清理的工作区。 */
  const live = new Map<string, WorkspaceMeta>()
  const sizes = new Map<string, number>()
  const creating = new Set<string>()

  /** 容量检查、回收与元数据写入串行执行：并发创建不会重复回收或突破上限。 */
  let capacityTail: Promise<void> = Promise.resolve()
  const withCapacityLock = async <T>(task: () => Promise<T>): Promise<T> => {
    const previous = capacityTail
    let release!: () => void
    capacityTail = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      return await task()
    } finally {
      release()
    }
  }

  const metaFile = (sessionId: string, runId: string) =>
    path.join(root, sessionId, `${runId}${META_SUFFIX}`)

  const parseMeta = (raw: string, file: string): WorkspaceMeta | undefined => {
    try {
      const parsed = JSON.parse(raw) as Partial<WorkspaceMeta>
      if (
        typeof parsed.path !== 'string' ||
        typeof parsed.mode !== 'string' ||
        (parsed.mode !== 'worktree' && parsed.mode !== 'export') ||
        typeof parsed.sessionId !== 'string' ||
        typeof parsed.runId !== 'string' ||
        typeof parsed.baseCommit !== 'string' ||
        typeof parsed.createdAt !== 'number' ||
        typeof parsed.projectGitDir !== 'string' ||
        !Array.isArray(parsed.sharedDirs) ||
        parsed.sharedDirs.some((dir) => typeof dir !== 'string') ||
        typeof parsed.checkpoint !== 'object' ||
        parsed.checkpoint === null ||
        typeof parsed.checkpoint.gitDir !== 'string' ||
        typeof parsed.checkpoint.ref !== 'string'
      ) {
        return undefined
      }
      if (
        !SAFE_ID.test(parsed.sessionId) ||
        !SAFE_ID.test(parsed.runId) ||
        !COMMIT.test(parsed.baseCommit) ||
        !Number.isFinite(parsed.createdAt) ||
        !path.isAbsolute(parsed.path) ||
        !path.isAbsolute(parsed.checkpoint.gitDir) ||
        !path.isAbsolute(parsed.projectGitDir) ||
        path.resolve(parsed.path) !== path.join(root, parsed.sessionId, parsed.runId) ||
        path.resolve(parsed.checkpoint.gitDir) !==
          path.join(root, parsed.sessionId, `${parsed.runId}${CHECKPOINT_SUFFIX}`) ||
        parsed.checkpoint.ref !== `refs/cairn/worktrees/${parsed.runId}` ||
        !parsed.sharedDirs.every(isSafeSharedDirEntry)
      ) {
        return undefined
      }
      return {
        path: path.join(root, parsed.sessionId, parsed.runId),
        mode: parsed.mode,
        sessionId: parsed.sessionId,
        runId: parsed.runId,
        baseCommit: parsed.baseCommit,
        createdAt: parsed.createdAt,
        sharedDirs: parsed.sharedDirs as string[],
        checkpoint: {
          gitDir: path.join(root, parsed.sessionId, `${parsed.runId}${CHECKPOINT_SUFFIX}`),
          ref: parsed.checkpoint.ref,
        },
        projectGitDir: path.resolve(parsed.projectGitDir),
      }
    } catch {
      onError(new WorkspaceError(WorkspaceErrorCode.Failed, `invalid workspace metadata: ${file}`))
      return undefined
    }
  }

  const readMeta = async (file: string): Promise<WorkspaceMeta | undefined> => {
    try {
      return parseMeta(await fsp.readFile(file, 'utf8'), file)
    } catch (error) {
      if (isNotFound(error)) return undefined
      onError(error)
      return undefined
    }
  }

  const findMeta = async (runId: string): Promise<WorkspaceMeta | undefined> => {
    const known = live.get(runId)
    if (known) return known
    let sessions: Dirent[]
    try {
      sessions = await fsp.readdir(root, { withFileTypes: true })
    } catch (error) {
      if (isNotFound(error)) return undefined
      throw error
    }
    for (const session of sessions) {
      if (!session.isDirectory() || !SAFE_ID.test(session.name)) continue
      const meta = await readMeta(metaFile(session.name, runId))
      if (meta) {
        live.set(runId, meta)
        return meta
      }
    }
    return undefined
  }

  const allMeta = async (): Promise<WorkspaceMeta[]> => {
    let sessions: Dirent[]
    try {
      sessions = await fsp.readdir(root, { withFileTypes: true })
    } catch (error) {
      if (isNotFound(error)) return []
      throw error
    }
    const out: WorkspaceMeta[] = []
    for (const session of sessions) {
      if (!session.isDirectory() || !SAFE_ID.test(session.name)) continue
      let entries: Dirent[]
      try {
        entries = await fsp.readdir(path.join(root, session.name), { withFileTypes: true })
      } catch (error) {
        if (isNotFound(error)) continue
        throw error
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(META_SUFFIX)) continue
        const meta = await readMeta(path.join(root, session.name, entry.name))
        if (meta) {
          live.set(meta.runId, meta)
          out.push(meta)
        }
      }
    }
    return out.sort((a, b) => a.createdAt - b.createdAt)
  }

  const totalSize = () => [...sizes.values()].reduce((sum, size) => sum + size, 0)

  /** 补齐磁盘上已有工作区的大小缓存（只算一次，之后由 sizes 维护）。 */
  const ensureSizes = async (metas: WorkspaceMeta[]): Promise<number> => {
    for (const meta of metas) {
      if (sizes.has(meta.runId)) continue
      let size = 0
      try {
        size = await directorySize(meta.path)
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
      sizes.set(meta.runId, size)
    }
    return totalSize()
  }

  const removePath = async (target: string) => {
    await fsp.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }

  /** 从影子提交导出文件；导出式工作区没有 Git 索引，M4-09 用内容比较生成改动集。 */
  const exportCommit = async (
    gitDir: string,
    commit: string,
    target: string,
    sessionDir: string,
    runId: string,
    projectPath: string,
  ) => {
    const indexFile = path.join(sessionDir, `${runId}.export-index`)
    const runner = runnerFor(indexFile)
    await removePath(indexFile)
    try {
      await runner.run(['--git-dir', gitDir, 'read-tree', commit], { cwd: projectPath })
      await fsp.mkdir(target, { recursive: true })
      await runner.run(
        [
          '--git-dir',
          gitDir,
          '--work-tree',
          target,
          'checkout-index',
          '-a',
          '-f',
          `--prefix=${gitPrefix(target)}`,
        ],
        { cwd: projectPath },
      )
    } finally {
      await removePath(indexFile)
    }
  }

  /** 依赖目录以只读目录联接 / 符号链接共享，不复制。失败只记录，不影响工作区创建。 */
  const linkDependencies = async (projectPath: string, target: string): Promise<string[]> => {
    const linked: string[] = []
    for (const dir of dependencyDirs) {
      const source = path.join(projectPath, dir)
      const destination = path.join(target, dir)
      try {
        const stat = await fsp.lstat(source)
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue
        if (await pathExists(destination)) continue
        await fsp.mkdir(path.dirname(destination), { recursive: true })
        await fsp.symlink(source, destination, process.platform === 'win32' ? 'junction' : 'dir')
        linked.push(dir.split(path.sep).join('/'))
      } catch (error) {
        onError(error)
      }
    }
    return linked
  }

  const cleanupNow = async (runId: string): Promise<boolean> => {
    if (!SAFE_ID.test(runId)) return false
    const meta = await findMeta(runId)
    if (!meta) return false
    let cleaned = true
    if (meta.mode === 'worktree') {
      try {
        await git.run(
          ['--git-dir', meta.projectGitDir, 'worktree', 'remove', '--force', meta.path],
          { cwd: meta.path },
        )
      } catch (error) {
        // 目录可能已经被手动删除，或 Windows 上有文件锁；下面仍尝试直接删除。
        onError(error)
      }
    }
    try {
      await removePath(meta.path)
    } catch (error) {
      onError(error)
      cleaned = false
    }
    try {
      await removePath(meta.checkpoint.gitDir)
    } catch (error) {
      onError(error)
      cleaned = false
    }
    if (meta.mode === 'worktree') {
      try {
        await git.run(['--git-dir', meta.projectGitDir, 'worktree', 'prune'], {
          cwd: meta.projectGitDir,
        })
      } catch (error) {
        onError(error)
      }
    }
    if (cleaned) {
      try {
        await removePath(metaFile(meta.sessionId, meta.runId))
      } catch (error) {
        onError(error)
        cleaned = false
      }
    }
    if (cleaned) {
      live.delete(runId)
      sizes.delete(runId)
    }
    return cleaned
  }

  const cleanup = (runId: string): Promise<boolean> => withCapacityLock(() => cleanupNow(runId))

  const activeCount = (metas: WorkspaceMeta[]): number =>
    metas.reduce((sum, meta) => sum + (creating.has(meta.runId) ? 0 : 1), 0) + creating.size

  const candidateOf = (meta: WorkspaceMeta): ReclaimOrder | undefined => {
    if (!options.reclaimInfo) return undefined
    try {
      return options.reclaimInfo(meta)
    } catch (error) {
      onError(error)
      return undefined
    }
  }

  /**
   * 按顺序回收一个可回收的会话工作区：先已归档，再按会话 updatedAt 从旧到新。
   * 快照失败或删除失败（Windows 文件锁）时继续尝试下一个；成功时从 metas 中移除。
   */
  const reclaimOne = async (metas: WorkspaceMeta[]): Promise<WorkspaceMeta | undefined> => {
    if (!options.snapshotWorkspace) return undefined
    const candidates = metas
      .map((meta) => ({ meta, order: candidateOf(meta) }))
      .filter(
        (item): item is { meta: WorkspaceMeta; order: ReclaimOrder } => item.order !== undefined,
      )
      .sort(
        (a, b) =>
          Number(b.order.archived) - Number(a.order.archived) ||
          a.order.updatedAt - b.order.updatedAt ||
          a.meta.runId.localeCompare(b.meta.runId),
      )
    for (const { meta } of candidates) {
      if (candidateOf(meta) === undefined) continue
      try {
        await options.snapshotWorkspace(meta)
      } catch (error) {
        onError(error)
        continue
      }
      // 快照期间会话可能开始运行或被置顶/加锁：删除前再确认一次。
      if (candidateOf(meta) === undefined) continue
      const cleaned = await cleanupNow(meta.runId)
      if (!cleaned) continue
      const index = metas.indexOf(meta)
      if (index >= 0) metas.splice(index, 1)
      try {
        await options.onReclaimed?.(meta)
      } catch (error) {
        onError(error)
      }
      return meta
    }
    return undefined
  }

  const materialize = async (input: {
    readonly projectPath: string
    readonly gitDir: string
    readonly baseCommit: string
    readonly sessionId: string
    readonly runId: string
  }): Promise<WorkspaceMeta> => {
    const sessionDir = path.join(root, input.sessionId)
    await fsp.mkdir(sessionDir, { recursive: true })
    const target = path.join(sessionDir, input.runId)
    await removePath(target)
    let mode: IsolatedWorkspaceMode = 'worktree'
    try {
      await git.run(
        ['--git-dir', input.gitDir, 'worktree', 'add', '--detach', target, input.baseCommit],
        { cwd: input.projectPath },
      )
    } catch (error) {
      onError(error)
      await removePath(target)
      mode = 'export'
      try {
        await exportCommit(
          input.gitDir,
          input.baseCommit,
          target,
          sessionDir,
          input.runId,
          input.projectPath,
        )
      } catch (exportError) {
        await removePath(target)
        throw new WorkspaceError(
          WorkspaceErrorCode.Failed,
          'cannot create isolated workspace',
          { runId: input.runId },
          { cause: exportError },
        )
      }
    }
    const sharedDirs = await linkDependencies(input.projectPath, target)
    const meta: WorkspaceMeta = {
      path: target,
      mode,
      sessionId: input.sessionId,
      runId: input.runId,
      baseCommit: input.baseCommit,
      createdAt: now(),
      sharedDirs,
      checkpoint: {
        gitDir: path.join(sessionDir, `${input.runId}${CHECKPOINT_SUFFIX}`),
        ref: `refs/cairn/worktrees/${input.runId}`,
      },
      projectGitDir: input.gitDir,
    }
    await fsp.writeFile(metaFile(input.sessionId, input.runId), JSON.stringify(meta))
    live.set(input.runId, meta)
    return meta
  }

  const restoreSession = (input: RestoreSessionWorkspaceInput): Promise<IsolatedWorkspace> =>
    withCapacityLock(async () => {
      const projectPath = requireAbsolute(input.projectPath, 'projectPath')
      const projectGitDir = requireAbsolute(input.projectGitDir, 'projectGitDir')
      const sessionId = requireId(input.sessionId, 'sessionId')
      if (!COMMIT.test(input.snapshotCommit)) {
        throw new WorkspaceError(WorkspaceErrorCode.Invalid, 'invalid snapshot commit', {
          field: 'snapshotCommit',
        })
      }
      if (!COMMIT.test(input.baseCommit)) {
        throw new WorkspaceError(WorkspaceErrorCode.Invalid, 'invalid base commit', {
          field: 'baseCommit',
        })
      }
      const existing = await findMeta(sessionId)
      if (
        existing &&
        existing.sessionId === sessionId &&
        existing.runId === sessionId &&
        (await pathExists(existing.path))
      ) {
        return existing
      }
      const sessionDir = path.join(root, sessionId)
      const target = path.join(sessionDir, sessionId)
      await fsp.mkdir(sessionDir, { recursive: true })
      await removePath(target)
      let mode: IsolatedWorkspaceMode = 'worktree'
      try {
        await git.run(
          ['--git-dir', projectGitDir, 'worktree', 'add', '--detach', target, input.snapshotCommit],
          { cwd: projectPath },
        )
      } catch (error) {
        onError(error)
        await removePath(target)
        mode = 'export'
        try {
          await exportCommit(
            projectGitDir,
            input.snapshotCommit,
            target,
            sessionDir,
            sessionId,
            projectPath,
          )
        } catch (exportError) {
          await removePath(target)
          try {
            await git.run(['--git-dir', projectGitDir, 'worktree', 'prune'], {
              cwd: projectGitDir,
            })
          } catch {
            // 忽略 prune 失败。
          }
          throw new WorkspaceError(
            WorkspaceErrorCode.RestoreFailed,
            'cannot restore session workspace',
            { sessionId },
            { cause: exportError },
          )
        }
      }
      try {
        const sharedDirs = await linkDependencies(projectPath, target)
        const meta: WorkspaceMeta = {
          path: target,
          mode,
          sessionId,
          runId: sessionId,
          baseCommit: input.baseCommit,
          createdAt: input.createdAt ?? now(),
          sharedDirs,
          checkpoint: {
            gitDir: path.join(sessionDir, `${sessionId}${CHECKPOINT_SUFFIX}`),
            ref: `refs/cairn/worktrees/${sessionId}`,
          },
          projectGitDir,
        }
        await fsp.writeFile(metaFile(sessionId, sessionId), JSON.stringify(meta))
        live.set(sessionId, meta)
        sizes.set(sessionId, await directorySize(target))
        return meta
      } catch (error) {
        await removePath(target)
        if (mode === 'worktree') {
          try {
            await git.run(['--git-dir', projectGitDir, 'worktree', 'prune'], {
              cwd: projectGitDir,
            })
          } catch {
            // 忽略 prune 失败。
          }
        }
        throw new WorkspaceError(
          WorkspaceErrorCode.RestoreFailed,
          'cannot restore session workspace',
          { sessionId },
          { cause: error },
        )
      }
    })

  return {
    async createIsolated(input) {
      const projectPath = requireAbsolute(input.projectPath, 'projectPath')
      const gitDir = requireAbsolute(input.gitDir, 'gitDir')
      const sessionId = requireId(input.sessionId, 'sessionId')
      const runId = requireId(input.runId, 'runId')
      if (!COMMIT.test(input.baseCommit)) {
        throw new WorkspaceError(WorkspaceErrorCode.Invalid, 'invalid base commit', {
          field: 'baseCommit',
        })
      }
      for (;;) {
        await withCapacityLock(async () => {
          if (live.has(runId) || creating.has(runId) || (await findMeta(runId))) {
            throw new WorkspaceError(WorkspaceErrorCode.Invalid, 'workspace already exists', {
              runId,
            })
          }
          const metas = (await allMeta()).filter(
            (meta) => meta.runId !== runId && !creating.has(meta.runId),
          )
          let count = activeCount(metas)
          while (count >= maxConcurrent) {
            if (!(await reclaimOne(metas))) {
              throw new WorkspaceError(WorkspaceErrorCode.Limit, 'too many isolated workspaces', {
                maxConcurrent,
                reason: 'limit',
              })
            }
            count = activeCount(metas)
          }
          let disk = await ensureSizes(metas)
          while (disk >= maxDiskBytes) {
            if (!(await reclaimOne(metas))) {
              throw new WorkspaceError(WorkspaceErrorCode.Limit, 'workspace disk quota exceeded', {
                maxDiskBytes,
                reason: 'disk_quota',
              })
            }
            disk = await ensureSizes(metas)
          }
          creating.add(runId)
        })
        try {
          const meta = await materialize({
            projectPath,
            gitDir,
            baseCommit: input.baseCommit,
            sessionId,
            runId,
          })
          const size = await directorySize(meta.path)
          let retry = false
          await withCapacityLock(async () => {
            if (totalSize() + size > maxDiskBytes) {
              if (!(await cleanupNow(runId))) {
                throw new WorkspaceError(
                  WorkspaceErrorCode.Limit,
                  'workspace disk quota exceeded',
                  { maxDiskBytes, reason: 'disk_quota' },
                )
              }
              const metas = (await allMeta()).filter(
                (item) => item.runId !== runId && !creating.has(item.runId),
              )
              let disk = await ensureSizes(metas)
              while (disk + size > maxDiskBytes) {
                if (!(await reclaimOne(metas))) {
                  throw new WorkspaceError(
                    WorkspaceErrorCode.Limit,
                    'workspace disk quota exceeded',
                    { maxDiskBytes, reason: 'disk_quota' },
                  )
                }
                disk = await ensureSizes(metas)
              }
              retry = true
            } else {
              sizes.set(runId, size)
            }
          })
          if (retry) {
            creating.delete(runId)
            continue
          }
          return meta
        } finally {
          creating.delete(runId)
        }
      }
    },

    cleanup,

    async get(runId) {
      const meta = await findMeta(runId)
      return meta && { ...meta, projectGitDir: meta.projectGitDir }
    },

    async list() {
      return allMeta()
    },

    restoreSession,

    async sweep() {
      let cleaned = 0
      const kept = new Set<string>()
      for (const meta of await allMeta()) {
        if (options.shouldKeep?.(meta)) {
          kept.add(path.resolve(meta.path))
          kept.add(path.resolve(meta.checkpoint.gitDir))
          continue
        }
        if (await cleanupNow(meta.runId)) cleaned += 1
      }
      let sessions: Dirent[]
      try {
        sessions = await fsp.readdir(root, { withFileTypes: true })
      } catch (error) {
        if (isNotFound(error)) return cleaned
        throw error
      }
      const known = new Set<string>(kept)
      for (const meta of live.values()) {
        known.add(path.resolve(meta.path))
        known.add(path.resolve(meta.checkpoint.gitDir))
      }
      for (const session of sessions) {
        if (!session.isDirectory() || !SAFE_ID.test(session.name)) continue
        const sessionDir = path.join(root, session.name)
        let entries: Dirent[]
        try {
          entries = await fsp.readdir(sessionDir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries) {
          if (!entry.isDirectory()) continue
          const target = path.resolve(path.join(sessionDir, entry.name))
          if (known.has(target) || !isInside(root, target)) continue
          try {
            await removePath(target)
            cleaned += 1
          } catch (error) {
            onError(error)
          }
        }
      }
      return cleaned
    },
  }
}
