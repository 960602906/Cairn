/** 内存存储：项目/会话之外的只读与事件仓储（M11-06 从 memory.ts 拆出）。 */
import { isLiveEventType, type FileChangeStatus, EventTypes } from '@cairn/protocol'
import type { FileChangeRecord, McpServerRecord, SessionListHeadEvent } from './types.js'
import { mcpToolKey, prefKey, type MemoryDeps } from './memory-state.js'
import { StorageError, StorageErrorCode, type Storage } from './types.js'

export function createProvidersStore(deps: MemoryDeps): Storage['providers'] {
  return {
    list: () => deps.copy(deps.live().providers),
    get(providerId) {
      const config = deps.live().providers.find((p) => p.id === providerId)
      return config && deps.copy(config)
    },
    replaceAll(configs) {
      const s = deps.live()
      const seen = new Set<string>()
      for (const config of configs) {
        if (seen.has(config.id)) {
          throw new StorageError(StorageErrorCode.Conflict, { providerId: config.id })
        }
        seen.add(config.id)
      }
      s.providers = deps.copy([...configs])
    },
  }
}

export function createEventsStore(deps: MemoryDeps): Storage['events'] {
  return {
    append(events) {
      deps.transaction(() => {
        const s = deps.live()
        const touched = new Set<string>()
        for (const event of events) {
          if (isLiveEventType(event.type)) {
            throw new StorageError(StorageErrorCode.InvalidEvent, {
              type: event.type,
              seq: event.seq,
            })
          }
          if (!s.sessions.has(event.sessionId)) {
            throw new StorageError(StorageErrorCode.InvalidEvent, { sessionId: event.sessionId })
          }
          const list = s.events.get(event.sessionId) ?? []
          const last = list.at(-1)?.seq ?? 0
          if (event.seq <= last) {
            throw new StorageError(StorageErrorCode.SeqConflict, {
              sessionId: event.sessionId,
              after: last,
              actual: event.seq,
            })
          }
          list.push(deps.copy(event))
          s.events.set(event.sessionId, list)
          touched.add(event.sessionId)
        }
        // M12-07：任意持久化事件都可能改变列表头；统一标脏，列表读取时再重建。
        for (const sessionId of touched) {
          const existing = s.sessionListHeads.get(sessionId)
          s.sessionListHeads.set(sessionId, {
            ...(existing ?? { sessionId, crash: false }),
            dirty: true,
          })
        }
      })
    },
    readAfter(sessionId, afterSeq, limit) {
      const list = deps.live().events.get(sessionId) ?? []
      // seq 严格递增但可能有空缺
      const after = list.filter((e) => e.seq > afterSeq)
      return (limit === undefined ? after : after.slice(0, Math.max(0, limit))).map(deps.copy)
    },
    readTypes(sessionId, types, limit) {
      const list = deps.live().events.get(sessionId) ?? []
      const found = list.filter((e) => types.includes(e.type))
      return (limit === undefined ? found : found.slice(0, Math.max(0, limit))).map(deps.copy)
    },
    readTypesForSessions(sessionIds, types) {
      const ids = new Set(sessionIds)
      return [...deps.live().events.values()]
        .flat()
        .filter((event) => ids.has(event.sessionId) && types.includes(event.type))
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId, 'en') || a.seq - b.seq)
        .map(deps.copy)
    },
    readSessionListHeads(sessionIds, types) {
      const ids = new Set(sessionIds)
      return [...deps.live().events.values()]
        .flat()
        .filter((event) => ids.has(event.sessionId) && types.includes(event.type))
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId, 'en') || a.seq - b.seq)
        .map((event) => {
          const payload = event.payload as {
            team?: SessionListHeadEvent['team']
            to?: SessionListHeadEvent['to']
            planId?: unknown
          }
          const team = payload.team ?? undefined
          const to = payload.to ?? undefined
          const planId = typeof payload.planId === 'string' ? payload.planId : undefined
          return {
            sessionId: event.sessionId,
            seq: event.seq,
            type: event.type,
            runId: event.runId,
            ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
            ...(team === undefined ? {} : { team }),
            ...(to === undefined ? {} : { to }),
            ...(planId === undefined ? {} : { planId }),
          }
        })
    },
    readTurn(sessionId, completedSeq) {
      const list = deps.live().events.get(sessionId) ?? []
      const boundary =
        list
          .filter(
            (event) =>
              event.seq < completedSeq &&
              event.parentRunId === undefined &&
              (event.type === EventTypes.TURN_COMPLETED ||
                event.type === EventTypes.TURN_FAILED ||
                event.type === EventTypes.TURN_ABORTED),
          )
          .at(-1)?.seq ?? 0
      return list
        .filter((event) => event.seq > boundary && event.seq <= completedSeq)
        .map(deps.copy)
    },
    maxSeq(sessionId) {
      return deps.live().events.get(sessionId)?.at(-1)?.seq ?? 0
    },
    count() {
      let total = 0
      for (const list of deps.live().events.values()) total += list.length
      return total
    },
  }
}

