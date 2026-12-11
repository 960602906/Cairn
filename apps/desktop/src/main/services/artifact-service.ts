/**
 * 会话产物服务（ADR-0059）：管理 `<artifactsRoot>/<sessionId>` 下的会话独立产物目录。
 *
 * - 数据源合并：结合事件日志中的 `artifact.written`（保留 `source` 与子运行 `runId` 归因）与
 *   磁盘实时扫描（补齐命令直接生成的文件，标记为 `command`），并对活动目录开启防抖 `fs.watch`。
 * - 同时从会话消息（回退感知）聚合用户发送的截图与文件附件，只读返回给「产物」面板。
 * - 计划批准时导出只读的 `plan.md` 快照；会话彻底删除时一并清理产物目录。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, watch, writeFileSync, type Dirent, type FSWatcher } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  createSessionView,
  decodeSessionViewSnapshot,
  reduceSessionEvents,
  rootRun,
} from '@cairn/core'
import {
  ARTIFACT_MAX_FILE_BYTES,
  inferArtifactMimeType,
  RpcError,
  type ArtifactContent,
  type ArtifactEntry,
  type ArtifactListResult,
  type PlanDocument,
  type SessionAttachmentEntry,
} from '@cairn/protocol'
import type { SessionViewSnapshotStore, Storage } from '@cairn/storage'
import type { BlobStore } from './blob-store.js'
import type { SessionEventService } from './event-service.js'

export const ArtifactErrorCode = {
  Unavailable: 'artifact.unavailable',
  SessionNotFound: 'artifact.session_not_found',
  ProjectNotFound: 'artifact.project_not_found',
  InvalidPath: 'artifact.invalid_path',
  NotFound: 'artifact.not_found',
  Conflict: 'artifact.conflict',
  ReadOnly: 'artifact.read_only',
  Failed: 'artifact.failed',
} as const

/** 文本预览单次最多读取 2 MiB，超过时截断标注。 */
const TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024
const WATCH_DEBOUNCE_MS = 150
const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/

const IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
])

export interface ArtifactCommands {
  list(input: { sessionId: string; watch?: boolean | undefined }): Promise<ArtifactListResult>
  read(input: { sessionId: string; path: string }): Promise<{ content: ArtifactContent }>
  rename(input: { sessionId: string; from: string; to: string }): Promise<{ path: string }>
  delete(input: { sessionId: string; path: string }): Promise<Record<string, never>>
  reveal(input: { sessionId: string; path?: string | undefined }): Promise<Record<string, never>>
  openExternal(input: { sessionId: string; path: string }): Promise<Record<string, never>>
  saveToProject(input: {
    sessionId: string
    path: string
    targetPath: string
  }): Promise<{ path: string }>
}

export interface ArtifactService extends ArtifactCommands {
  /** 返回会话对应的独立产物目录绝对路径。 */
  sessionDir(sessionId: string): string
  /** 计划批准时写入 `plan.md` 快照，返回写入元信息供事件落库。 */
  exportPlanSnapshot(
    sessionId: string,
    content: PlanDocument,
  ): { readonly path: string; readonly size: number; readonly sha256: string }
  /** 删除会话时移除其产物目录并释放监听。 */
  removeSessionArtifacts(sessionId: string): void
  /** 订阅产物目录变化（供网关向界面推送 `artifact.changed`）。 */
  subscribe(listener: (sessionId: string) => void): () => void
  /** 关闭全部目录监听。 */
  dispose(): void
}

export interface ArtifactServiceOptions {
  readonly artifactsRoot: string
  readonly storage: Pick<Storage, 'sessions' | 'projects'>
  readonly events: Pick<SessionEventService, 'readAfter'>
  /** M11-02：复用投影快照，避免每次列产物都全量归约长会话。 */
  readonly viewSnapshots?: Pick<SessionViewSnapshotStore, 'get'> | undefined
  readonly blobs?: BlobStore | undefined
  readonly revealPath?: ((absolutePath: string) => void) | undefined
  readonly openExternalPath?: ((absolutePath: string) => Promise<void> | void) | undefined
  readonly onChanged?: ((sessionId: string) => void) | undefined
}

const isNotFound = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

