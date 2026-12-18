/**
 * 会话的回退、计划与压缩命令（编辑重发、重新生成、删除一轮、批准 / 重写计划、压缩、简报）。
 *
 * 从 `session-manager-commands.ts` 拆出，保持单文件可读；所需状态由 `SessionPlanCommandsContext` 注入。
 */
import {
  applyStepTitles,
  approvedPlanMessage,
  compactionEventPayload,
  compactConversation,
  coveredSeqRange,
  openGoal,
  rebuildHistory,
  rootRun,
  type SessionView,
} from '@cairn/core'
import { RpcError, taskListIdForPlan, type UnsequencedEvent, EventTypes } from '@cairn/protocol'
import type { SessionRecord } from '@cairn/storage'
import { latestBrief } from './brief.js'
import {
  SessionErrorCode,
  type PendingPrompt,
  type RunPrompt,
  type SessionManager,
  type SessionManagerOptions,
  type Slot,
} from './session-manager-types.js'

type EventHeader = Omit<UnsequencedEvent, 'type' | 'payload'>

export interface SessionPlanCommandsContext {
  readonly options: SessionManagerOptions
  readonly events: SessionManagerOptions['events']
  readonly slots: Map<string, Slot>
  readonly waiting: Map<string, PendingPrompt>
  readonly now: () => number
  readonly isClosed: () => boolean
  readonly onError: (error: unknown) => void
  readonly getView: (sessionId: string) => SessionView
  readonly requireSession: (sessionId: string) => SessionRecord
  readonly sessionBusy: (sessionId: string) => boolean
  readonly requireRewindable: (sessionId: string) => SessionView
  readonly isTurnStart: (view: SessionView, messageId: string) => boolean
  readonly publishRewind: (
    sessionId: string,
    runId: string,
    seq: number,
    reason: 'edit' | 'regenerate',
  ) => void
  readonly header: (sessionId: string, runId: string) => EventHeader
  readonly runPrompt: RunPrompt
}

export function createSessionPlanCommands(
  ctx: SessionPlanCommandsContext,
): Pick<
  SessionManager,
  | 'editMessage'
  | 'regenerate'
  | 'deleteTurn'
  | 'approvePlan'
  | 'replan'
  | 'abandonPlan'
  | 'compact'
  | 'updateBrief'