export function createChangesStore(deps: MemoryDeps): Storage['changes'] {
  return {
    create(input) {
      const s = deps.live()
      if (!s.sessions.has(input.sessionId)) {
        throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
      }
      if (s.changes.has(input.changeId)) {
        throw new StorageError(StorageErrorCode.Conflict, { changeId: input.changeId })
      }
      if (input.revertOf !== undefined && !s.changes.has(input.revertOf)) {
        throw new StorageError(StorageErrorCode.NotFound, { changeId: input.revertOf })
      }
      const record: FileChangeRecord = {
        ...deps.copy(input),
        status: 'pending',
        hunks: input.hunks.map((h) => ({ ...h, status: 'pending' as const })),
        createdAt: deps.now(),
      }
      s.changes.set(record.changeId, record)
      return deps.copy(record)
    },
    get(changeId) {
      const record = deps.live().changes.get(changeId)
      return record && deps.copy(record)
    },
    list(sessionId) {
      return [...deps.live().changes.values()]
        .filter((c) => c.sessionId === sessionId)
        .map(deps.copy)
    },
    setStatus(changeId, status) {
      const s = deps.live()
      const record = s.changes.get(changeId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { changeId })
      const next = { ...record, status, hunks: record.hunks.map((h) => ({ ...h, status })) }
      s.changes.set(changeId, next)
      return deps.copy(next)
    },
    setHunkStatus(changeId, hunkIndex, status) {
      const s = deps.live()
      const record = s.changes.get(changeId)
      const hunk = record?.hunks[hunkIndex]
      if (!record || !Number.isInteger(hunkIndex) || hunkIndex < 0 || !hunk) {
        throw new StorageError(StorageErrorCode.NotFound, { changeId, hunkIndex })
      }
      const hunks = record.hunks.map((item, index) =>
        index === hunkIndex ? { ...item, status } : item,
      )
      const allReverted = hunks.every((item) => item.status === 'reverted')
      const nextStatus: FileChangeStatus = allReverted
        ? 'reverted'
        : record.status === 'reverted'
          ? 'pending'
          : record.status
      const next = { ...record, status: nextStatus, hunks }
      s.changes.set(changeId, next)
      return deps.copy(next)
    },
  }
}

export function createSkillPrefsStore(deps: MemoryDeps): Storage['skillPrefs'] {
  return {
    get(scope, source, name) {
      const pref = deps.live().skillPrefs.get(prefKey(scope, source, name))
      return pref && deps.copy(pref)
    },
    list(scope) {
      return [...deps.live().skillPrefs.values()]
        .filter((pref) => pref.scope === scope)
        .map(deps.copy)
    },
    set(pref) {
      const record = deps.copy(pref)
      deps.live().skillPrefs.set(prefKey(pref.scope, pref.source, pref.name), record)
      return deps.copy(record)
    },
    delete(scope, source, name) {
      deps.live().skillPrefs.delete(prefKey(scope, source, name))
    },
  }
}

