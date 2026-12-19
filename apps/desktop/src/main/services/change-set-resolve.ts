/**
 * 原改动集上的“继续合并 / 应用已解决版本”（跨会话协作跟进）。
 *
 * 会话通过 `read_main_file` 读取冲突文件并在自己的工作区里重新编辑后，用户在原改动集上
 * 触发继续合并：这里在目标文件的短锁内重新读取主目录、确认它仍等于会话读取时的指纹，
 * 再把会话工作区里的最新内容写入主目录。任何一步不满足都拒绝写入并保持冲突。
 */
import fs from 'node:fs/promises'
import {
  ChangeSetConflictResolutions,
  ChangeSetErrorCode,
  ChangeSetFileStatuses,
  EventTypes,
  RpcError,
  SessionMessageKinds,
  type ChangeSetConflictResolution,
  type ChangeSetInfo,
} from '@cairn/protocol'
import type { ChangeSetFileRecord, ChangeSetRecord, Storage } from '@cairn/storage'
import { FileLockError, createPathResolver, withFileLock } from '@cairn/tools'
import { sha256 } from './blob-store.js'
import { ABSENT_HASH, contentHash } from './change-set-merge.js'
import {
  buildConflictReport,
  ConflictReportReasons,
  type ConflictReportTarget,
} from './change-set-conflict-report.js'
import type { ChangeSetConflictState } from './change-set-conflict-state.js'
import type { SessionMessageService } from './session-message-service.js'

type ChangeSetEventType =
  | typeof EventTypes.CHANGESET_APPLIED
  | typeof EventTypes.CHANGESET_CONFLICT
  | typeof EventTypes.CHANGESET_REJECTED

const isNotFound = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export interface ContinueConflictMergeDeps {
  readonly sessionId: string
  readonly record: ChangeSetRecord
  readonly file: ChangeSetFileRecord
  /** 合并目标根目录（主工作区或会话 worktree）。 */
  readonly targetPath: string
  readonly conflicts: ChangeSetConflictState
  readonly checkpoints: {
    create(sessionId: string, workTree?: string): Promise<{ checkpointId: string }>
  }
  readonly isBusy?: (sessionId: string) => boolean
  /** 主目录在会话读取之后又变过：调用方负责发新的冲突报告。 */
  readonly onMainChanged: () => void
  /** 把确认后的内容写入合并目标。 */
  readonly writeResolved: (content: Buffer) => Promise<void>
}

