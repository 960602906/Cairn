/**
 * 跨面板共享的项目 Git 工作区未提交状态缓存与自动刷新钩子（ADR-0060）：
 * - 按当前 `window.cairn` 实例建立 `WeakMap` 缓存：生产环境下侧栏标签角标、首页卡片、Git 改动面板、
 *   文件树染色与 `FileViewer` 共享同一份请求与结果；单测每例替换 `window.cairn` 时自动隔离、零残留；
 * - 仅在响应指纹真正变化时通知订阅组件重绘，窗口切回焦点但磁盘无变化时零重渲染；
 * - 支持窗口获焦、会话轮次状态变化及显式 `refresh()` 触发静默同步。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitWorkingFile, GitWorkingStatusResult } from '@cairn/protocol'
import { getMainApi, type CairnBridge } from './api.js'

interface ProjectStatusEntry {
  data: GitWorkingStatusResult | undefined
  fingerprint: string | undefined
  inflight: Promise<GitWorkingStatusResult | undefined> | undefined
  loadedOnce: boolean
  listeners: Set<() => void>
}

const cachesByBridge = new WeakMap<CairnBridge, Map<string, ProjectStatusEntry>>()

const cacheKey = (projectId: string, sessionId?: string): string =>
  sessionId === undefined ? projectId : `${projectId}:${sessionId}`

function getEntry(bridge: CairnBridge, key: string): ProjectStatusEntry {
  let map = cachesByBridge.get(bridge)
  if (!map) {
    map = new Map()
    cachesByBridge.set(bridge, map)
  }
  let entry = map.get(key)
  if (!entry) {
    entry = {
      data: undefined,
      fingerprint: undefined,
      inflight: undefined,
      loadedOnce: false,
      listeners: new Set(),
    }
    map.set(key, entry)
  }
  return entry
}

function isValidWorkingStatus(value: unknown): value is GitWorkingStatusResult {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<GitWorkingStatusResult>
  return typeof candidate.isRepo === 'boolean' && Array.isArray(candidate.files)
}

export function refreshGitWorkingStatus(
  projectId: string | undefined,
  sessionId?: string | undefined,
): Promise<GitWorkingStatusResult | undefined> {
  const bridge = window.cairn
  const api = getMainApi()
  if (!projectId || !bridge || !api) return Promise.resolve(undefined)
  const entry = getEntry(bridge, cacheKey(projectId, sessionId))
  if (entry.inflight) return entry.inflight

  const task = api
    .request('project.gitWorkingStatus', {
      projectId,
      ...(sessionId === undefined ? {} : { sessionId }),
    })
    .then((res) => {
      entry.loadedOnce = true
      const next = isValidWorkingStatus(res) ? res : undefined
      const nextFp = next === undefined ? undefined : JSON.stringify(next)
      if (nextFp !== entry.fingerprint) {
        entry.data = next
        entry.fingerprint = nextFp
        for (const listener of entry.listeners) listener()
      }
      return entry.data
    })
    .catch(() => {
      entry.loadedOnce = true
      return entry.data
    })
    .finally(() => {
      entry.inflight = undefined
    })

  entry.inflight = task
  return task
}

export interface UseGitWorkingStatusOptions {
  readonly enabled?: boolean | undefined
  /** 会话状态或事件计数指纹；变化时自动刷新工作区状态（例如轮次完成或撤销改动后）。 */
  readonly refreshKey?: string | number | undefined
  /** worktree 会话传入后读取该会话工作区，而不是项目主目录。 */
  readonly sessionId?: string | undefined
}

export interface GitWorkingStatusHookResult {
  readonly status: GitWorkingStatusResult | undefined
  readonly loading: boolean
  readonly refresh: () => Promise<GitWorkingStatusResult | undefined>
}

export function useGitWorkingStatus(
  projectId: string | undefined,
  options: UseGitWorkingStatusOptions = {},
): GitWorkingStatusHookResult {
  const { enabled = true, refreshKey, sessionId } = options
  const [, bump] = useState(0)
  const [loading, setLoading] = useState(false)
  const prevRefreshKey = useRef(refreshKey)

  const bridge = window.cairn
  const entry =
    projectId && enabled && bridge ? getEntry(bridge, cacheKey(projectId, sessionId)) : undefined

  useEffect(() => {
    const currentBridge = window.cairn
    if (!projectId || !enabled || !currentBridge) return
    const key = cacheKey(projectId, sessionId)
    const target = getEntry(currentBridge, key)
    const notify = () => bump((n) => n + 1)
    target.listeners.add(notify)

    if (!target.loadedOnce && !target.inflight) {
      void refreshGitWorkingStatus(projectId, sessionId)
    }

    const onFocus = () => {
      void refreshGitWorkingStatus(projectId, sessionId)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      target.listeners.delete(notify)
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, projectId, sessionId])

  useEffect(() => {
    if (prevRefreshKey.current === refreshKey) return
    prevRefreshKey.current = refreshKey
    if (projectId && enabled) void refreshGitWorkingStatus(projectId, sessionId)
  }, [enabled, projectId, refreshKey, sessionId])

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      return await refreshGitWorkingStatus(projectId, sessionId)
    } finally {
      setLoading(false)
    }
  }, [projectId, sessionId])

  return {
    status: entry?.data,
    loading,
    refresh,
  }
}

/**
 * 由未提交文件列表推导文件树染色索引：
 * - `fileMap`：文件相对路径 → `GitWorkingFile`
 * - `dirtyDirs`：所有包含未提交子孙文件的祖先目录相对路径集合
 */
export function buildWorkingTreeDecorationMap(files: readonly GitWorkingFile[] | undefined): {
  readonly fileMap: ReadonlyMap<string, GitWorkingFile>
  readonly dirtyDirs: ReadonlySet<string>
} {
  const fileMap = new Map<string, GitWorkingFile>()
  const dirtyDirs = new Set<string>()
  if (!files || files.length === 0) return { fileMap, dirtyDirs }

  for (const file of files) {
    fileMap.set(file.path, file)
    const parts = file.path.split('/')
    for (let i = 1; i < parts.length; i += 1) {
      dirtyDirs.add(parts.slice(0, i).join('/'))
    }
  }
  return { fileMap, dirtyDirs }
}