export function createMcpServersStore(deps: MemoryDeps): Storage['mcpServers'] {
  return {
    list: () => [...deps.live().mcpServers.values()].map(deps.copy),
    get(serverId) {
      const record = deps.live().mcpServers.get(serverId)
      return record && deps.copy(record)
    },
    create(input) {
      const s = deps.live()
      if (s.mcpServers.has(input.serverId)) {
        throw new StorageError(StorageErrorCode.Conflict, { serverId: input.serverId })
      }
      const at = deps.now()
      const record: McpServerRecord = {
        serverId: input.serverId,
        name: input.name,
        kind: input.kind,
        ...(input.command === undefined ? {} : { command: input.command }),
        args: [...(input.args ?? [])],
        ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        ...(input.url === undefined ? {} : { url: input.url }),
        auth: input.auth ?? 'none',
        ...(input.headerName === undefined ? {} : { headerName: input.headerName }),
        ...(input.credentialRef === undefined ? {} : { credentialRef: input.credentialRef }),
        env: deps.copy([...(input.env ?? [])]),
        enabled: input.enabled !== false,
        createdAt: at,
        updatedAt: at,
      }
      s.mcpServers.set(record.serverId, record)
      return deps.copy(record)
    },
    update(serverId, patch) {
      const s = deps.live()
      const current = s.mcpServers.get(serverId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { serverId })
      const next: McpServerRecord = {
        ...current,
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.kind === undefined ? {} : { kind: patch.kind }),
        ...(patch.command === undefined
          ? {}
          : patch.command === null
            ? { command: undefined }
            : { command: patch.command }),
        ...(patch.args === undefined ? {} : { args: [...patch.args] }),
        ...(patch.cwd === undefined
          ? {}
          : patch.cwd === null
            ? { cwd: undefined }
            : { cwd: patch.cwd }),
        ...(patch.url === undefined
          ? {}
          : patch.url === null
            ? { url: undefined }
            : { url: patch.url }),
        ...(patch.auth === undefined ? {} : { auth: patch.auth }),
        ...(patch.headerName === undefined
          ? {}
          : patch.headerName === null
            ? { headerName: undefined }
            : { headerName: patch.headerName }),
        ...(patch.credentialRef === undefined
          ? {}
          : patch.credentialRef === null
            ? { credentialRef: undefined }
            : { credentialRef: patch.credentialRef }),
        ...(patch.env === undefined ? {} : { env: deps.copy([...patch.env]) }),
        ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
        updatedAt: deps.now(),
      }
      s.mcpServers.set(serverId, next)
      return deps.copy(next)
    },
    remove(serverId) {
      const s = deps.live()
      if (!s.mcpServers.delete(serverId)) {
        throw new StorageError(StorageErrorCode.NotFound, { serverId })
      }
      for (const [key, pref] of s.mcpToolPrefs) {
        if (pref.serverId === serverId) s.mcpToolPrefs.delete(key)
      }
    },
  }
}

export function createMcpToolPrefsStore(deps: MemoryDeps): Storage['mcpToolPrefs'] {
  return {
    get(serverId, name) {
      const pref = deps.live().mcpToolPrefs.get(mcpToolKey(serverId, name))
      return pref && deps.copy(pref)
    },
    list(serverId) {
      return [...deps.live().mcpToolPrefs.values()]
        .filter((pref) => pref.serverId === serverId)
        .map(deps.copy)
    },
    set(pref) {
      const s = deps.live()
      if (!s.mcpServers.has(pref.serverId)) {
        throw new StorageError(StorageErrorCode.NotFound, { serverId: pref.serverId })
      }
      const record = deps.copy(pref)
      s.mcpToolPrefs.set(mcpToolKey(pref.serverId, pref.name), record)
      return deps.copy(record)
    },
    deleteForServer(serverId) {
      const s = deps.live()
      for (const [key, pref] of s.mcpToolPrefs) {
        if (pref.serverId === serverId) s.mcpToolPrefs.delete(key)
      }
    },
  }
}
