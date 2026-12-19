/**
 * 会话级 Diff 行内批注草稿 Store（M14 D-02）。
 *
 * - 按 `bySession[sessionId][path]` 二级索引：修改文件 A 不会改变文件 B 的数组引用，
 *   配合 `DiffCard` 的 `memo` 避免无关卡片重渲染；
 * - 持久化到 `localStorage`（键前缀 `cairn.diffComments:`），对齐 `composer-drafts.ts` 的
 *   30 天 TTL（`DRAFT_MAX_AGE_DAYS`）自动过期清理；存储不可用或损坏时静默退化为内存态。
 */
import { useCallback, useEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { DRAFT_MAX_AGE_DAYS } from './composer-drafts.js'
import {
  DIFF_COMMENT_MAX_BODY_CHARS,
  DIFF_COMMENT_MAX_SNIPPET_CHARS,
  normalizeLineRange,
  type DiffCommentAnchor,
  type DiffCommentSide,
  type DiffCommentSource,
  type DiffInlineComment,
} from './diff-comments-model.js'
import type { DiffInlineCommentsProp } from './DiffCommentThread.js'

export const DIFF_COMMENTS_STORAGE_PREFIX = 'cairn.diffComments:'
export const DIFF_COMMENTS_MAX_AGE_MS = DRAFT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000
export const EMPTY_DIFF_COMMENTS: readonly DiffInlineComment[] = []

export interface AddDiffCommentInput {
  readonly sessionId: string
  readonly path: string
  readonly source: DiffCommentSource
  readonly changeSetId?: string
  readonly agentLabel?: string
  readonly side: DiffCommentSide
  readonly startLine: number
  readonly endLine: number
  readonly codeSnippet: string
  readonly body: string
}

export type SessionCommentsMap = Readonly<Record<string, readonly DiffInlineComment[]>>

export interface DiffCommentsState {
  readonly bySession: Readonly<Record<string, SessionCommentsMap>>
  readonly loadedSessions: Readonly<Record<string, true>>
  readonly ensureLoaded: (sessionId: string) => void
  readonly addComment: (input: AddDiffCommentInput) => DiffInlineComment | undefined
  readonly updateComment: (sessionId: string, path: string, id: string, body: string) => boolean
  readonly deleteComment: (sessionId: string, path: string, id: string) => boolean
  readonly clearFileComments: (sessionId: string, path: string) => void
  readonly clearSessionComments: (sessionId: string) => void
  readonly getSessionComments: (sessionId: string) => DiffInlineComment[]
  readonly reset: () => void
}

interface PersistedPayload {
  readonly savedAt: number
  readonly comments: readonly DiffInlineComment[]
}

const EMPTY_SESSION_MAP: SessionCommentsMap = {}

function storageKey(sessionId: string): string {
  return `${DIFF_COMMENTS_STORAGE_PREFIX}${sessionId}`
}

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key)
    else globalThis.localStorage?.setItem(key, value)
  } catch {
    // 存储不可用或超配额时退化为纯内存草稿。
  }
}

function isValidComment(value: unknown, expectedSessionId: string): value is DiffInlineComment {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || item.id === '') return false
  if (item.sessionId !== expectedSessionId) return false
  if (typeof item.path !== 'string' || item.path === '') return false
  if (item.source !== 'session-change' && item.source !== 'change-set') return false
  if (item.side !== 'old' && item.side !== 'new') return false
  if (typeof item.startLine !== 'number' || typeof item.endLine !== 'number') return false
  if (!normalizeLineRange(item.startLine, item.endLine)) return false
  if (typeof item.codeSnippet !== 'string') return false
  if (typeof item.body !== 'string' || item.body.trim() === '') return false
  if (typeof item.createdAt !== 'number' || !Number.isFinite(item.createdAt)) return false
  if (typeof item.updatedAt !== 'number' || !Number.isFinite(item.updatedAt)) return false
  if (item.changeSetId !== undefined && typeof item.changeSetId !== 'string') return false
  if (item.agentLabel !== undefined && typeof item.agentLabel !== 'string') return false
  return true
}

function groupByPath(comments: readonly DiffInlineComment[]): SessionCommentsMap {
  const map: Record<string, DiffInlineComment[]> = {}
  for (const comment of comments) {
    ;(map[comment.path] ??= []).push(comment)
  }
  return map
}

function flattenSessionMap(map: SessionCommentsMap | undefined): DiffInlineComment[] {
  if (!map) return []
  const out: DiffInlineComment[] = []
  for (const list of Object.values(map)) {
    out.push(...list)
  }
  return out
}

