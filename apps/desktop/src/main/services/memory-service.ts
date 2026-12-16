/**
 * 记忆写入（M7-03，ADR-0019）：宿主的 `remember` 工具在这里落库并记事件，用户经界面确认或忽略。
 *
 * - 写入方式由 Agent 定义决定：`never` 拒绝；`propose` 写入 `proposed` 并等用户确认；
 *   `auto` 只有在该 Agent 配置为 `auto` **且** 用户在设置里打开“允许 Agent 自动记忆”时才直接写入，
 *   否则退回 `propose`（默认关闭，见 `SettingsPatch.agentAutoMemory`）。
 * - 范围必须在 Agent 声明的 `memory.scopes` 里；项目记忆归属会话所在项目，会话记忆归属当前会话。
 * - 条目记录来源（运行与 Agent），事件写进事件日志：`memory.proposed`、`memory.accepted`、
 *   `memory.rejected`（M7-04 的删除也复用 `memory.deleted`）。
 *
 * 不依赖 Electron。
 */
import { randomUUID } from 'node:crypto'
import { executeHybridRecall, type MemoryEmbeddingBridge } from './memory-embedding.js'
import { isNearDuplicate, memoryContentFingerprint, relatedStaleMemoryIds } from '@cairn/core'
import {
  RpcError,
  type AgentDefinition,
  type MemoryEntry,
  type MemoryScope,
  type MemoryProposalKind,
  type MemorySource,
  type MemoryStatus,
  type RunAgentRef,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'

export const MemoryErrorCode = {
  /** 条目不存在。 */
  NotFound: 'memory.not_found',
  /** Agent 没有开启记忆写入。 */
  Disabled: 'memory.disabled',
  /** 范围不在 Agent 声明的范围里。 */
  ScopeNotAllowed: 'memory.scope_not_allowed',
  /** 条目已经确认过，不能再次处理。 */
  AlreadyHandled: 'memory.already_handled',
  /** 只能更正已经生效（`active`）的条目；待确认的提议先由用户处理。 */
  NotActive: 'memory.not_active',
  /** 创建时范围与归属不匹配（会话/项目记忆缺少归属）。 */
  InvalidOwner: 'memory.invalid_owner',
  /** 无人值守运行没有用户可确认，`propose` 被拒绝。 */
  Unattended: 'memory.unattended',
  /** 用户曾拒绝相同内容的提议。 */
  RejectedDuplicate: 'memory.rejected_duplicate',
} as const

export interface RememberParams {
  readonly sessionId: string
  readonly runId: string
  readonly agent: RunAgentRef
  readonly scope: MemoryScope
  readonly content: string
  /** 交互运行才有用户确认；无人值守运行不能 `propose`（M10-02）。默认 interactive。 */
  readonly mode?: 'interactive' | 'unattended'
  /** 来源；`remember` 工具省略，自动提取传 `extract` / `compaction_extract`（M10-02）。 */
  readonly source?: MemorySource
  readonly correctsMemoryId?: string
  readonly proposalKind?: MemoryProposalKind
}

export interface RespondMemoryParams {
  /** 提议所在的会话；管理界面处理遗留提议时可以省略。 */
  readonly sessionId?: string | undefined
  readonly memoryId: string
  readonly action: 'accept' | 'reject'
}

export interface RememberedMemory {
  readonly memoryId: string
  readonly status: 'proposed' | 'active'
}

export interface ListMemoriesParams {
  readonly scope?: MemoryScope | undefined
  readonly status?: MemoryStatus | undefined
}

export interface UpdateMemoryParams {
  readonly memoryId: string
  readonly content: string
}

export interface DeleteMemoryParams {
  readonly memoryId: string
  /** 从某个会话的管理面板删除时给出：事件记到这个会话，卡片随之消失。 */
  readonly sessionId?: string | undefined
}

/** 用户在界面直接创建一条记忆（M10-01）。会话/项目范围必须给出归属。 */
export interface CreateMemoryParams {
  readonly scope: MemoryScope
  readonly content: string
  readonly sessionId?: string | undefined
  readonly projectId?: string | undefined
  readonly importance?: number | undefined
}

export interface PinMemoryParams {
  readonly memoryId: string
  readonly pinned: boolean
}

/** 模型通过 `forget` / `update_memory` 纠正记忆时，主进程按最新 Agent 定义再校验一次。 */
export interface ForgetMemoryParams {
  readonly sessionId: string
  readonly runId: string
  readonly agent: RunAgentRef
  readonly memoryId: string
}

export interface CorrectMemoryParams extends ForgetMemoryParams {
  readonly content: string
}

export interface CorrectedMemory {
  /** 新条目 id。 */
  readonly memoryId: string
  /** 被取代的旧条目 id。 */
  readonly supersededBy: string
  readonly status: 'proposed' | 'active'
}

/** `recall` 工具（M10-03）：按当前问题检索与本会话/项目相关的已确认记忆。 */
export interface RecallMemoryParams {
  readonly sessionId: string
  readonly agent: RunAgentRef
  readonly query: string
  /** 默认 5，上限 20。 */
  readonly limit?: number | undefined
}

/** 空闲巩固（M10-04）：合并近重复、给长期未用的低分条目降权。 */
export interface ConsolidateMemoryParams {
  /** 触发整理的会话；用于给合并事件一个归属，省略时全局整理。 */
  readonly sessionId?: string | undefined
  /** 超过这么久没有使用或更新才衰减，默认 90 天。 */
  readonly idleBeforeMs?: number | undefined
  /** 每次衰减的幅度，默认 0.1；最低保留 0.1。 */
  readonly decayStep?: number | undefined
}

export interface ConsolidationResult {
  /** 被合并进保留条目的数量。 */
  readonly merged: number
  /** 被降权的条目数量。 */
  readonly decayed: number
}

export interface MemoryServiceOptions {
  /** 记忆归属校验需要会话与项目；创建项目记忆时还会查项目是否存在。 */
  readonly storage: Pick<Storage, 'sessions' | 'projects' | 'memories'>
  readonly events: Pick<SessionEventService, 'publish'>
  readonly definition: (agent: RunAgentRef) => AgentDefinition | undefined
  /** 设置里是否打开“允许 Agent 自动记忆”；默认关闭。 */
  readonly autoWriteEnabled: () => boolean
  readonly embedding?: MemoryEmbeddingBridge
  readonly createId?: () => string
  readonly now?: () => number
}

export interface MemoryService {
  /** 按 Agent 的策略提议或直接写入；`never` 与不允许的范围报错。 */
  remember(params: RememberParams): RememberedMemory
  /** 用户确认或忽略一条提议。已经确认过的条目再次确认时什么也不做。 */
  respond(params: RespondMemoryParams): Record<string, never>
  /** 管理界面：列出全部条目，可按范围与状态筛选（M7-04）。 */
  list(params?: ListMemoriesParams): { readonly entries: MemoryEntry[] }
  /** 管理界面：编辑正文，更新时间随之变化。 */
  update(params: UpdateMemoryParams): { readonly entry: MemoryEntry }
  /** 管理界面：删除条目；会话上下文里的删除会让提议卡片一起消失。 */
  remove(params: DeleteMemoryParams): Record<string, never>
  /** 用户直接创建一条生效的记忆（M10-01）。 */
  create(params: CreateMemoryParams): { readonly entry: MemoryEntry }
  /** 钉选或取消钉选（M10-01）。 */
  pin(params: PinMemoryParams): { readonly entry: MemoryEntry }
  /** 模型按 id 遗忘（M10-01）：硬删除并发布 `memory.deleted`。 */
  forget(params: ForgetMemoryParams): { readonly memoryId: string }
  /**
   * 模型按 id 更正（M10-01）：新建一条同范围、同归属的生效条目，旧条目标 `supersededBy`，
   * 之后旧条不再注入；发布 `memory.accepted`（`origin: correct`）。
   */
  correct(params: CorrectMemoryParams): CorrectedMemory
  /**
   * 按查询检索当前会话/项目可读的已确认记忆（M10-03）；结果计入 `useCount` / `lastUsedAt`。
   * 与 `list` 相同的范围隔离：跨项目与其他会话的条目返回不了。
   */
  recall(params: RecallMemoryParams): { readonly entries: MemoryEntry[] }
  /** 混合检索（ADR-0062 可选嵌入路径）：FTS5 + 本地向量 RRF 融合，失败静默退回 FTS5。 */
  recallHybrid(params: RecallMemoryParams): Promise<{ readonly entries: MemoryEntry[] }>
  /**
   * 空闲巩固（M10-04）：同范围同归属的近似重复条目合并到保留条目（`supersededBy`），
   * 长期未使用且 importance 低的条目逐步降权；钉选条目不衰减。
   */
  consolidate(params?: ConsolidateMemoryParams): ConsolidationResult
}

export function createMemoryService(options: MemoryServiceOptions): MemoryService {
  const createId = options.createId ?? randomUUID
  const now = options.now ?? Date.now

  /** 按最新 Agent 定义取写入策略；未配置或 `never` 时拒绝（工具列表可能来自旧定义）。 */
  function writablePolicy(agent: RunAgentRef) {
    const policy = options.definition(agent)?.memory
    if (!policy || policy.write === 'never') {
      throw new RpcError(MemoryErrorCode.Disabled, { agentId: agent.id })
    }
    return policy
  }

  function requireSession(sessionId: string) {
    const session = options.storage.sessions.get(sessionId)
    if (!session) throw new RpcError('storage.not_found', { sessionId })
    return session
  }

  function recallFts({ sessionId, agent, query, limit }: RecallMemoryParams) {
    const policy = options.definition(agent)?.memory
    if (!policy || policy.scopes.length === 0)
      throw new RpcError(MemoryErrorCode.Disabled, { agentId: agent.id })
    const session = requireSession(sessionId)
    const entries = options.storage.memories.search({
      query,
      sessionId,
      projectId: session.projectId,
      scopes: policy.scopes,
      limit: Math.min(20, Math.max(1, limit ?? 5)),
    })
    const ids = entries.map((e) => e.memoryId)
    options.storage.memories.touchUsage(ids, now())
    return { entries, projectId: session.projectId, scopes: policy.scopes }
  }

  /**
   * 按 id 取一条模型可见的记忆：范围必须在 Agent 声明里，会话/项目归属必须与当前会话一致。
   * 跨会话或跨项目的条目按不存在处理，避免泄漏。
   */
  function visibleEntry(sessionId: string, memoryId: string, scopes: readonly MemoryScope[]) {
    const session = requireSession(sessionId)
    const entry = options.storage.memories.get(memoryId)
    if (!entry) throw new RpcError(MemoryErrorCode.NotFound, { memoryId })
    if (!scopes.includes(entry.scope)) {
      throw new RpcError(MemoryErrorCode.ScopeNotAllowed, {
        scope: entry.scope,
        scopes: scopes.join(','),
      })
    }
    if (entry.scope === 'session' && entry.sessionId !== sessionId)
      throw new RpcError(MemoryErrorCode.NotFound, { memoryId })
    if (entry.scope === 'project' && entry.projectId !== session.projectId)
      throw new RpcError(MemoryErrorCode.NotFound, { memoryId })
    return entry
  }

  function rejectionKey(
    scope: MemoryScope,
    content: string,
    sessionId?: string,
    projectId?: string,
  ) {
    return {
      scope,
      contentHash: memoryContentFingerprint(content),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(projectId === undefined ? {} : { projectId }),
    }
  }

  function ownerActiveEntries(entry: Pick<MemoryEntry, 'scope' | 'sessionId' | 'projectId'>) {
    return options.storage.memories
      .list({
        ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
        ...(entry.projectId === undefined ? {} : { projectId: entry.projectId }),
        status: 'active',
      })
      .filter((row) => row.scope === entry.scope)
  }

  function supersedeStaleRelated(params: {
    readonly entry: MemoryEntry
    readonly newId: string
    readonly previousContent: string
    readonly updatedContent: string
    readonly sessionId: string
    readonly runId: string
  }) {
    const staleIds = relatedStaleMemoryIds(
      ownerActiveEntries(params.entry).map((row) => ({
        memoryId: row.memoryId,
        content: row.content,
        updatedAt: row.updatedAt,
      })),
      params.entry.memoryId,
      params.previousContent,
      params.updatedContent,
    )
    for (const staleId of staleIds) {
      options.storage.memories.supersede(staleId, params.newId)
      options.events.publish([
        {
          v: 1,
          sessionId: params.sessionId,
          runId: params.runId,
          ts: now(),
          type: 'memory.merged',
          payload: { memoryId: staleId, mergedInto: params.newId },
        },
      ])
    }
  }

  function applyCorrectionSupersession(params: {
    readonly correctsMemoryId: string
    readonly memoryId: string
    readonly trimmed: string
    readonly sessionId: string
    readonly runId: string
  }) {
    const previous = options.storage.memories.get(params.correctsMemoryId)
    if (!previous) return
    options.storage.memories.supersede(params.correctsMemoryId, params.memoryId)
    supersedeStaleRelated({
      entry: previous,
      newId: params.memoryId,
      previousContent: previous.content,
      updatedContent: params.trimmed,
      sessionId: params.sessionId,
      runId: params.runId,
    })
  }

  function writeIsAuto(
    agent: RunAgentRef,
    source?: MemorySource,
    scope?: MemoryScope,
    correctsMemoryId?: string,
  ): boolean {
    const policy = options.definition(agent)?.memory
    if (policy?.write === 'auto' && options.autoWriteEnabled()) return true
    // 后台自动提取：项目级新增事实风险低且可在记忆面板随时编辑/删除，直接生效；
    // 全局级、会话级或覆盖既有记忆的更正需在记忆面板静默待审批。
    return (
      (source === 'extract' || source === 'compaction_extract') &&
      scope === 'project' &&
      correctsMemoryId === undefined
    )
  }

  const service: MemoryService = {
    remember({
      sessionId,
      runId,
      agent,
      scope,
      content,
      mode = 'interactive',
      source,
      correctsMemoryId,
      proposalKind,
    }) {
      const policy = options.definition(agent)?.memory
      if (!policy || policy.write === 'never') {
        throw new RpcError(MemoryErrorCode.Disabled, { agentId: agent.id })
      }
      if (!policy.scopes.includes(scope)) {
        throw new RpcError(MemoryErrorCode.ScopeNotAllowed, {
          scope,
          scopes: policy.scopes.join(','),
        })
      }
      const isBackgroundExtract = source === 'extract' || source === 'compaction_extract'
      const auto = writeIsAuto(agent, source, scope, correctsMemoryId)
      // 无人值守运行没有用户可确认提议：只有 auto 全开启时才能写（M10-02）。
      if (mode === 'unattended' && !auto) {
        throw new RpcError(MemoryErrorCode.Unattended, { agentId: agent.id })
      }
      const session = options.storage.sessions.get(sessionId)
      if (!session) throw new RpcError('storage.not_found', { sessionId })
      const trimmed = content.trim()
      const ownerSessionId = scope === 'session' ? sessionId : undefined
      const ownerProjectId = scope === 'project' ? session.projectId : undefined
      if (
        options.storage.memories.isRejected(
          rejectionKey(scope, trimmed, ownerSessionId, ownerProjectId),
        )
      ) {
        throw new RpcError(MemoryErrorCode.RejectedDuplicate, { scope })
      }
      const memoryId = createId()
      const kind = proposalKind ?? (correctsMemoryId === undefined ? 'create' : 'correct')
      options.storage.memories.propose({
        memoryId,
        scope,
        content: trimmed,
        ...(scope === 'session' ? { sessionId } : {}),
        ...(scope === 'project' ? { projectId: session.projectId } : {}),
        sourceRunId: runId,
        sourceAgentId: agent.id,
        ...(source === undefined ? {} : { source }),
        ...(correctsMemoryId === undefined ? {} : { correctsMemoryId }),
        proposalKind: kind,
      })
      if (auto) {
        options.storage.memories.confirm(memoryId)
        if (correctsMemoryId !== undefined && kind === 'correct') {
          applyCorrectionSupersession({
            correctsMemoryId,
            memoryId,
            trimmed,
            sessionId,
            runId,
          })
        }
        options.events.publish([
          {
            v: 1,
            sessionId,
            runId,
            ts: now(),
            type: 'memory.accepted',
            payload: {
              memoryId,
              scope,
              content: trimmed,
              origin: correctsMemoryId === undefined ? 'auto' : 'correct',
            },
          },
        ])
        return { memoryId, status: 'active' }
      }
      // propose 写入时更正仍要立即取代陈旧进度，否则下一轮仍会注入过时「下一步」。
      if (correctsMemoryId !== undefined && kind === 'correct') {
        applyCorrectionSupersession({
          correctsMemoryId,
          memoryId,
          trimmed,
          sessionId,
          runId,
        })
      }
      options.events.publish([
        {
          v: 1,
          sessionId,
          runId,
          ts: now(),
          type: 'memory.proposed',
          payload: {
            memoryId,
            scope,
            content: content.trim(),
            sourceAgentId: agent.id,
            ...(isBackgroundExtract ? { silent: true } : {}),
          },
        },
      ])
      return { memoryId, status: 'proposed' }
    },

    list({ scope, status } = {}) {
      return {
        entries: options.storage.memories.listAll({
          ...(scope === undefined ? {} : { scope }),
          ...(status === undefined ? {} : { status }),
        }),
      }
    },

    update({ memoryId, content }) {
      if (!options.storage.memories.get(memoryId)) {
        throw new RpcError(MemoryErrorCode.NotFound, { memoryId })
      }
      return { entry: options.storage.memories.update(memoryId, content) }
    },

    remove({ memoryId, sessionId }) {
      const existing = options.storage.memories.get(memoryId)
      if (!existing) throw new RpcError(MemoryErrorCode.NotFound, { memoryId })
      const entry = options.storage.memories.delete(memoryId)
      // 会话范围的条目知道自己在哪个会话；项目与全局条目没有会话，只能改存储。
      const target = sessionId ?? (entry.scope === 'session' ? entry.sessionId : undefined)
      if (target !== undefined) {
        options.events.publish([
          {
            v: 1,
            sessionId: target,
            runId: entry.sourceRunId ?? target,
            ts: now(),
            type: 'memory.deleted',
            payload: { memoryId, scope: entry.scope },
          },
        ])
      }
      return {}
    },

    create({ scope, content, sessionId, projectId, importance }) {
      let ownerSessionId: string | undefined
      let ownerProjectId: string | undefined
      if (scope === 'session') {
        if (sessionId === undefined) {
          throw new RpcError(MemoryErrorCode.InvalidOwner, { scope })
        }
        requireSession(sessionId)
        ownerSessionId = sessionId
      } else if (scope === 'project') {
        if (projectId === undefined) {
          throw new RpcError(MemoryErrorCode.InvalidOwner, { scope })
        }
        if (!options.storage.projects.get(projectId)) {
          throw new RpcError('storage.not_found', { projectId })
        }
        ownerProjectId = projectId
      }
      const entry = options.storage.memories.create({
        memoryId: createId(),
        scope,
        content: content.trim(),
        ...(ownerSessionId === undefined ? {} : { sessionId: ownerSessionId }),
        ...(ownerProjectId === undefined ? {} : { projectId: ownerProjectId }),
        ...(importance === undefined ? {} : { importance }),
        source: 'user',
      })
      return { entry }
    },

    pin({ memoryId, pinned }) {
      if (!options.storage.memories.get(memoryId)) {
        throw new RpcError(MemoryErrorCode.NotFound, { memoryId })
      }
      return { entry: options.storage.memories.pin(memoryId, pinned) }
    },

    forget({ sessionId, runId, agent, memoryId }) {
      // 按最新 Agent 定义再校验一次范围与归属（工具列表可能来自旧定义）。
      const policy = writablePolicy(agent)
      const entry = visibleEntry(sessionId, memoryId, policy.scopes)
      if (!writeIsAuto(agent)) {
        const proposalId = createId()
        options.storage.memories.propose({
          memoryId: proposalId,
          scope: entry.scope,
          content: entry.content,
          ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
          ...(entry.projectId === undefined ? {} : { projectId: entry.projectId }),
          sourceRunId: runId,
          sourceAgentId: agent.id,
          correctsMemoryId: memoryId,
          proposalKind: 'forget',
        })
        options.events.publish([
          {
            v: 1,
            sessionId,
            runId,
            ts: now(),
            type: 'memory.proposed',
            payload: {
              memoryId: proposalId,
              scope: entry.scope,
              content: entry.content,
              sourceAgentId: agent.id,
            },
          },
        ])
        return { memoryId: proposalId }
      }
      options.storage.memories.delete(memoryId)
      options.events.publish([
        {
          v: 1,
          sessionId,
          runId,
          ts: now(),
          type: 'memory.deleted',
          payload: { memoryId, scope: entry.scope },
        },
      ])
      return { memoryId }
    },

    correct({ sessionId, runId, agent, memoryId, content }) {
      const policy = writablePolicy(agent)
      const entry = visibleEntry(sessionId, memoryId, policy.scopes)
      // 只更正已经生效的条目；待确认的提议由用户确认或忽略，避免绕过确认闸门。
      if (entry.status !== 'active') {
        throw new RpcError(MemoryErrorCode.NotActive, { memoryId })
      }
      const trimmed = content.trim()
      if (!writeIsAuto(agent)) {
        const proposed = service.remember({
          sessionId,
          runId,
          agent,
          scope: entry.scope,
          content: trimmed,
          correctsMemoryId: memoryId,
          proposalKind: 'correct',
        })
        return { memoryId: proposed.memoryId, supersededBy: memoryId, status: proposed.status }
      }
      const newId = createId()
      const created = options.storage.memories.create({
        memoryId: newId,
        scope: entry.scope,
        content: trimmed,
        ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
        ...(entry.projectId === undefined ? {} : { projectId: entry.projectId }),
        importance: entry.importance,
        source: 'remember',
      })
      options.storage.memories.supersede(memoryId, newId)
      supersedeStaleRelated({
        entry,
        newId,
        previousContent: entry.content,
        updatedContent: trimmed,
        sessionId,
        runId,
      })
      options.events.publish([
        {
          v: 1,
          sessionId,
          runId,
          ts: now(),
          type: 'memory.accepted',
          payload: {
            memoryId: newId,
            scope: created.scope,
            content: created.content,
            origin: 'correct',
          },
        },
      ])
      return { memoryId: newId, supersededBy: memoryId, status: 'active' }
    },

    recall(params) {
      return { entries: recallFts(params).entries }
    },

    async recallHybrid(params) {
      const fts = recallFts(params)
      return executeHybridRecall({
        bridge: options.embedding,
        ftsRecall: () => ({ entries: fts.entries }),
        allActive: () => options.storage.memories.listAll({ status: 'active' }),
        touchUsage: (ids) => options.storage.memories.touchUsage(ids, now()),
        sessionId: params.sessionId,
        projectId: fts.projectId,
        scopes: fts.scopes,
        query: params.query,
        limit: params.limit,
      })
    },

    consolidate(params = {}) {
      const at = now()
      const idleBefore = params.idleBeforeMs ?? 90 * 24 * 60 * 60 * 1000
      const decayStep = params.decayStep ?? 0.1
      const score = (entry: MemoryEntry): readonly number[] => [
        Number(entry.pinned),
        entry.importance,
        entry.useCount,
        entry.lastUsedAt ?? 0,
        entry.updatedAt,
      ]
      const better = (left: MemoryEntry, right: MemoryEntry): number => {
        const a = score(left)
        const b = score(right)
        for (let index = 0; index < a.length; index += 1) {
          if (a[index] !== b[index]) return b[index]! - a[index]!
        }
        return 0
      }

      const groups = new Map<string, MemoryEntry[]>()
      for (const entry of options.storage.memories.listAll({ status: 'active' })) {
        const key = `${entry.scope}\u0000${entry.sessionId ?? ''}\u0000${entry.projectId ?? ''}`
        groups.set(key, [...(groups.get(key) ?? []), entry])
      }

      let merged = 0
      for (const group of groups.values()) {
        const kept: MemoryEntry[] = []
        for (const entry of [...group].sort(better)) {
          const index = kept.findIndex((keeper) => isNearDuplicate(keeper.content, entry.content))
          if (index === -1) {
            kept.push(entry)
            continue
          }
          let keeper = kept[index]!
          options.storage.memories.supersede(entry.memoryId, keeper.memoryId)
          if (entry.pinned && !keeper.pinned)
            keeper = options.storage.memories.pin(keeper.memoryId, true)
          if (entry.importance > keeper.importance) {
            keeper = options.storage.memories.setImportance(keeper.memoryId, entry.importance)
          }
          kept[index] = keeper
          merged += 1
          const eventSession = keeper.sessionId ?? entry.sessionId ?? params.sessionId
          if (eventSession !== undefined) {
            options.events.publish([
              {
                v: 1,
                sessionId: eventSession,
                runId: params.sessionId ?? eventSession,
                ts: at,
                type: 'memory.merged',
                payload: { memoryId: entry.memoryId, mergedInto: keeper.memoryId },
              },
            ])
          }
        }
      }

      let decayed = 0
      for (const entry of options.storage.memories.listAll({ status: 'active' })) {
        if (entry.pinned || entry.importance <= 0.1) continue
        const lastTouched = entry.lastUsedAt ?? entry.updatedAt
        if (lastTouched >= at - idleBefore) continue
        const next = Math.max(0.1, Math.round((entry.importance - decayStep) * 100) / 100)
        if (next >= entry.importance) continue
        options.storage.memories.setImportance(entry.memoryId, next)
        decayed += 1
      }

      return { merged, decayed }
    },

    respond({ sessionId, memoryId, action }) {
      const entry = options.storage.memories.get(memoryId)
      if (!entry) throw new RpcError(MemoryErrorCode.NotFound, { memoryId })
      // 入口只能处理还没确认的提议；已经确认的再点一次是界面重复提交，不算错误。
      if (entry.status === 'active') {
        if (action === 'accept') return {}
        throw new RpcError(MemoryErrorCode.AlreadyHandled, { memoryId })
      }
      // 事件属于提议它的那一轮；旧条目没有来源运行时退回会话 id（与检查点事件的做法一致）。
      // 管理界面处理项目 / 全局的遗留提议时没有会话可发事件，只更新存储。
      const eventSessionId = sessionId ?? entry.sessionId
      if (action === 'accept') {
        if (entry.proposalKind === 'forget' && entry.correctsMemoryId !== undefined) {
          const target = options.storage.memories.get(entry.correctsMemoryId)
          if (target) options.storage.memories.delete(entry.correctsMemoryId)
          options.storage.memories.delete(memoryId)
          if (eventSessionId !== undefined && target) {
            options.events.publish([
              {
                v: 1,
                sessionId: eventSessionId,
                runId: entry.sourceRunId ?? eventSessionId,
                ts: now(),
                type: 'memory.deleted',
                payload: { memoryId: entry.correctsMemoryId, scope: target.scope },
              },
            ])
          }
          return {}
        }
        options.storage.memories.confirm(memoryId)
        if (entry.proposalKind === 'correct' && entry.correctsMemoryId !== undefined) {
          const previous = options.storage.memories.get(entry.correctsMemoryId)
          if (previous && previous.supersededBy !== memoryId) {
            applyCorrectionSupersession({
              correctsMemoryId: entry.correctsMemoryId,
              memoryId,
              trimmed: entry.content,
              sessionId: eventSessionId ?? sessionId ?? 'unknown',
              runId: entry.sourceRunId ?? eventSessionId ?? sessionId ?? 'unknown',
            })
          }
        }
        if (eventSessionId !== undefined) {
          options.events.publish([
            {
              v: 1,
              sessionId: eventSessionId,
              runId: entry.sourceRunId ?? eventSessionId,
              ts: now(),
              type: 'memory.accepted',
              payload: {
                memoryId,
                scope: entry.scope,
                content: entry.content,
                origin: entry.proposalKind === 'correct' ? 'correct' : 'propose',
              },
            },
          ])
        }
        return {}
      }
      options.storage.memories.recordRejection(
        rejectionKey(entry.scope, entry.content, entry.sessionId, entry.projectId),
        now(),
      )
      if (entry.proposalKind === 'correct') {
        options.storage.memories.clearSupersessionBy(memoryId)
      }
      options.storage.memories.delete(memoryId)
      if (eventSessionId !== undefined) {
        options.events.publish([
          {
            v: 1,
            sessionId: eventSessionId,
            runId: entry.sourceRunId ?? eventSessionId,
            ts: now(),
            type: 'memory.rejected',
            payload: { memoryId },
          },
        ])
      }
      return {}
    },
  }
  return service
}