const sameOrInside = (root: string, candidate: string): boolean => {
  const rel = path.relative(
    process.platform === 'win32' ? root.toLowerCase() : root,
    process.platform === 'win32' ? candidate.toLowerCase() : candidate,
  )
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function normalizeSubpath(raw: string | undefined): string {
  if (raw === undefined) return ''
  if (raw.includes('\0')) throw new RpcError(ArtifactErrorCode.InvalidPath, { path: raw })
  const parts: string[] = []
  for (const seg of raw.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      throw new RpcError(ArtifactErrorCode.InvalidPath, { path: raw })
    }
    parts.push(seg)
  }
  return parts.join('/')
}

export function formatPlanSnapshotMarkdown(plan: PlanDocument): string {
  const sections: string[] = [`# ${plan.goal.trim()}`]
  if (plan.steps.length > 0) {
    sections.push(
      `## Steps\n\n${plan.steps.map((step, index) => `${index + 1}. ${step.title}`).join('\n')}`,
    )
  }
  if (plan.files.length > 0) {
    sections.push(`## Files\n\n${plan.files.map((file) => `- \`${file}\``).join('\n')}`)
  }
  if (plan.verification.trim() !== '') {
    sections.push(`## Verification\n\n${plan.verification.trim()}`)
  }
  if (plan.risks.trim() !== '') {
    sections.push(`## Risks\n\n${plan.risks.trim()}`)
  }
  if (plan.markdown.trim() !== '') {
    sections.push(plan.markdown.trim())
  }
  return `${sections.join('\n\n')}\n`
}

function imageAttachmentName(mimeType: string, index: number): string {
  const sub = mimeType.split('/')[1]?.split('+')[0] ?? 'png'
  const ext = sub === 'jpeg' ? 'jpg' : sub
  return `image-${index}.${ext}`
}