function loadPersistedSession(sessionId: string, now: number): SessionCommentsMap {
  const key = storageKey(sessionId)
  const raw = readStorage(key)
  if (!raw) return EMPTY_SESSION_MAP
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    writeStorage(key, null)
    return EMPTY_SESSION_MAP
  }
  if (typeof parsed !== 'object' || parsed === null) {
    writeStorage(key, null)
    return EMPTY_SESSION_MAP
  }
  const payload = parsed as Partial<PersistedPayload>
  if (
    typeof payload.savedAt !== 'number' ||
    !Number.isFinite(payload.savedAt) ||
    now - payload.savedAt > DIFF_COMMENTS_MAX_AGE_MS ||
    !Array.isArray(payload.comments)
  ) {
    writeStorage(key, null)
    return EMPTY_SESSION_MAP
  }
  const valid = payload.comments.filter((item) => isValidComment(item, sessionId))
  if (valid.length === 0) {
    writeStorage(key, null)
    return EMPTY_SESSION_MAP
  }
  return groupByPath(valid)
}

function persistSession(sessionId: string, map: SessionCommentsMap, now: number): void {
  const all = flattenSessionMap(map)
  if (all.length === 0) {
    writeStorage(storageKey(sessionId), null)
    return
  }
  const payload: PersistedPayload = { savedAt: now, comments: all }
  writeStorage(storageKey(sessionId), JSON.stringify(payload))
}

function omitKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const rest: Record<string, T> = {}
  for (const [k, v] of Object.entries(record)) {
    if (k !== key) rest[k] = v
  }
  return rest
}

function withSessionMap(
  bySession: Readonly<Record<string, SessionCommentsMap>>,
  sessionId: string,
  sessionMap: SessionCommentsMap,
): Readonly<Record<string, SessionCommentsMap>> {
  if (Object.keys(sessionMap).length === 0) return omitKey(bySession, sessionId)
  return { ...bySession, [sessionId]: sessionMap }
}

let seq = 0

export interface CreateDiffCommentsStoreOptions {
  readonly now?: () => number
  readonly nextId?: () => string
}

export function createDiffCommentsStore(
  options: CreateDiffCommentsStoreOptions = {},
): StoreApi<DiffCommentsState> {
  const now = options.now ?? (() => Date.now())
  const nextId =
    options.nextId ??
    (() => {
      seq += 1
      return `dc-${now()}-${seq}`
    })

  return createStore<DiffCommentsState>((set, get) => ({
    bySession: {},
    loadedSessions: {},

    ensureLoaded: (sessionId) => {
      if (!sessionId || get().loadedSessions[sessionId]) return
      const loaded = loadPersistedSession(sessionId, now())
      set((state) => ({
        loadedSessions: { ...state.loadedSessions, [sessionId]: true },
        bySession: withSessionMap(state.bySession, sessionId, state.bySession[sessionId] ?? loaded),
      }))
    },

    addComment: (input) => {
      const trimmedBody = input.body.trim().slice(0, DIFF_COMMENT_MAX_BODY_CHARS)
      const range = normalizeLineRange(input.startLine, input.endLine)
      if (!input.sessionId || !input.path || trimmedBody === '' || !range) return undefined

      get().ensureLoaded(input.sessionId)
      const ts = now()
      const comment: DiffInlineComment = {
        id: nextId(),
        sessionId: input.sessionId,
        path: input.path,
        source: input.source,
        ...(input.changeSetId ? { changeSetId: input.changeSetId } : {}),
        ...(input.agentLabel ? { agentLabel: input.agentLabel } : {}),
        side: input.side,
        startLine: range.startLine,
        endLine: range.endLine,
        codeSnippet: input.codeSnippet.slice(0, DIFF_COMMENT_MAX_SNIPPET_CHARS),
        body: trimmedBody,
        createdAt: ts,
        updatedAt: ts,
      }

      let updatedSession: SessionCommentsMap = EMPTY_SESSION_MAP
      set((state) => {
        const currentSession = state.bySession[input.sessionId] ?? EMPTY_SESSION_MAP
        const currentFile = currentSession[input.path] ?? EMPTY_DIFF_COMMENTS
        updatedSession = {
          ...currentSession,
          [input.path]: [...currentFile, comment],
        }
        return {
          bySession: { ...state.bySession, [input.sessionId]: updatedSession },
        }
      })
      persistSession(input.sessionId, updatedSession, ts)
      return comment
    },

    updateComment: (sessionId, path, id, body) => {
      const trimmedBody = body.trim().slice(0, DIFF_COMMENT_MAX_BODY_CHARS)
      if (trimmedBody === '') return false
      get().ensureLoaded(sessionId)

      const currentSession = get().bySession[sessionId]
      const currentFile = currentSession?.[path]
      if (!currentFile || !currentFile.some((c) => c.id === id)) return false

      const ts = now()
      const updatedSession: SessionCommentsMap = {
        ...currentSession!,
        [path]: currentFile.map((c) =>
          c.id === id ? { ...c, body: trimmedBody, updatedAt: ts } : c,
        ),
      }
      set((state) => ({ bySession: withSessionMap(state.bySession, sessionId, updatedSession) }))
      persistSession(sessionId, updatedSession, ts)
      return true
    },

    deleteComment: (sessionId, path, id) => {
      get().ensureLoaded(sessionId)
      const currentSession = get().bySession[sessionId]
      const currentFile = currentSession?.[path]
      if (!currentFile || !currentFile.some((c) => c.id === id)) return false

      const ts = now()
      const nextFile = currentFile.filter((c) => c.id !== id)
      const updatedSession: SessionCommentsMap =
        nextFile.length === 0
          ? omitKey(currentSession!, path)
          : { ...currentSession!, [path]: nextFile }
      set((state) => ({ bySession: withSessionMap(state.bySession, sessionId, updatedSession) }))
      persistSession(sessionId, updatedSession, ts)
      return true
    },

    clearFileComments: (sessionId, path) => {
      get().ensureLoaded(sessionId)
      const currentSession = get().bySession[sessionId]
      if (!currentSession?.[path]) return

      const ts = now()
      const updatedSession = omitKey(currentSession, path)
      set((state) => ({ bySession: withSessionMap(state.bySession, sessionId, updatedSession) }))
      persistSession(sessionId, updatedSession, ts)
    },

    clearSessionComments: (sessionId) => {
      set((state) => {
        if (!state.bySession[sessionId]) return state
        return { bySession: omitKey(state.bySession, sessionId) }
      })
      writeStorage(storageKey(sessionId), null)
    },

    getSessionComments: (sessionId) => {
      get().ensureLoaded(sessionId)
      return flattenSessionMap(get().bySession[sessionId])
    },

    reset: () => set({ bySession: {}, loadedSessions: {} }),
  }))
}