> {
  const {
    options,
    events,
    slots,
    waiting,
    now,
    isClosed,
    getView,
    requireSession,
    sessionBusy,
    requireRewindable,
    isTurnStart,
    publishRewind,
    header,
    runPrompt,
  } = ctx

  function requirePendingPlan(sessionId: string, planId: string) {
    if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
    requireSession(sessionId)
    if (sessionBusy(sessionId) || options.isLocked?.(sessionId)) {
      throw new RpcError(SessionErrorCode.Busy, { sessionId })
    }
    const plan = getView(sessionId).plans.find((item) => item.planId === planId)
    if (!plan || plan.status !== 'proposed') {
      throw new RpcError(SessionErrorCode.PlanNotPending, { planId })
    }
    return plan
  }

  return {
    editMessage({ sessionId, messageId, content, mentions, skills, agents, sessions, context }) {
      const view = requireRewindable(sessionId)
      const target = view.messages.find((message) => message.messageId === messageId)
      if (target === undefined || !isTurnStart(view, messageId)) {
        throw new RpcError(SessionErrorCode.InvalidParams, { messageId })
      }
      publishRewind(sessionId, target.runId, target.seq, 'edit')
      // 引用由网关按新内容重算后传入；计划模式不随编辑保留，按普通一轮重新开始。
      return runPrompt(
        {
          sessionId,
          content,
          ...(mentions && mentions.length > 0 ? { mentions } : {}),
          ...(skills && skills.length > 0 ? { skills } : {}),
          ...(agents && agents.length > 0 ? { agents } : {}),
          ...(sessions && sessions.length > 0 ? { sessions } : {}),
          ...(context !== undefined ? { context } : {}),
        },
        { rewind: 'edit' },
      ) as { messageId: string }
    },

    regenerate({ sessionId, messageId }) {
      const view = requireRewindable(sessionId)
      const target = view.messages.find((message) => message.messageId === messageId)
      if (target === undefined || target.turnId === undefined) {
        throw new RpcError(SessionErrorCode.InvalidParams, { messageId })
      }
      // 用这一轮第一条用户消息作为回退点，并复用原始事件里的完整输入（含 `@` 引用展开的上下文），
      // 保证模型看到的和上一轮一致。
      const start = view.messages.find(
        (message) => message.turnId === target.turnId && message.role === 'user',
      )
      if (start === undefined || start.role !== 'user') {
        throw new RpcError(SessionErrorCode.InvalidParams, { messageId })
      }
      const original = events
        .readAfter(sessionId, start.seq - 1)
        .find(
          (event) =>
            event.type === EventTypes.MESSAGE_USER && event.payload.messageId === start.messageId,
        )
      if (original === undefined || original.type !== EventTypes.MESSAGE_USER) {
        throw new RpcError(SessionErrorCode.InvalidParams, { messageId })
      }
      publishRewind(sessionId, start.runId, start.seq, 'regenerate')
      const { content, mentions, skills, agents, sessions, context } = original.payload
      return runPrompt(
        {
          sessionId,
          content,
          ...(mentions && mentions.length > 0 ? { mentions } : {}),
          ...(skills && skills.length > 0 ? { skills } : {}),
          ...(agents && agents.length > 0 ? { agents } : {}),
          ...(sessions && sessions.length > 0 ? { sessions } : {}),
          ...(context !== undefined ? { context } : {}),
        },
        { rewind: 'regenerate' },
      ) as { messageId: string }
    },

    deleteTurn({ sessionId, messageId }) {
      const view = requireRewindable(sessionId)
      const target = view.messages.find((message) => message.messageId === messageId)
      if (target === undefined || !isTurnStart(view, messageId)) {
        throw new RpcError(SessionErrorCode.InvalidParams, { messageId })
      }
      const batch: UnsequencedEvent[] = []
      // 先回退再暂停目标：回退会把目标状态重建到 fromSeq 之前，若先暂停会被这次重建撤销。
      batch.push({
        ...header(sessionId, target.runId),
        type: EventTypes.CONVERSATION_REWOUND,
        payload: { fromSeq: target.seq, reason: 'delete' },
      })
      const goal = openGoal(view)
      if (goal?.status === 'active') {
        batch.push({
          ...header(sessionId, sessionId),
          type: EventTypes.GOAL_PAUSED,
          payload: { goalId: goal.goalId, reason: 'rewind', detail: 'delete' },
        })
      }
      events.publish(batch)
      const slot = slots.get(sessionId)
      if (slot?.handle) void slot.handle.stop()
      return {}
    },

    approvePlan({ sessionId, planId, steps }) {
      const plan = requirePendingPlan(sessionId, planId)
      if (steps?.some((step) => !plan.content.steps.some((current) => current.id === step.id))) {
        throw new RpcError(SessionErrorCode.UnknownStep, { planId })
      }
      const content = applyStepTitles(plan.content, steps)
      const view = getView(sessionId)
      const root = rootRun(view)
      const runId = root?.runId ?? sessionId
      // 批准即创建执行待办列表（ADR-0038）：条目 id 与步骤 id 相同，状态由列表事件推进。
      // 先发 `tasklist.created` 再发 `plan.approved`，保证列表事件之后到达时能定位到它。
      const listId = taskListIdForPlan(planId)
      const batch: UnsequencedEvent[] = []
      for (const list of view.taskLists) {
        if (list.source === 'plan' && !list.closed && list.planId !== planId) {
          batch.push({
            ...header(sessionId, runId),
            type: EventTypes.TASKLIST_CLOSED,
            payload: { listId: list.listId, reason: 'superseded' },
          })
        }
      }
      if (!view.taskLists.some((list) => list.listId === listId)) {
        batch.push({
          ...header(sessionId, runId),
          type: EventTypes.TASKLIST_CREATED,
          payload: {
            listId,
            title: content.goal,
            source: 'plan',
            planId,
            items: content.steps.map((step) => ({ itemId: step.id, title: step.title })),
          },
        })
      }
      batch.push({
        ...header(sessionId, runId),
        type: EventTypes.PLAN_APPROVED,
        payload: { planId, content },
      })
      const snapshot = options.exportPlanSnapshot?.(sessionId, content)
      if (snapshot) {
        batch.push({
          ...header(sessionId, runId),
          type: EventTypes.ARTIFACT_WRITTEN,
          payload: {
            path: snapshot.path,
            size: snapshot.size,
            mimeType: 'text/markdown',
            sha256: snapshot.sha256,
            source: 'plan',
          },
        })
      }
      events.publish(batch)
      return runPrompt(
        {
          sessionId,
          content: [{ type: 'text', text: approvedPlanMessage(plan.content, content) }],
        },
        { planKickoff: true },
      ) as { messageId: string }
    },

    replan({ sessionId, planId, feedback }) {
      requirePendingPlan(sessionId, planId)
      const root = rootRun(getView(sessionId))
      events.publish([
        {
          ...header(sessionId, root?.runId ?? sessionId),
          type: EventTypes.PLAN_REJECTED,
          payload: { planId, feedback },
        },
      ])
      return runPrompt({
        sessionId,
        content: [{ type: 'text', text: feedback }],
        mode: 'plan',
      })
    },

    abandonPlan({ sessionId, planId }) {
      requirePendingPlan(sessionId, planId)
      const root = rootRun(getView(sessionId))
      events.publish([
        {
          ...header(sessionId, root?.runId ?? sessionId),
          type: EventTypes.PLAN_REJECTED,
          payload: { planId },
        },
      ])
      return {}
    },

    async compact({ sessionId }) {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      requireSession(sessionId)
      if (options.isLocked?.(sessionId)) throw new RpcError(SessionErrorCode.Busy, { sessionId })
      const slot = slots.get(sessionId)
      if (waiting.has(sessionId) || (slot && slot.handle?.state() !== 'running')) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      if (slot?.handle) return { compacted: await slot.handle.compact() }
      const recorded = events.readAfter(sessionId, 0)
      const root = rootRun(getView(sessionId))
      if (!root) return { compacted: false }
      const history = rebuildHistory(recorded, { runId: root.runId })
      const summarize = options.summarize
      const outcome = await compactConversation({
        messages: history,
        budget: options.contextBudget?.(sessionId) ?? {
          contextWindow: 128_000,
          maxOutputTokens: 4_096,
          overheadTokens: 0,
        },
        force: true,
        ...(summarize
          ? { summarize: (transcript: string) => summarize(sessionId, transcript) }
          : {}),
        now: now(),
      })
      if (outcome.kind === 'none') return { compacted: false }
      const payload = compactionEventPayload(outcome)
      const range = coveredSeqRange(recorded, outcome.coversTurns)
      events.publish([
        {
          ...header(sessionId, root.runId),
          type: EventTypes.CONTEXT_COMPACTED,
          payload: range ? { ...payload, replacedSeq: [range[0], range[1]] } : payload,
        },
      ])
      return { compacted: true }
    },

    updateBrief({ sessionId, content }) {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      requireSession(sessionId)
      const next = content.trim()
      const current =
        latestBrief(events.readTypes(sessionId, [EventTypes.SESSION_BRIEF_UPDATED]))?.content ?? ''
      if (current === next) return {}
      const root = rootRun(getView(sessionId))
      events.publish([
        {
          ...header(sessionId, root?.runId ?? sessionId),
          type: EventTypes.SESSION_BRIEF_UPDATED,
          payload: { content: next, editedBy: 'user' },
        },
      ])
      return {}
    },
  }
}
