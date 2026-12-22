/**
 * 会话级独立 worktree 的创建、自动回收、快照恢复与彻底删除清理。
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openShadowRepo } from '@cairn/checkpoint'
import { RpcError } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import {
  createWorkspaceService,
  WorkspaceError,
  WorkspaceErrorCode,
  type IsolatedWorkspace,
  type WorkspaceService,
  type WorkspaceServiceOptions,
} from './workspace-service.js'
import {
  deleteWorktreeSnapshot,
  findSnapshotRepos,
  loadWorktreeSnapshot,
  saveWorktreeSnapshot,
  type WorktreeSnapshotGitOptions,
} from './workspace-snapshot.js'

export const keepSessionWorktree =
  (storage: Pick<Storage, 'sessions'>) =>
  (workspace: IsolatedWorkspace): boolean =>
    workspace.runId === workspace.sessionId &&
    storage.sessions.get(workspace.sessionId) !== undefined

/** 把隔离工作区错误转成界面能直接展示的 RpcError，避免落到 rpc.internal。 */
export function workspaceErrorToRpcError(error: unknown): unknown {
  if (!(error instanceof WorkspaceError)) return error
  if (error.code === WorkspaceErrorCode.Limit) {
    const code = error.params.reason === 'disk_quota' ? 'workspace.disk_quota' : 'workspace.limit'
    return new RpcError(code, { ...error.params })
  }
  if (error.code === WorkspaceErrorCode.SnapshotMissing) {
    return new RpcError('workspace.snapshot_missing', { ...error.params })
  }
  if (error.code === WorkspaceErrorCode.RestoreFailed) {
    return new RpcError('workspace.restore_failed', { ...error.params })
  }
  if (error.code === WorkspaceErrorCode.Failed) {
    return new RpcError('workspace.failed', { ...error.params })
  }
  return new RpcError('rpc.invalid_params', { ...error.params })
}