export const diffCommentsStore = createDiffCommentsStore()

/** 精细订阅单个文件的行内批注列表（其他文件变更时不触发重渲染）。 */
export function useFileDiffComments(
  sessionId: string,
  path: string,
  store: StoreApi<DiffCommentsState> = diffCommentsStore,
): readonly DiffInlineComment[] {
  useEffect(() => {
    store.getState().ensureLoaded(sessionId)
  }, [store, sessionId])
  return useStore(store, (s) => s.bySession[sessionId]?.[path] ?? EMPTY_DIFF_COMMENTS)
}

/** 订阅整个会话的全部行内批注列表。 */
export function useSessionDiffComments(
  sessionId: string,
  store: StoreApi<DiffCommentsState> = diffCommentsStore,
): readonly DiffInlineComment[] {
  useEffect(() => {
    store.getState().ensureLoaded(sessionId)
  }, [store, sessionId])
  const sessionMap = useStore(store, (s) => s.bySession[sessionId])
  return useMemo(() => flattenSessionMap(sessionMap), [sessionMap])
}

export interface DiffCardCommentsOptions {
  readonly source: DiffCommentSource
  readonly changeSetId?: string
  readonly agentLabel?: string
}

/** 构造可直接传给 `DiffCard.inlineComments` 的回调对象；无 `sessionId` 时返回 undefined。 */
export function useDiffCardComments(
  sessionId: string,
  path: string,
  options: DiffCardCommentsOptions,
  store: StoreApi<DiffCommentsState> = diffCommentsStore,
): DiffInlineCommentsProp | undefined {
  const comments = useFileDiffComments(sessionId, path, store)
  const { source, changeSetId, agentLabel } = options

  const onAdd = useCallback(
    (anchor: DiffCommentAnchor, codeSnippet: string, body: string) => {
      store.getState().addComment({
        sessionId,
        path,
        source,
        ...(changeSetId ? { changeSetId } : {}),
        ...(agentLabel ? { agentLabel } : {}),
        side: anchor.side,
        startLine: anchor.startLine,
        endLine: anchor.endLine,
        codeSnippet,
        body,
      })
    },
    [store, sessionId, path, source, changeSetId, agentLabel],
  )

  const onUpdate = useCallback(
    (id: string, body: string) => {
      store.getState().updateComment(sessionId, path, id, body)
    },
    [store, sessionId, path],
  )

  const onDelete = useCallback(
    (id: string) => {
      store.getState().deleteComment(sessionId, path, id)
    },
    [store, sessionId, path],
  )

  return useMemo(
    () => (sessionId ? { comments, onAdd, onUpdate, onDelete } : undefined),
    [sessionId, comments, onAdd, onUpdate, onDelete],
  )
}
