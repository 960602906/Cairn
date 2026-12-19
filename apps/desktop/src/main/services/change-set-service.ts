/**
 * 改动集（M4-09，ADR-0031，多 Agent 协作 §7.3）：把隔离工作区里的改动变成可审阅、可接受、可拒绝、
 * 可回退的改动集。
 *
 * - **生成**（宿主经 `host.changeset.create`）：子运行结束后，以隔离工作区创建时的基线提交为准，
 *   与隔离目录的实际内容比较，得到文件级的 added / modified / removed。文本文件用 jsdiff 生成
 *   unified diff 与增删行数；二进制与超过上限的文件只记录元数据（`binary` / `large`），没有 patch。
 *   基线内容与子运行版本都写入 blob 存储，因此隔离工作区清理之后仍能合并。
 * - **合并**（`changeset.apply`）：先为主工作区建检查点（原因 `before_merge`），恢复它即可回退；
 *   主工作区在基线之后改过同一路径时标记冲突，不写入。`paths` 可以只合并部分文件（按文件接受）。
 * - **冲突**（`changeset.resolveConflict`）：保留主工作区、采用子运行版本，或交给用户手动处理。
 * - **拒绝**（`changeset.reject`）：整体或按文件拒绝，不写主工作区。
 *
 * 路径都经过 `createPathResolver` 校验，不能逃出主工作区；隔离目录里的符号链接（依赖目录）与
 * `.git` 不参与比较。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createTwoFilesPatch, diffLines } from 'diff'
import {
  ChangeSetConflictResolutions,
  ChangeSetErrorCode,
  ChangeSetFileKinds,
  ChangeSetFileStatuses,
  ChangeSetStatuses,
  EventTypes,
  RpcError,
  SessionMessageKinds,
  type ChangeSetConflictResolution,
  type ChangeSetFileInfo,
  type ChangeSetFileKind,
  type ChangeSetInfo,
  type ChangeSetSummary,
} from '@cairn/protocol'
import type { ChangeSetFileRecord, ChangeSetRecord, Storage } from '@cairn/storage'
import type { GitRunner } from '@cairn/checkpoint'
import { createPathResolver } from '@cairn/tools'
import type { BlobStore } from './blob-store.js'
import {
  ABSENT_HASH,
  baselineBlobSize,
  CHANGE_SET_MAX_FILE_BYTES,
  CHANGE_SET_MAX_PATCH_BYTES,
  contentHash,
  fold,
  gitBlobOid,
  mergeThreeWay,
  readBaseline,
  readBaselineBlob,
  textOf,
} from './change-set-merge.js'
import {
  defaultChangeSetConflictState,
  type ChangeSetConflictState,
} from './change-set-conflict-state.js'
import { buildConflictReport, ConflictReportTargets } from './change-set-conflict-report.js'
import { resolveConflictAction } from './change-set-resolve.js'
import { writeContent, writeToWorkspace } from './change-set-write.js'
import type { SessionEventService } from './event-service.js'
import type { SessionMessageService } from './session-message-service.js'
import type { WorkspaceService } from './workspace-service.js'

export { CHANGE_SET_MAX_FILE_BYTES, CHANGE_SET_MAX_PATCH_BYTES } from './change-set-merge.js'

export interface ChangeSetServiceOptions {
  readonly storage: Pick<Storage, 'sessions' | 'changeSets' | 'transaction'>
  readonly blobs: BlobStore
  readonly events: Pick<SessionEventService, 'publish'>
  readonly workspaces: Pick<WorkspaceService, 'get'>
  /** 在主工作区创建合并前的检查点（`checkpoint.created`，原因 `before_merge`）。 */
  readonly checkpoints: {
    create(sessionId: string, workTree?: string): Promise<{ checkpointId: string }>
  }
  /** 读取基线提交（`ls-tree` / `cat-file`）。 */
  readonly git: GitRunner
  /** 会话是否正在运行、撤销改动或恢复检查点。 */
  readonly isBusy?: (sessionId: string) => boolean
  /** 冲突报告（ADR-0067 §5）：合并产生冲突时写入拥有该改动集的会话收件箱。 */
  readonly messages?: Pick<SessionMessageService, 'sendSystem'>
  /** 冲突发生时的主目录指纹与会话读取指纹；默认进程内共享。 */
  readonly conflicts?: ChangeSetConflictState
  readonly now?: () => number
  readonly createId?: () => string
  readonly onError?: (error: unknown) => void
}