export async function continueConflictMerge(
  deps: ContinueConflictMergeDeps,
): Promise<{ checkpointCommit: string }> {
  const { sessionId, record, file } = deps
  if (deps.isBusy?.(sessionId)) throw new RpcError(ChangeSetErrorCode.Busy, { sessionId })
  const targetResolution = await createPathResolver(deps.targetPath)(file.path)
  if (!targetResolution.ok) {
    throw new RpcError(targetResolution.code, { path: file.path })
  }
  const readHash = deps.conflicts.readHash(sessionId, file.path)
  if (readHash === undefined) {
    throw new RpcError(ChangeSetErrorCode.ConflictNotRead, { path: file.path })
  }
  // 会话必须已经在自己的工作区里重新编辑过这个冲突文件。
  const workspaceResolution = await createPathResolver(record.workspacePath)(file.path)
  if (!workspaceResolution.ok) {
    throw new RpcError(ChangeSetErrorCode.NotResolved, { path: file.path })
  }
  let resolvedContent: Buffer
  try {
    resolvedContent = await fs.readFile(workspaceResolution.path.absolute)
  } catch {
    throw new RpcError(ChangeSetErrorCode.NotResolved, { path: file.path })
  }
  if (sha256(resolvedContent) === (file.contentHash ?? ABSENT_HASH)) {
    throw new RpcError(ChangeSetErrorCode.NotResolved, { path: file.path })
  }
  const absolute = targetResolution.path.absolute
  try {
    let checkpointCommit = record.checkpointCommit
    await withFileLock(absolute, async () => {
      let mainContent: Buffer | undefined
      try {
        mainContent = await fs.readFile(absolute)
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
      const mainHash = contentHash(mainContent)
      if (mainHash !== readHash) {
        deps.conflicts.recordConflict(record.changeSetId, sessionId, file.path, mainHash)
        deps.onMainChanged()
        throw new RpcError(ChangeSetErrorCode.MainChanged, { path: file.path })
      }
      if (checkpointCommit === undefined) {
        checkpointCommit = (await deps.checkpoints.create(sessionId, deps.targetPath)).checkpointId
      }
      await deps.writeResolved(resolvedContent)
    })
    if (checkpointCommit === undefined) {
      throw new Error('checkpoint missing after continue merge')
    }
    return { checkpointCommit }
  } catch (error) {
    if (error instanceof RpcError) throw error
    if (error instanceof FileLockError) {
      throw new RpcError(ChangeSetErrorCode.Failed, { path: file.path, cause: 'locked' })
    }
    throw new RpcError(ChangeSetErrorCode.Failed, {
      path: file.path,
      cause: (error as NodeJS.ErrnoException).code ?? 'unknown',
    })
  }
}

export interface ResolveConflictActionDeps {
  readonly sessionId: string
  readonly changeSetId: string
  readonly resolution: ChangeSetConflictResolution
  readonly record: ChangeSetRecord
  readonly file: ChangeSetFileRecord
  readonly changeSets: Storage['changeSets']
  readonly targetPath: string
  readonly reportTarget: ConflictReportTarget
  readonly conflicts: ChangeSetConflictState
  readonly checkpoints: {
    create(sessionId: string, workTree?: string): Promise<{ checkpointId: string }>
  }
  readonly isBusy?: (sessionId: string) => boolean
  readonly messages?: Pick<SessionMessageService, 'sendSystem'>
  readonly onError?: (error: unknown) => void
  readonly publish: (type: ChangeSetEventType, payload: Record<string, unknown>) => void
  readonly finalize: () => void
  readonly info: () => ChangeSetInfo
  readonly writeContent: (content: Buffer) => Promise<void>
}

/** 处理一个冲突文件（M4-09 扩展）：keep-main / manual / continue；take-child 明确拒绝。 */
export async function resolveConflictAction(
  deps: ResolveConflictActionDeps,
): Promise<{ changeSet: ChangeSetInfo }> {
  const { changeSetId, file, resolution } = deps
  if (resolution === ChangeSetConflictResolutions.TAKE_CHILD) {
    throw new RpcError(ChangeSetErrorCode.UnsupportedResolution, {
      path: file.path,
      resolution,
    })
  }
  if (resolution === ChangeSetConflictResolutions.MANUAL) {
    deps.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.MANUAL)
    deps.publish(EventTypes.CHANGESET_CONFLICT, {
      changeSetId,
      path: file.path,
      resolution: ChangeSetConflictResolutions.MANUAL,
    })
    deps.finalize()
    return { changeSet: deps.info() }
  }
  if (resolution === ChangeSetConflictResolutions.KEEP_MAIN) {
    deps.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.REJECTED)
    deps.publish(EventTypes.CHANGESET_CONFLICT, {
      changeSetId,
      path: file.path,
      resolution: ChangeSetConflictResolutions.KEEP_MAIN,
    })
    deps.finalize()
    return { changeSet: deps.info() }
  }
  if (resolution !== ChangeSetConflictResolutions.CONTINUE) {
    throw new RpcError(ChangeSetErrorCode.UnsupportedResolution, {
      path: file.path,
      resolution,
    })
  }
  if (file.status !== ChangeSetFileStatuses.CONFLICT) {
    throw new RpcError(ChangeSetErrorCode.NotConflict, { changeSetId, path: file.path })
  }
  const result = await continueConflictMerge({
    sessionId: deps.sessionId,
    record: deps.record,
    file,
    targetPath: deps.targetPath,
    conflicts: deps.conflicts,
    checkpoints: deps.checkpoints,
    ...(deps.isBusy ? { isBusy: deps.isBusy } : {}),
    onMainChanged: () => {
      if (!deps.messages) return
      const report = buildConflictReport({
        changeSetId,
        childRunId: deps.record.runId,
        paths: [file.path],
        target: deps.reportTarget,
        reason: ConflictReportReasons.ChangedAgain,
      })
      try {
        deps.messages.sendSystem({
          toSessionId: deps.record.sessionId,
          kind: SessionMessageKinds.REQUEST,
          title: report.title,
          content: report.content,
        })
      } catch (error) {
        deps.onError?.(error)
      }
    },
    writeResolved: deps.writeContent,
  })
  deps.changeSets.setCheckpointCommit(changeSetId, result.checkpointCommit)
  deps.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.ACCEPTED)
  deps.publish(EventTypes.CHANGESET_APPLIED, {
    changeSetId,
    paths: [file.path],
    checkpointCommit: result.checkpointCommit,
  })
  deps.finalize()
  return { changeSet: deps.info() }
}
