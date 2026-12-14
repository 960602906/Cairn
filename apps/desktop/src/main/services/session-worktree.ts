/**
 * 会话级独立 worktree 创建（基于项目影子仓库的基线检查点检出）。
 */
import { join } from 'node:path'
import { openShadowRepo } from '@cairn/checkpoint'
import type { Storage } from '@cairn/storage'
import {
  createWorkspaceService,
  type IsolatedWorkspace,
  type WorkspaceService,
  type WorkspaceServiceOptions,
} from './workspace-service.js'

export const keepSessionWorktree =
  (storage: Pick<Storage, 'sessions'>) =>
  (workspace: IsolatedWorkspace): boolean =>
    workspace.runId === workspace.sessionId &&
    storage.sessions.get(workspace.sessionId) !== undefined

export function createSessionWorktreeWiring(options: {
  readonly worktreesRoot: string
  readonly checkpointsRoot: string
  readonly storage: Pick<Storage, 'sessions'>
  readonly checkpoints: {
    create(params: { sessionId: string; workTree?: string }): Promise<{ checkpointId: string }>
  }
  readonly gitOptions?: Pick<WorkspaceServiceOptions, 'gitBinary' | 'gitEnv'>
  readonly onError?: (error: unknown) => void
}) {
  const workspaces = createWorkspaceService({
    root: options.worktreesRoot,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
    shouldKeep: keepSessionWorktree(options.storage),
    ...options.gitOptions,
  })
  return {
    workspaces,
    createCheckpoint: (sessionId: string, workTree?: string) =>
      options.checkpoints.create({ sessionId, ...(workTree ? { workTree } : {}) }),
    createIsolatedWorkspace: (input: {
      readonly sessionId: string
      readonly projectId: string
      readonly projectPath: string
    }) => createSessionIsolatedWorkspace({ ...options, workspaces, ...input }),
  }
}

export async function createSessionIsolatedWorkspace(options: {
  readonly checkpointsRoot: string
  readonly workspaces: Pick<WorkspaceService, 'createIsolated'>
  readonly gitOptions?: Pick<WorkspaceServiceOptions, 'gitBinary' | 'gitEnv'>
  readonly sessionId: string
  readonly projectId: string
  readonly projectPath: string
}): Promise<{ readonly workspacePath: string }> {
  const gitDir = join(options.checkpointsRoot, `${options.projectId}.git`)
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
  const workspace = await options.workspaces.createIsolated({
    projectPath: options.projectPath,
    gitDir,
    baseCommit: checkpoint.commit,
    sessionId: options.sessionId,
    runId: options.sessionId,
  })
  return { workspacePath: workspace.path }
}