export function createArtifactService(options: ArtifactServiceOptions): ArtifactService {
  const { artifactsRoot, storage, events, blobs } = options
  const revealPath = options.revealPath ?? (() => undefined)
  const openExternalPath = options.openExternalPath ?? (() => undefined)
  const listeners = new Set<(sessionId: string) => void>()
  const notifyChanged = (sessionId: string) => {
    options.onChanged?.(sessionId)
    for (const listener of listeners) listener(sessionId)
  }
  const watchers = new Map<
    string,
    { watcher: FSWatcher; timer?: ReturnType<typeof setTimeout> | undefined }
  >()

  const sessionDir = (sessionId: string): string => {
    if (!SAFE_SESSION_ID.test(sessionId)) {
      throw new RpcError(ArtifactErrorCode.InvalidPath, { path: sessionId })
    }
    return path.join(artifactsRoot, sessionId)
  }

  const requireSession = (sessionId: string) => {
    const record = storage.sessions.get(sessionId)
    if (!record) throw new RpcError(ArtifactErrorCode.SessionNotFound, { sessionId })
    return record
  }

  /** 优先从投影快照继续归约；快照损坏/缺失时回退全量，结果与 `reduceSessionEvents` 一致。 */
  const readView = (sessionId: string) => {
    const record = options.viewSnapshots?.get(sessionId)
    const snapshot =
      record === undefined
        ? undefined
        : decodeSessionViewSnapshot({
            sessionId,
            seq: record.seq,
            version: record.version,
            payload: record.payload,
          })
    return reduceSessionEvents(
      snapshot ?? createSessionView(sessionId),
      events.readAfter(sessionId, snapshot?.lastSeq ?? 0),
    )
  }

  const stopWatching = (sessionId: string) => {
    const entry = watchers.get(sessionId)
    if (!entry) return
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    try {
      entry.watcher.close()
    } catch {
      // 忽略关闭异常
    }
    watchers.delete(sessionId)
  }

  const ensureWatching = (sessionId: string, dir: string) => {
    if (watchers.has(sessionId)) return
    try {
      const watcher = watch(dir, { recursive: true }, () => {
        const entry = watchers.get(sessionId)
        if (!entry) return
        if (entry.timer !== undefined) clearTimeout(entry.timer)
        entry.timer = setTimeout(() => {
          entry.timer = undefined
          notifyChanged(sessionId)
        }, WATCH_DEBOUNCE_MS)
      })
      watcher.on('error', () => stopWatching(sessionId))
      watchers.set(sessionId, { watcher })
    } catch {
      // 部分 Linux 文件系统不支持 recursive watch，降级为按打开/事件刷新
    }
  }

  const resolveInside = async (
    baseDir: string,
    rawSubpath: string | undefined,
    opts: { allowRoot: boolean; mustExist: boolean },
  ): Promise<{ root: string; relative: string; absolute: string }> => {
    const relative = normalizeSubpath(rawSubpath)
    if (relative === '' && !opts.allowRoot) {
      throw new RpcError(ArtifactErrorCode.InvalidPath, { path: rawSubpath ?? '' })
    }
    let realRoot: string
    try {
      realRoot = await fsp.realpath(baseDir)
    } catch (error) {
      if (isNotFound(error)) {
        if (opts.mustExist) {
          throw new RpcError(ArtifactErrorCode.NotFound, { path: relative })
        }
        await fsp.mkdir(baseDir, { recursive: true })
        realRoot = await fsp.realpath(baseDir)
      } else {
        throw new RpcError(ArtifactErrorCode.Failed, { path: relative })
      }
    }
    const lexical = path.resolve(realRoot, ...relative.split('/').filter(Boolean))
    if (!sameOrInside(realRoot, lexical)) {
      throw new RpcError(ArtifactErrorCode.InvalidPath, { path: relative })
    }
    try {
      const real = await fsp.realpath(lexical)
      if (!sameOrInside(realRoot, real)) {
        throw new RpcError(ArtifactErrorCode.InvalidPath, { path: relative })
      }
      return { root: realRoot, relative, absolute: real }
    } catch (error) {
      if (error instanceof RpcError) throw error
      if (!isNotFound(error) || opts.mustExist) {
        throw new RpcError(
          isNotFound(error) ? ArtifactErrorCode.NotFound : ArtifactErrorCode.Failed,
          { path: relative },
        )
      }
      // 目标尚不存在：校验最近已存在父目录仍在根内
      let current = path.dirname(lexical)
      while (!sameOrInside(current, realRoot)) {
        try {
          const parentReal = await fsp.realpath(current)
          if (!sameOrInside(realRoot, parentReal)) {
            throw new RpcError(ArtifactErrorCode.InvalidPath, { path: relative })
          }
          break
        } catch (parentErr) {
          if (parentErr instanceof RpcError) throw parentErr
          if (!isNotFound(parentErr)) {
            throw new RpcError(ArtifactErrorCode.Failed, { path: relative })
          }
          current = path.dirname(current)
        }
      }
      return { root: realRoot, relative, absolute: lexical }
    }
  }

  async function scanFiles(
    rootDir: string,
    currentDir: string,
    prefix: string,
  ): Promise<{ relative: string; name: string; size: number; updatedAt: number }[]> {
    let entries: Dirent[]
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true })
    } catch (error) {
      if (isNotFound(error)) return []
      throw new RpcError(ArtifactErrorCode.Failed, { path: prefix })
    }
    const collected: { relative: string; name: string; size: number; updatedAt: number }[] = []
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.isSymbolicLink()) continue
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      const full = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        collected.push(...(await scanFiles(rootDir, full, rel)))
      } else if (entry.isFile()) {
        try {
          const real = await fsp.realpath(full)
          if (!sameOrInside(rootDir, real)) continue
          const stat = await fsp.stat(real)
          collected.push({
            relative: rel,
            name: entry.name,
            size: stat.size,
            updatedAt: Math.round(stat.mtimeMs),
          })
        } catch {
          // 扫描期间并发删除时忽略
        }
      }
    }
    return collected
  }

  return {
    sessionDir,

    exportPlanSnapshot(sessionId, content) {
      const dir = sessionDir(sessionId)
      mkdirSync(dir, { recursive: true })
      const markdown = formatPlanSnapshotMarkdown(content)
      const bytes = Buffer.from(markdown, 'utf8')
      writeFileSync(path.join(dir, 'plan.md'), bytes)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      notifyChanged(sessionId)
      return { path: 'plan.md', size: bytes.byteLength, sha256 }
    },

    removeSessionArtifacts(sessionId) {
      if (!SAFE_SESSION_ID.test(sessionId)) return
      stopWatching(sessionId)
      try {
        rmSync(path.join(artifactsRoot, sessionId), { recursive: true, force: true })
      } catch {
        // 忽略清理失败
      }
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    dispose() {
      listeners.clear()
      for (const sessionId of [...watchers.keys()]) stopWatching(sessionId)
    },

    async list({ sessionId, watch }) {
      requireSession(sessionId)
      const view = readView(sessionId)
      const rootRunId = rootRun(view)?.runId
      const recordedByPath = new Map(
        (view.artifacts ?? []).map((item) => [item.path, item] as const),
      )

      const attachments: SessionAttachmentEntry[] = []
      let imageIndex = 0
      for (const message of view.messages) {
        if (message.role !== 'user') continue
        for (const part of message.content) {
          if (part.type === 'image') {
            imageIndex += 1
            const buf = blobs ? await blobs.get(part.blobRef) : undefined
            attachments.push({
              blobRef: part.blobRef,
              name: imageAttachmentName(part.mimeType, imageIndex),
              mimeType: part.mimeType,
              size: buf?.byteLength ?? 0,
              kind: 'image',
              messageId: message.messageId,
              createdAt: message.ts,
            })
          } else if (part.type === 'file') {
            attachments.push({
              blobRef: part.blobRef,
              name: part.name,
              mimeType: part.mimeType,
              size: part.size,
              kind: 'file',
              messageId: message.messageId,
              createdAt: message.ts,
            })
          }
        }
      }

      const dir = sessionDir(sessionId)
      let realRoot: string | undefined
      try {
        realRoot = await fsp.realpath(dir)
      } catch (error) {
        if (!isNotFound(error)) {
          throw new RpcError(ArtifactErrorCode.Failed, { path: '' })
        }
      }

      if (watch === false) {
        stopWatching(sessionId)
      }

      if (!realRoot) {
        return { artifacts: [], attachments }
      }

      if (watch === true) {
        ensureWatching(sessionId, realRoot)
      }

      const scanned = await scanFiles(realRoot, realRoot, '')
      const artifacts: ArtifactEntry[] = scanned.map((file) => {
        const recorded = recordedByPath.get(file.relative)
        const runMatch = /^runs\/([^/]+)\//.exec(file.relative)
        const attributedRunId =
          runMatch?.[1] ??
          (recorded && recorded.runId !== rootRunId && recorded.runId !== sessionId
            ? recorded.runId
            : undefined)
        const source = recorded?.source ?? (file.relative === 'plan.md' ? 'plan' : 'command')
        return {
          path: file.relative,
          name: file.name,
          size: file.size,
          mimeType: recorded?.mimeType ?? inferArtifactMimeType(file.relative),
          updatedAt: file.updatedAt,
          source,
          ...(attributedRunId ? { runId: attributedRunId } : {}),
        }
      })

      artifacts.sort((a, b) => {
        if (a.path === 'plan.md' && b.path !== 'plan.md') return -1
        if (b.path === 'plan.md' && a.path !== 'plan.md') return 1
        return b.updatedAt - a.updatedAt || a.path.localeCompare(b.path, 'en')
      })

      return { artifacts, attachments }
    },

    async read({ sessionId, path: relPath }) {
      requireSession(sessionId)
      const target = await resolveInside(sessionDir(sessionId), relPath, {
        allowRoot: false,
        mustExist: true,
      })
      let stat
      try {
        stat = await fsp.stat(target.absolute)
      } catch (error) {
        throw new RpcError(
          isNotFound(error) ? ArtifactErrorCode.NotFound : ArtifactErrorCode.Failed,
          { path: target.relative },
        )
      }
      if (!stat.isFile()) {
        throw new RpcError(ArtifactErrorCode.NotFound, { path: target.relative })
      }
      const mimeType = inferArtifactMimeType(target.relative)
      if (IMAGE_MIME_TYPES.has(mimeType) && stat.size <= ARTIFACT_MAX_FILE_BYTES) {
        const buf = await fsp.readFile(target.absolute)
        return {
          content: {
            kind: 'image',
            dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
            mimeType,
            size: stat.size,
          },
        }
      }
      if (mimeType === 'application/pdf' || mimeType === 'application/octet-stream') {
        return { content: { kind: 'other', mimeType, size: stat.size } }
      }
      const handle = await fsp.open(target.absolute, 'r')
      try {
        const toRead = Math.min(stat.size, TEXT_PREVIEW_MAX_BYTES)
        const buffer = Buffer.alloc(toRead)
        const { bytesRead } = await handle.read(buffer, 0, toRead, 0)
        const slice = buffer.subarray(0, bytesRead)
        if (slice.subarray(0, 8000).includes(0)) {
          return { content: { kind: 'other', mimeType, size: stat.size } }
        }
        return {
          content: {
            kind: 'text',
            text: slice.toString('utf8'),
            mimeType,
            size: stat.size,
            ...(stat.size > TEXT_PREVIEW_MAX_BYTES ? { truncated: true } : {}),
          },
        }
      } finally {
        await handle.close()
      }
    },

    async rename({ sessionId, from, to }) {
      requireSession(sessionId)
      const base = sessionDir(sessionId)
      const source = await resolveInside(base, from, { allowRoot: false, mustExist: true })
      if (source.relative === 'plan.md') {
        throw new RpcError(ArtifactErrorCode.ReadOnly, { path: source.relative })
      }
      const dest = await resolveInside(base, to, { allowRoot: false, mustExist: false })
      if (dest.relative === 'plan.md') {
        throw new RpcError(ArtifactErrorCode.ReadOnly, { path: dest.relative })
      }
      if (source.absolute === dest.absolute) return { path: dest.relative }
      try {
        await fsp.access(dest.absolute)
        throw new RpcError(ArtifactErrorCode.Conflict, { path: dest.relative })
      } catch (error) {
        if (error instanceof RpcError) throw error
        if (!isNotFound(error)) {
          throw new RpcError(ArtifactErrorCode.Failed, { path: dest.relative })
        }
      }
      await fsp.mkdir(path.dirname(dest.absolute), { recursive: true })
      await fsp.rename(source.absolute, dest.absolute)
      notifyChanged(sessionId)
      return { path: dest.relative }
    },

    async delete({ sessionId, path: relPath }) {
      requireSession(sessionId)
      const target = await resolveInside(sessionDir(sessionId), relPath, {
        allowRoot: false,
        mustExist: true,
      })
      try {
        await fsp.rm(target.absolute, { recursive: false, force: false })
      } catch (error) {
        throw new RpcError(
          isNotFound(error) ? ArtifactErrorCode.NotFound : ArtifactErrorCode.Failed,
          { path: target.relative },
        )
      }
      notifyChanged(sessionId)
      return {}
    },

    async reveal({ sessionId, path: relPath }) {
      requireSession(sessionId)
      const base = sessionDir(sessionId)
      if (!relPath || relPath.trim() === '') {
        await fsp.mkdir(base, { recursive: true })
        revealPath(await fsp.realpath(base))
        return {}
      }
      const target = await resolveInside(base, relPath, {
        allowRoot: false,
        mustExist: true,
      })
      revealPath(target.absolute)
      return {}
    },

    async openExternal({ sessionId, path: relPath }) {
      requireSession(sessionId)
      const target = await resolveInside(sessionDir(sessionId), relPath, {
        allowRoot: false,
        mustExist: true,
      })
      await openExternalPath(target.absolute)
      return {}
    },

    async saveToProject({ sessionId, path: relPath, targetPath }) {
      requireSession(sessionId)
      const source = await resolveInside(sessionDir(sessionId), relPath, {
        allowRoot: false,
        mustExist: true,
      })
      const view = readView(sessionId)
      const projectId = view.info?.projectId
      const project = projectId ? storage.projects.get(projectId) : undefined
      if (!project || project.removedAt !== undefined) {
        throw new RpcError(ArtifactErrorCode.ProjectNotFound, { sessionId })
      }
      const dest = await resolveInside(project.path, targetPath, {
        allowRoot: false,
        mustExist: false,
      })
      try {
        await fsp.access(dest.absolute)
        throw new RpcError(ArtifactErrorCode.Conflict, { path: dest.relative })
      } catch (error) {
        if (error instanceof RpcError) throw error
        if (!isNotFound(error)) {
          throw new RpcError(ArtifactErrorCode.Failed, { path: dest.relative })
        }
      }
      await fsp.mkdir(path.dirname(dest.absolute), { recursive: true })
      await fsp.copyFile(source.absolute, dest.absolute)
      return { path: dest.relative }
    },
  }
}