export interface ChangeSetService {
  /** 计算并保存一个改动集（子运行结束后、清理隔离工作区之前）。 */
  create(params: { sessionId: string; runId: string; parentRunId?: string }): Promise<{
    changeSetId: string
    files: { path: string; added: number; removed: number }[]
  }>
  list(params: { sessionId: string }): { changeSets: ChangeSetSummary[] }
  get(params: { sessionId: string; changeSetId: string }): { changeSet: ChangeSetInfo }
  apply(params: {
    sessionId: string
    changeSetId: string
    paths?: readonly string[] | undefined
  }): Promise<{ changeSet: ChangeSetInfo; applied: string[]; conflicts: string[] }>
  reject(params: {
    sessionId: string
    changeSetId: string
    paths?: readonly string[] | undefined
  }): Promise<{ changeSet: ChangeSetInfo }>
  resolveConflict(params: {
    sessionId: string
    changeSetId: string
    path: string
    resolution: ChangeSetConflictResolution
  }): Promise<{ changeSet: ChangeSetInfo }>
}

interface WorkspaceFile {
  /** 相对隔离目录的路径，`/` 分隔。 */
  readonly path: string
  readonly absolute: string
  readonly size: number
}

interface ComputedFile {
  readonly path: string
  readonly kind: ChangeSetFileKind
  readonly added: number
  readonly removed: number
  readonly patch?: string
  readonly binary: boolean
  readonly large: boolean
  /** 内容没有读入内存（超过上限）：需要用户手动处理后才能标记为接受。 */
  readonly manual: boolean
  readonly baseHash?: string
  readonly contentHash?: string
}

const isNotFound = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT' ||
  (error as NodeJS.ErrnoException).code === 'ENOTDIR'