export function createSessionWorktreeWiring(options: {
  readonly worktreesRoot: string
  readonly checkpointsRoot: string
  readonly storage: Pick<Storage, 'sessions'>
  readonly checkpoints: {
    create(params: { sessionId: string; workTree?: string }): Promise<{ checkpointId: string }>
  }
  readonly gitOptions?: Pick<WorkspaceServiceOptions, 'gitBinary' | 'gitEnv'>
  readonly maxConcurrent?: number
  readonly maxDiskBytes?: number
  readonly now?: () => number
  readonly isBusy?: (sessionId: string) => boolean
  readonly isLocked?: (sessionId: string) => boolean
  readonly onError?: (error: unknown) => void
}) {
  const gitOptions: WorktreeSnapshotGitOptions | undefined = options.gitOptions
  const rootResolved = resolve(options.worktreesRoot)
  /** 正在从快照恢复的会话：恢复期间不能被回收。 */
  const restoring = new Set<string>()
  const ensuring = new Map<string, Promise<void>>()
  let lifecycle:
    | {
        onWorktreeCreated(input: {
          readonly sessionId: string
          readonly projectId: string
          readonly projectPath: string
          readonly worktreePath: string
        }): Promise<unknown>
        runTeardown(input: {
          readonly projectId: string
          readonly projectPath: string
          readonly worktreePath: string
        }): Promise<void>
        clearSessionState?(sessionId: string): void
      }
    | undefined

  const workspaces = createWorkspaceService({
    root: options.worktreesRoot,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
    ...(options.maxConcurrent === undefined ? {} : { maxConcurrent: options.maxConcurrent }),
    ...(options.maxDiskBytes === undefined ? {} : { maxDiskBytes: options.maxDiskBytes }),
    ...(options.now === undefined ? {} : { now: options.now }),
    shouldKeep: keepSessionWorktree(options.storage),
    reclaimInfo: (workspace) => {
      if (workspace.runId !== workspace.sessionId) return undefined
      if (restoring.has(workspace.sessionId)) return undefined
      const session = options.storage.sessions.get(workspace.sessionId)
      if (!session || session.pinned) return undefined
      if (options.isBusy?.(session.sessionId) || options.isLocked?.(session.sessionId)) {
        return undefined
      }
      return { archived: session.archived, updatedAt: session.updatedAt }
    },
    snapshotWorkspace: async (workspace) => {
      await saveWorktreeSnapshot({
        gitDir: workspace.projectGitDir,
        workspacePath: workspace.path,
        sessionId: workspace.sessionId,
        baseCommit: workspace.baseCommit,
        mode: workspace.mode,
        createdAt: workspace.createdAt,
        ...(gitOptions === undefined ? {} : { gitOptions }),
      })
    },
    onReclaimed: (workspace) => {
      options.storage.sessions.setWorkspaceReclaimed?.(workspace.sessionId, true)
    },
    ...options.gitOptions,
  })

  const restoreNow = async (
    session: NonNullable<ReturnType<Storage['sessions']['get']>>,
    sessionId: string,
  ): Promise<void> => {
    try {
      const gitDir = join(options.checkpointsRoot, `${session.projectId}.git`)
      const snapshot = await loadWorktreeSnapshot({
        gitDir,
        sessionId,
        ...(gitOptions === undefined ? {} : { gitOptions }),
      })
      if (!snapshot) {
        throw new WorkspaceError(WorkspaceErrorCode.SnapshotMissing, 'workspace snapshot missing', {
          sessionId,
        })
      }
      await workspaces.restoreSession({
        projectPath: session.projectPath,
        projectGitDir: gitDir,
        sessionId,
        snapshotCommit: snapshot.commit,
        baseCommit: snapshot.baseCommit,
        createdAt: snapshot.createdAt,
      })
      options.storage.sessions.setWorkspaceReclaimed?.(sessionId, false)
    } catch (error) {
      const mapped = workspaceErrorToRpcError(error)
      if (mapped instanceof RpcError) throw mapped
      throw new RpcError('workspace.restore_failed', { sessionId })
    } finally {
      restoring.delete(sessionId)
    }
  }

  /**
   * 需要恢复时返回 Promise；会话没有独立工作区或工作区还在时同步返回 undefined，
   * 让打开会话的订阅路径在普通会话上保持同步读取与登记。
   */
  const ensureSessionWorkspace = (sessionId: string): Promise<void> | undefined => {
    const pending = ensuring.get(sessionId)
    if (pending) return pending
    const session = options.storage.sessions.get(sessionId)
    if (!session) return undefined
    if (session.workspacePath === session.projectPath) return undefined
    if (resolve(session.workspacePath) !== join(rootResolved, sessionId, sessionId)) {
      return undefined
    }
    const marked = session.workspaceReclaimed === true
    if (!marked && existsSync(session.workspacePath)) return undefined
    restoring.add(sessionId)
    const task = restoreNow(session, sessionId).finally(() => ensuring.delete(sessionId))
    ensuring.set(sessionId, task)
    return task
  }

  return {
    workspaces,
    setLifecycle: (next: typeof lifecycle) => {
      lifecycle = next
    },
    ensureSessionWorkspace,
    deleteSessionWorkspace: async (sessionId: string) => {
      try {
        const session = options.storage.sessions.get(sessionId)
        if (session && session.workspacePath !== session.projectPath) {
          await lifecycle?.runTeardown({
            projectId: session.projectId,
            projectPath: session.projectPath,
            worktreePath: session.workspacePath,
          })
        }
        await workspaces.cleanup(sessionId)
      } finally {
        lifecycle?.clearSessionState?.(sessionId)
        const repos = await findSnapshotRepos(options.checkpointsRoot, sessionId)
        for (const gitDir of repos) {
          await deleteWorktreeSnapshot({
            gitDir,
            sessionId,
            ...(gitOptions === undefined ? {} : { gitOptions }),
            ...(options.onError === undefined ? {} : { onError: options.onError }),
          })
        }
      }
    },
    createCheckpoint: (sessionId: string, workTree?: string) =>
      options.checkpoints.create({ sessionId, ...(workTree ? { workTree } : {}) }),
    createIsolatedWorkspace: async (input: {
      readonly sessionId: string
      readonly projectId: string
      readonly projectPath: string
      readonly baseCommit?: string | undefined
    }) => {
      try {
        const created = await createSessionIsolatedWorkspace({ ...options, workspaces, ...input })
        if (lifecycle) {
          void lifecycle
            .onWorktreeCreated({
              sessionId: input.sessionId,
              projectId: input.projectId,
              projectPath: input.projectPath,
              worktreePath: created.workspacePath,
            })
            .catch((err) => options.onError?.(err))
        }
        return created
      } catch (error) {
        throw workspaceErrorToRpcError(error)
      }
    },
  }
}

export async function createSessionIsolatedWorkspace(options: {
  readonly checkpointsRoot: string
  readonly workspaces: Pick<WorkspaceService, 'createIsolated'>
  readonly gitOptions?: Pick<WorkspaceServiceOptions, 'gitBinary' | 'gitEnv'>
  readonly sessionId: string
  readonly projectId: string
  readonly projectPath: string
  readonly baseCommit?: string | undefined
}): Promise<{ readonly workspacePath: string }> {
  const gitDir = join(options.checkpointsRoot, `${options.projectId}.git`)
  let baseCommit = options.baseCommit
  if (!baseCommit) {
    const repo = await openShadowRepo({
      gitDir,
      workTree: options.projectPath,
      ref: `refs/cairn/sessions/${options.sessionId}`,
      ...(options.gitOptions?.gitBinary === undefined
        ? {}
        : { binary: options.gitOptions.gitBinary }),
      ...(options.gitOptions?.gitEnv === undefined ? {} : { env: options.gitOptions.gitEnv }),
    })
    const checkpoint = await repo.checkpoint('session worktree')
    baseCommit = checkpoint.commit
  }
  const workspace = await options.workspaces.createIsolated({
    projectPath: options.projectPath,
    gitDir,
    baseCommit,
    sessionId: options.sessionId,
    runId: options.sessionId,
  })
  return { workspacePath: workspace.path }
}