export function createChangeSetService(options: ChangeSetServiceOptions): ChangeSetService {
  const { storage, blobs, events } = options
  const conflicts = options.conflicts ?? defaultChangeSetConflictState
  const now = options.now ?? Date.now
  const createId = options.createId ?? randomUUID
  const onError = (error: unknown) => options.onError?.(error)

  const requireSession = (sessionId: string) => {
    const session = storage.sessions.get(sessionId)
    if (!session) throw new RpcError(ChangeSetErrorCode.NotFound, { sessionId })
    return session
  }

  const requireChangeSet = (sessionId: string, changeSetId: string): ChangeSetRecord => {
    const record = storage.changeSets.get(changeSetId)
    if (record?.sessionId !== sessionId) {
      throw new RpcError(ChangeSetErrorCode.NotFound, { sessionId, changeSetId })
    }
    return record
  }

  const toFileInfo = (file: ChangeSetFileRecord): ChangeSetFileInfo => ({
    path: file.path,
    status: file.status,
    kind: file.kind,
    added: file.added,
    removed: file.removed,
    ...(file.patch === undefined ? {} : { patch: file.patch }),
    binary: file.binary,
    large: file.large,
  })

  const toInfo = (record: ChangeSetRecord): ChangeSetInfo => {
    const files = storage.changeSets.listFiles(record.changeSetId)
    return {
      changeSetId: record.changeSetId,
      sessionId: record.sessionId,
      runId: record.runId,
      ...(record.parentRunId === undefined ? {} : { parentRunId: record.parentRunId }),
      baseCommit: record.baseCommit,
      ...(record.baseCreatedAt === undefined ? {} : { baseCreatedAt: record.baseCreatedAt }),
      status: record.status,
      createdAt: record.createdAt,
      ...(record.mergedAt === undefined ? {} : { mergedAt: record.mergedAt }),
      ...(record.checkpointCommit === undefined
        ? {}
        : { checkpointCommit: record.checkpointCommit }),
      files: files.map(toFileInfo),
      conflicts: files.filter((file) => file.status === ChangeSetFileStatuses.CONFLICT).length,
    }
  }

  const toSummary = (record: ChangeSetRecord): ChangeSetSummary => {
    const files = storage.changeSets.listFiles(record.changeSetId)
    return {
      changeSetId: record.changeSetId,
      runId: record.runId,
      ...(record.parentRunId === undefined ? {} : { parentRunId: record.parentRunId }),
      status: record.status,
      createdAt: record.createdAt,
      ...(record.baseCreatedAt === undefined ? {} : { baseCreatedAt: record.baseCreatedAt }),
      ...(record.mergedAt === undefined ? {} : { mergedAt: record.mergedAt }),
      files: files.length,
      conflicts: files.filter((file) => file.status === ChangeSetFileStatuses.CONFLICT).length,
      added: files.reduce((sum, file) => sum + file.added, 0),
      removed: files.reduce((sum, file) => sum + file.removed, 0),
    }
  }

  /** 隔离目录里的文件；跳过 `.git`、符号链接 / 目录联接（依赖目录）与共享目录。 */
  async function scanWorkspace(
    root: string,
    sharedDirs: readonly string[],
  ): Promise<WorkspaceFile[]> {
    const shared = new Set(sharedDirs)
    const out: WorkspaceFile[] = []
    const walk = async (dir: string, relative: string): Promise<void> => {
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch (error) {
        if (isNotFound(error)) return
        throw error
      }
      for (const entry of entries) {
        if (entry.name === '.git') continue
        if (entry.isSymbolicLink()) continue
        const childRelative = relative === '' ? entry.name : `${relative}/${entry.name}`
        if (shared.has(childRelative)) continue
        const absolute = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(absolute, childRelative)
          continue
        }
        if (!entry.isFile()) continue
        const stat = await fs.lstat(absolute)
        out.push({ path: childRelative, absolute, size: stat.size })
      }
    }
    await walk(root, '')
    return out
  }

  /**
   * 计算一个改动文件的 patch、行数与 blob 引用。
   * `base` 是基线内容（新增文件为 undefined），`next` 是子运行版本（删除文件为 undefined）。
   * `oversized` 表示内容超过读取上限、没有放进内存：只记录元数据，不写 blob 引用。
   */
  async function computeFile(
    filePath: string,
    kind: ComputedFile['kind'],
    base: Buffer | undefined,
    next: Buffer | undefined,
    oversized = false,
  ): Promise<ComputedFile> {
    if (oversized) {
      return {
        path: filePath,
        kind,
        added: 0,
        removed: 0,
        binary: false,
        large: true,
        manual: true,
      }
    }
    const baseHash = base === undefined ? undefined : await blobs.put(base)
    const contentHash = next === undefined ? undefined : await blobs.put(next)
    const beforeText = base === undefined ? '' : textOf(base)
    const afterText = next === undefined ? '' : textOf(next)
    if (beforeText === undefined || afterText === undefined) {
      // 二进制文件：只记录元数据，不生成 diff。
      return {
        path: filePath,
        kind,
        added: 0,
        removed: 0,
        binary: true,
        large: false,
        manual: false,
        ...(baseHash === undefined ? {} : { baseHash }),
        ...(contentHash === undefined ? {} : { contentHash }),
      }
    }
    let added = 0
    let removed = 0
    for (const part of diffLines(beforeText, afterText)) {
      if (part.added) added += part.count
      else if (part.removed) removed += part.count
    }
    const large = Math.max(base?.length ?? 0, next?.length ?? 0) > CHANGE_SET_MAX_PATCH_BYTES
    return {
      path: filePath,
      kind,
      added,
      removed,
      ...(large
        ? {}
        : {
            patch: createTwoFilesPatch(`a/${filePath}`, `b/${filePath}`, beforeText, afterText),
          }),
      binary: false,
      large,
      manual: false,
      ...(baseHash === undefined ? {} : { baseHash }),
      ...(contentHash === undefined ? {} : { contentHash }),
    }
  }

  async function computeChanges(input: {
    gitDir: string
    baseCommit: string
    workspacePath: string
    sharedDirs: readonly string[]
  }): Promise<ComputedFile[]> {
    const baseline = await readBaseline(options.git, input.gitDir, input.baseCommit)
    const workspace = await scanWorkspace(input.workspacePath, input.sharedDirs)
    const consumed = new Set<string>()
    const changed: ComputedFile[] = []
    for (const file of workspace) {
      const key = fold(file.path)
      const entry = baseline.get(key)
      const workspaceTooLarge = file.size > CHANGE_SET_MAX_FILE_BYTES
      if (entry === undefined) {
        const content = workspaceTooLarge ? undefined : await fs.readFile(file.absolute)
        changed.push(
          await computeFile(
            file.path,
            ChangeSetFileKinds.ADDED,
            undefined,
            content,
            workspaceTooLarge,
          ),
        )
        continue
      }
      consumed.add(key)
      const baseSize = await baselineBlobSize(options.git, input.gitDir, entry.oid)
      const baseTooLarge = baseSize !== undefined && baseSize > CHANGE_SET_MAX_FILE_BYTES
      const base = baseTooLarge
        ? undefined
        : await readBaselineBlob(options.git, input.gitDir, entry.oid)
      const content = workspaceTooLarge ? undefined : await fs.readFile(file.absolute)
      const tooLarge = workspaceTooLarge || baseTooLarge
      if (entry.path !== file.path) {
        // 大小写不同（重命名）：基线的旧路径记删除，工作区的新路径记新增。
        changed.push(
          await computeFile(
            entry.path,
            ChangeSetFileKinds.REMOVED,
            base,
            undefined,
            base === undefined,
          ),
        )
        changed.push(
          await computeFile(file.path, ChangeSetFileKinds.ADDED, undefined, content, tooLarge),
        )
        continue
      }
      if (base === undefined && !baseTooLarge) {
        // 基线内容读不出来（对象缺失）：当作新增，避免丢掉子运行的工作。
        changed.push(await computeFile(file.path, ChangeSetFileKinds.ADDED, undefined, content))
        continue
      }
      if (content !== undefined && gitBlobOid(content) === entry.oid) continue
      changed.push(
        await computeFile(file.path, ChangeSetFileKinds.MODIFIED, base, content, tooLarge),
      )
    }
    for (const [key, entry] of baseline) {
      if (consumed.has(key)) continue
      const baseSize = await baselineBlobSize(options.git, input.gitDir, entry.oid)
      const baseTooLarge = baseSize !== undefined && baseSize > CHANGE_SET_MAX_FILE_BYTES
      const base = baseTooLarge
        ? undefined
        : await readBaselineBlob(options.git, input.gitDir, entry.oid)
      if (base === undefined && !baseTooLarge) continue
      changed.push(
        await computeFile(
          entry.path,
          ChangeSetFileKinds.REMOVED,
          base,
          undefined,
          base === undefined,
        ),
      )
    }
    return changed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  /**
   * 收尾：没有待处理的文件时定下改动集的最终状态。
   * 有接受的文件就是 `applied`，否则是 `rejected`；还有待处理或冲突的文件时保持 `pending`。
   */
  function finalize(changeSetId: string): ChangeSetRecord {
    const files = storage.changeSets.listFiles(changeSetId)
    const unresolved = files.some(
      (file) =>
        file.status === ChangeSetFileStatuses.PENDING ||
        file.status === ChangeSetFileStatuses.CONFLICT ||
        file.status === ChangeSetFileStatuses.MANUAL,
    )
    if (unresolved) return storage.changeSets.get(changeSetId)!
    // 空改动集没有要合并的内容：应用它即视为完成。
    const status =
      files.length === 0 || files.some((file) => file.status === ChangeSetFileStatuses.ACCEPTED)
        ? ChangeSetStatuses.APPLIED
        : ChangeSetStatuses.REJECTED
    const record = storage.changeSets.get(changeSetId)!
    return record.status === ChangeSetStatuses.PENDING
      ? storage.changeSets.setStatus(changeSetId, status)
      : record
  }

  type ChangeSetEventType =
    | typeof EventTypes.CHANGESET_APPLIED
    | typeof EventTypes.CHANGESET_REJECTED
    | typeof EventTypes.CHANGESET_CONFLICT

  const publish = (
    record: ChangeSetRecord,
    type: ChangeSetEventType,
    payload: Record<string, unknown>,
  ) =>
    events.publish([
      {
        v: 1,
        sessionId: record.sessionId,
        runId: record.parentRunId ?? record.sessionId,
        ts: now(),
        type,
        payload,
      } as never,
    ])

  return {
    async create({ sessionId, runId, parentRunId }) {
      requireSession(sessionId)
      const workspace = await options.workspaces.get(runId)
      if (!workspace || workspace.sessionId !== sessionId) {
        throw new RpcError(ChangeSetErrorCode.NotFound, { runId })
      }
      let files: ComputedFile[]
      try {
        files = await computeChanges({
          gitDir: workspace.projectGitDir,
          baseCommit: workspace.baseCommit,
          workspacePath: workspace.path,
          sharedDirs: workspace.sharedDirs,
        })
      } catch (error) {
        if (error instanceof RpcError) throw error
        onError(error)
        throw new RpcError(ChangeSetErrorCode.Failed, { runId })
      }
      const changeSetId = createId()
      storage.transaction(() => {
        storage.changeSets.create({
          changeSetId,
          sessionId,
          runId,
          ...(parentRunId === undefined ? {} : { parentRunId }),
          baseCommit: workspace.baseCommit,
          baseCreatedAt: workspace.createdAt,
          gitDir: workspace.projectGitDir,
          workspacePath: workspace.path,
        })
        for (const file of files) {
          storage.changeSets.addFile({
            changeSetId,
            path: file.path,
            kind: file.kind,
            added: file.added,
            removed: file.removed,
            ...(file.patch === undefined ? {} : { patch: file.patch }),
            binary: file.binary,
            large: file.large,
            ...(file.baseHash === undefined ? {} : { baseHash: file.baseHash }),
            ...(file.contentHash === undefined ? {} : { contentHash: file.contentHash }),
          })
          if (file.manual) {
            // 超过读取上限的文件没有内容，不能自动写入主工作区。
            storage.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.MANUAL)
          }
        }
      })
      events.publish([
        {
          v: 1,
          sessionId,
          runId: parentRunId ?? sessionId,
          ts: now(),
          type: EventTypes.CHANGESET_CREATED,
          payload: {
            changeSetId,
            childRunId: runId,
            files: files.length,
            added: files.reduce((sum, file) => sum + file.added, 0),
            removed: files.reduce((sum, file) => sum + file.removed, 0),
          },
        },
      ])
      return {
        changeSetId,
        files: files.map((file) => ({
          path: file.path,
          added: file.added,
          removed: file.removed,
        })),
      }
    },

    list({ sessionId }) {
      requireSession(sessionId)
      return { changeSets: storage.changeSets.listBySession(sessionId).map(toSummary) }
    },

    get({ sessionId, changeSetId }) {
      requireSession(sessionId)
      return { changeSet: toInfo(requireChangeSet(sessionId, changeSetId)) }
    },

    async apply({ sessionId, changeSetId, paths }) {
      const session = requireSession(sessionId)
      const record = requireChangeSet(sessionId, changeSetId)
      if (record.status !== ChangeSetStatuses.PENDING) {
        throw new RpcError(ChangeSetErrorCode.NotPending, { changeSetId })
      }
      if (options.isBusy?.(sessionId)) throw new RpcError(ChangeSetErrorCode.Busy, { sessionId })
      const files = storage.changeSets.listFiles(changeSetId)
      const wanted = paths === undefined ? undefined : new Set(paths)
      if (wanted) {
        for (const filePath of wanted) {
          if (!files.some((file) => file.path === filePath)) {
            throw new RpcError(ChangeSetErrorCode.NotFound, { changeSetId, path: filePath })
          }
        }
      }
      const targets = files.filter((file) =>
        wanted === undefined
          ? file.status === ChangeSetFileStatuses.PENDING
          : wanted.has(file.path) &&
            (file.status === ChangeSetFileStatuses.PENDING ||
              file.status === ChangeSetFileStatuses.MANUAL),
      )
      if (targets.length === 0) {
        finalize(changeSetId)
        return {
          changeSet: toInfo(storage.changeSets.get(changeSetId)!),
          applied: [],
          conflicts: [],
        }
      }
      const targetPath =
        record.runId === session.sessionId ? session.projectPath : session.workspacePath
      const resolve = createPathResolver(targetPath)
      const conflictFiles: ChangeSetFileRecord[] = []
      const conflictHashes = new Map<string, string>()
      /** 需要实际写入的文件；content 为 undefined 时沿用子运行 blob / 删除。 */
      const writes: { file: ChangeSetFileRecord; content?: Buffer }[] = []
      /** 内容已相同，只需标记接受，不写文件。 */
      const unchanged: ChangeSetFileRecord[] = []
      /** 用户已在编辑器里手动处理过的文件：只标记接受，不写工作区。 */
      const manual = targets.filter((file) => file.status === ChangeSetFileStatuses.MANUAL)
      let baseline: Awaited<ReturnType<typeof readBaseline>> | undefined
      const baselineOf = async () => {
        if (baseline !== undefined) return baseline
        try {
          baseline = await readBaseline(options.git, record.gitDir, record.baseCommit)
        } catch (error) {
          onError(error)
          baseline = new Map()
        }
        return baseline
      }
      for (const file of targets.filter((item) => item.status === ChangeSetFileStatuses.PENDING)) {
        const resolution = await resolve(file.path)
        if (!resolution.ok) throw new RpcError(resolution.code, { path: file.path })
        let current: Buffer | undefined
        try {
          current = await fs.readFile(resolution.path.absolute)
        } catch (error) {
          if (!isNotFound(error)) throw error
        }
        const currentHash = contentHash(current)
        // 两方结果相同（删除对不存在）即视为合并成功，不写也不冲突。
        if (
          (file.kind === ChangeSetFileKinds.REMOVED && current === undefined) ||
          (file.kind !== ChangeSetFileKinds.REMOVED &&
            file.contentHash !== undefined &&
            currentHash === file.contentHash)
        ) {
          unchanged.push(file)
          continue
        }
        // 主目录相对基准未改（新增文件主目录不存在时两侧都是 absent）：直接写子运行版本。
        if (currentHash === (file.baseHash ?? ABSENT_HASH)) {
          writes.push({ file })
          continue
        }
        // 新增文件双方新增且不同、删除文件遇主目录修改：不自动合并。
        if (file.kind !== ChangeSetFileKinds.MODIFIED) {
          conflictFiles.push(file)
          conflictHashes.set(file.path, currentHash)
          continue
        }
        // 修改文件：核对改动集记录的基准是否仍是基线内容，避免拿冲突后的指纹当三方基准。
        const entry = (await baselineOf()).get(fold(file.path))
        let base: Buffer | undefined
        if (
          entry &&
          (await baselineBlobSize(options.git, record.gitDir, entry.oid)) !== undefined
        ) {
          base = await readBaselineBlob(options.git, record.gitDir, entry.oid)
        }
        const baseHashActual = contentHash(base)
        if ((file.baseHash ?? ABSENT_HASH) !== baseHashActual) {
          conflictFiles.push(file)
          conflictHashes.set(file.path, currentHash)
          continue
        }
        if (
          !base ||
          !current ||
          file.binary ||
          file.large ||
          current.length > CHANGE_SET_MAX_PATCH_BYTES ||
          file.contentHash === undefined
        ) {
          conflictFiles.push(file)
          conflictHashes.set(file.path, currentHash)
          continue
        }
        const child = await blobs.get(file.contentHash)
        if (!child) {
          conflictFiles.push(file)
          conflictHashes.set(file.path, currentHash)
          continue
        }
        const merged = await mergeThreeWay(options.git, base, current, child)
        if (!merged) {
          conflictFiles.push(file)
          conflictHashes.set(file.path, currentHash)
          continue
        }
        writes.push({ file, content: merged })
      }
      let checkpointCommit: string | undefined
      if (writes.length > 0) {
        // 先建检查点：恢复它就能撤销这次合并。
        checkpointCommit = (await options.checkpoints.create(sessionId, targetPath)).checkpointId
        storage.changeSets.setCheckpointCommit(changeSetId, checkpointCommit)
      }
      const applied: string[] = []
      for (const { file, content } of writes) {
        if (content === undefined) await writeToWorkspace(targetPath, file, blobs)
        else await writeContent(targetPath, file.path, content)
        storage.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.ACCEPTED)
        applied.push(file.path)
      }
      for (const file of [...unchanged, ...manual]) {
        storage.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.ACCEPTED)
        applied.push(file.path)
      }
      for (const file of conflictFiles) {
        storage.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.CONFLICT)
        conflicts.recordConflict(
          changeSetId,
          sessionId,
          file.path,
          conflictHashes.get(file.path) ?? ABSENT_HASH,
        )
        publish(record, EventTypes.CHANGESET_CONFLICT, {
          changeSetId,
          path: file.path,
          resolution: ChangeSetConflictResolutions.PENDING,
        })
      }
      if (conflictFiles.length > 0 && options.messages) {
        const report = buildConflictReport({
          changeSetId,
          childRunId: record.runId,
          paths: conflictFiles.map((file) => file.path),
          target:
            targetPath === session.projectPath
              ? ConflictReportTargets.Main
              : ConflictReportTargets.Workspace,
        })
        try {
          options.messages.sendSystem({
            toSessionId: record.sessionId,
            kind: SessionMessageKinds.REQUEST,
            title: report.title,
            content: report.content,
          })
        } catch (error) {
          // 投递失败不影响合并结果与冲突状态。
          onError(error)
        }
      }
      if (applied.length > 0) {
        publish(record, EventTypes.CHANGESET_APPLIED, {
          changeSetId,
          paths: applied,
          ...(checkpointCommit === undefined ? {} : { checkpointCommit }),
        })
      }
      finalize(changeSetId)
      return {
        changeSet: toInfo(storage.changeSets.get(changeSetId)!),
        applied,
        conflicts: conflictFiles.map((file) => file.path),
      }
    },

    async reject({ sessionId, changeSetId, paths }) {
      requireSession(sessionId)
      const record = requireChangeSet(sessionId, changeSetId)
      if (record.status !== ChangeSetStatuses.PENDING) {
        throw new RpcError(ChangeSetErrorCode.NotPending, { changeSetId })
      }
      const files = storage.changeSets.listFiles(changeSetId)
      if (paths === undefined) {
        storage.transaction(() => {
          for (const file of files) {
            storage.changeSets.setFileStatus(changeSetId, file.path, ChangeSetFileStatuses.REJECTED)
          }
          storage.changeSets.setStatus(changeSetId, ChangeSetStatuses.REJECTED)
        })
        publish(record, EventTypes.CHANGESET_REJECTED, { changeSetId })
        return { changeSet: toInfo(storage.changeSets.get(changeSetId)!) }
      }
      for (const filePath of new Set(paths)) {
        if (!files.some((file) => file.path === filePath)) {
          throw new RpcError(ChangeSetErrorCode.NotFound, { changeSetId, path: filePath })
        }
        storage.changeSets.setFileStatus(changeSetId, filePath, ChangeSetFileStatuses.REJECTED)
      }
      finalize(changeSetId)
      return { changeSet: toInfo(storage.changeSets.get(changeSetId)!) }
    },

    async resolveConflict({ sessionId, changeSetId, path: filePath, resolution }) {
      const session = requireSession(sessionId)
      const record = requireChangeSet(sessionId, changeSetId)
      if (record.status !== ChangeSetStatuses.PENDING) {
        throw new RpcError(ChangeSetErrorCode.NotPending, { changeSetId })
      }
      const file = storage.changeSets.listFiles(changeSetId).find((item) => item.path === filePath)
      if (!file) throw new RpcError(ChangeSetErrorCode.NotFound, { changeSetId, path: filePath })
      const targetPath =
        record.runId === session.sessionId ? session.projectPath : session.workspacePath
      return resolveConflictAction({
        sessionId,
        changeSetId,
        resolution,
        record,
        file,
        changeSets: storage.changeSets,
        targetPath,
        reportTarget:
          targetPath === session.projectPath
            ? ConflictReportTargets.Main
            : ConflictReportTargets.Workspace,
        conflicts,
        checkpoints: options.checkpoints,
        ...(options.isBusy ? { isBusy: options.isBusy } : {}),
        ...(options.messages ? { messages: options.messages } : {}),
        ...(options.onError ? { onError: options.onError } : {}),
        publish: (type, payload) => publish(record, type, payload),
        finalize: () => {
          finalize(changeSetId)
        },
        info: () => toInfo(storage.changeSets.get(changeSetId)!),
        writeContent: (content) => writeContent(targetPath, filePath, content),
      })
    },
  }
}
