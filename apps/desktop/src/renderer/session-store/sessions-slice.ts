import { sessionStatus } from '@cairn/core'
import { sessionViewFromSubscribeSnapshot } from './snapshot-from-subscribe.js'
import {
  MAX_PROMPT_AGENTS,
  MAX_PROMPT_SESSIONS,
  type ContentPart,
  type EventEnvelope,
  SessionStatuses,
} from '@cairn/protocol'
import { attachmentPart } from '../composer-attachments.js'
import { clearComposerDraft, sessionDraftKey } from '../composer-drafts.js'
import { extractMentions } from '../composer-tokens.js'
import {
  displayStatus,
  omitKeys,
  RECENT_AGENTS_MAX,
  reduceInto,
  toError,
  withoutKey,
  writeRecentAgents,
} from './helpers.js'
import type { GoalActionOutcome, SessionActions, SliceContext } from './types.js'
import { evictViews, touchRecentOpened, viewSessionIdsToEvict } from './view-cache.js'
import type { WorkspaceLoaders } from './workspace-slice.js'

export type SessionsActionKeys =
  | 'refreshSessions'
  | 'createSession'
  | 'renameSession'
  | 'setSessionPinned'
  | 'copyTranscript'
  | 'exportTranscript'
  | 'searchMessages'
  | 'archiveSession'
  | 'unarchiveSession'
  | 'deleteSession'
  | 'setShowArchivedSessions'
  | 'setSessionModel'
  | 'setSessionThinkingLevel'
  | 'selectSession'
  | 'prefetchSessionView'
  | 'watchSession'
  | 'unwatchSession'
  | 'compactSession'
  | 'updateBrief'
  | 'sendPrompt'
  | 'editMessage'
  | 'regenerate'
  | 'deleteTurn'
  | 'setGoal'
  | 'pauseGoal'
  | 'resumeGoal'
  | 'clearGoal'
  | 'updateGoalCondition'
  | 'approvePlan'
  | 'replan'
  | 'abandonPlan'
  | 'abort'
  | 'setSessionAgent'
  | 'setSessionTeam'

export interface SubscriptionController {
  readonly isSubscribed: (sessionId: string) => boolean
  readonly getPending: (sessionId: string) => EventEnvelope[] | undefined
  readonly clear: () => void
}

export function createSessionsSlice(
  { api, set, get, run, setAwaiting }: SliceContext,
  loaders: Pick<
    WorkspaceLoaders,
    'loadApprovals' | 'loadQuestions' | 'loadChanges' | 'loadChangeSets'
  >,
): {
  readonly actions: Pick<SessionActions, SessionsActionKeys>
  readonly subscription: SubscriptionController
} {
  /** 正在等待订阅响应的会话 → 期间到达的实时事件。 */
  const pending = new Map<string, EventEnvelope[]>()
  /** 已与主进程建立推送的会话（主聊天或侧栏旁观）。 */
  const subscribedSessions = new Set<string>()
  /** 当前主聊天会话的订阅是否已完成握手（供 `selectSession` 早退）。 */
  let subscribed: string | undefined
  /** 侧栏旁观订阅的引用计数；离开主聊天时计数仍大于 0 则保持订阅。 */
  const watchRefs = new Map<string, number>()
  /** P2-1：订阅代次。每次 `selectSession` 递增，迟到的旧订阅/退订响应按代次作废。 */
  let subscribeGeneration = 0
  /** 已试过预取投影的会话，避免列表刷新时重复做重 IPC。 */
  const prefetchedViews = new Set<string>()
  /** 最近由用户打开的会话（MRU），用于限制非活跃投影的缓存条数。 */
  let recentOpenedSessionIds: string[] = []
  /** 侧栏悬停预取的最新会话；至多保留一条投影直至下次悬停或切换。 */
  let hoverPrefetchedSessionId: string | undefined
  /** 悬停预取代次：快速划过列表时作废仍在飞行中的旧预取。 */
  let hoverPrefetchGeneration = 0
  /** 悬停预取已 `session.subscribe`、尚未 `session.unsubscribe` 的会话（与 `subscribedSessions` 独立）。 */
  const prefetchSubscribedSessions = new Set<string>()
  /** 列表刷新代次：后台推送可能让多次 `session.list` 并发，只应用最后一次发起的响应。 */
  let sessionsRefreshGeneration = 0

  const noteRecentOpened = (sessionId: string | undefined) => {
    if (sessionId === undefined) return
    recentOpenedSessionIds = touchRecentOpened(recentOpenedSessionIds, sessionId)
  }

  const enforceViewCache = () => {
    const state = get()
    const toEvict = viewSessionIdsToEvict({
      activeSessionId: state.activeSessionId,
      viewSessionIds: Object.keys(state.views),
      recentOpened: recentOpenedSessionIds,
      hoverPrefetchedSessionId,
      isSubscribed: (sessionId) => subscribedSessions.has(sessionId),
      watchRefCount: (sessionId) => watchRefs.get(sessionId) ?? 0,
    })
    if (toEvict.length === 0) return
    for (const sessionId of toEvict) prefetchedViews.delete(sessionId)
    set({ views: evictViews(state.views, toEvict) })
  }

  const shouldKeepSubscribed = (sessionId: string, nextActive: string | undefined) =>
    sessionId === nextActive || (watchRefs.get(sessionId) ?? 0) > 0

  const sessionSubscriptionIsProtected = (sessionId: string) =>
    get().activeSessionId === sessionId ||
    subscribedSessions.has(sessionId) ||
    (watchRefs.get(sessionId) ?? 0) > 0

  const releasePrefetchSubscription = async (sessionId: string) => {
    if (!prefetchSubscribedSessions.has(sessionId)) return
    prefetchSubscribedSessions.delete(sessionId)
    if (sessionSubscriptionIsProtected(sessionId)) return
    await run(() => api.request('session.unsubscribe', { sessionId }))
  }

  const unsubscribe = async (sessionId: string) => {
    pending.delete(sessionId)
    // P2-1：先等主进程确认退订，再清掉 subscribed——退订窗口里到达的旧会话事件
    // 仍然归约进它的投影，不丢。之后切换回来时 afterSeq 的补发保证一致。
    await run(() => api.request('session.unsubscribe', { sessionId }))
    subscribedSessions.delete(sessionId)
    if (subscribed === sessionId) subscribed = undefined
  }

  const subscribeToSession = async (sessionId: string, generation?: number): Promise<boolean> => {
    if (subscribedSessions.has(sessionId)) return true
    prefetchSubscribedSessions.delete(sessionId)
    pending.set(sessionId, [])
    const afterSeq = get().views[sessionId]?.lastSeq ?? 0
    const result = await run(() => api.request('session.subscribe', { sessionId, afterSeq }))
    const buffered = pending.get(sessionId)
    pending.delete(sessionId)
    if (!result) return false
    if (generation !== undefined && generation !== subscribeGeneration) return false
    subscribedSessions.add(sessionId)
    const existingView = get().views[sessionId]
    const snapshotView =
      result.snapshot === undefined
        ? undefined
        : result.snapshot.payload === undefined &&
            result.snapshot.view === undefined &&
            existingView !== undefined &&
            existingView.lastSeq === result.snapshot.seq
          ? existingView
          : sessionViewFromSubscribeSnapshot(sessionId, result.snapshot)
    set((state) =>
      reduceInto(state, sessionId, [...result.events, ...(buffered ?? [])], snapshotView),
    )
    return true
  }

  const runGoal = async (action: () => Promise<unknown>): Promise<GoalActionOutcome> => {
    try {
      await action()
      return { ok: true }
    } catch (error) {
      return { ok: false, code: toError(error).code }
    }
  }

  const actions: Pick<SessionActions, SessionsActionKeys> = {
    async refreshSessions() {
      const generation = ++sessionsRefreshGeneration
      const includeArchived = get().showArchivedSessions
      const result = await run(() => api.request('session.list', { includeArchived }))
      if (!result || generation !== sessionsRefreshGeneration) return
      // 已订阅的会话以本地投影的状态为准（比列表请求更新）。未订阅会话的投影可能已过期，
      // 必须采用列表快照，否则切走的后台会话会一直停在旧状态。
      const state = get()
      // 按 sessionId 去重，避免列表短暂出现同一会话两行。
      const seen = new Set<string>()
      set({
        sessions: result.sessions.flatMap((s) => {
          if (seen.has(s.sessionId)) return []
          seen.add(s.sessionId)
          const view = state.views[s.sessionId]
          return [
            view && subscribedSessions.has(s.sessionId)
              ? { ...s, status: displayStatus(state, view) }
              : s,
          ]
        }),
      })
    },

    async createSession(projectPath, title, options) {
      const created = await run(() =>
        api.request('session.create', {
          projectPath,
          ...(title === undefined ? {} : { title }),
          ...(options?.worktree ? { worktree: true } : {}),
        }),
      )
      if (!created) return undefined
      await get().refreshSessions()
      await get().selectSession(created.sessionId)
      return created.sessionId
    },

    async renameSession(sessionId, title) {
      const done = await run(() => api.request('session.rename', { sessionId, title }))
      if (done === undefined) return false
      await get().refreshSessions()
      return true
    },

    async setSessionPinned(sessionId, pinned) {
      const done = await run(() => api.request('session.setPinned', { sessionId, pinned }))
      if (done === undefined) return false
      await get().refreshSessions()
      return true
    },

    async copyTranscript(sessionId) {
      const result = await run(() => api.request('session.transcript', { sessionId }))
      if (result === undefined) return false
      try {
        await navigator.clipboard.writeText(result.markdown)
        return true
      } catch {
        return false
      }
    },

    async exportTranscript(sessionId) {
      // 导出大会话的转录会写整个文件，可能超过默认 30 秒 RPC 超时（P1-5）。
      const done = await run(() =>
        api.request('session.exportTranscript', { sessionId }, { timeoutMs: 0 }),
      )
      return done !== undefined && !done.cancelled
    },

    async searchMessages(query, includeArchived) {
      const result = await run(() =>
        api.request(
          'session.searchText',
          includeArchived ? { query, includeArchived: true } : { query },
        ),
      )
      return result?.hits
    },

    async archiveSession(sessionId) {
      const done = await run(() => api.request('session.archive', { sessionId }))
      if (done === undefined) return false
      if (get().activeSessionId === sessionId) await get().selectSession(undefined)
      await get().refreshSessions()
      return true
    },

    async unarchiveSession(sessionId) {
      const done = await run(() => api.request('session.unarchive', { sessionId }))
      if (done === undefined) return false
      await get().refreshSessions()
      return true
    },

    async deleteSession(sessionId) {
      const done = await run(() => api.request('session.delete', { sessionId }))
      if (done === undefined) return false
      // P2-10：会话删除后草稿（可能含粘贴的密钥或文件内容）不再留在 localStorage。
      clearComposerDraft(sessionDraftKey(sessionId))
      // P2-2：会话已彻底删除，按会话键的投影与缓存一起清掉，避免长时间使用内存单调增长。
      set((state) => {
        const setIds = (state.changeSets[sessionId] ?? []).map((item) => item.changeSetId)
        const inspections = Object.fromEntries(
          Object.entries(state.inspections).filter(([key]) => !key.startsWith(`${sessionId}:`)),
        )
        return {
          views: withoutKey(state.views, sessionId),
          awaitingTurn: withoutKey(state.awaitingTurn, sessionId),
          approvals: withoutKey(state.approvals, sessionId),
          questions: withoutKey(state.questions, sessionId),
          changes: withoutKey(state.changes, sessionId),
          changeSets: withoutKey(state.changeSets, sessionId),
          changeSetsLoading: withoutKey(state.changeSetsLoading, sessionId),
          inspections,
          changeSetDetails: omitKeys(state.changeSetDetails, setIds),
          changeSetLoading: omitKeys(state.changeSetLoading, setIds),
          changeSetErrors: omitKeys(state.changeSetErrors, setIds),
        }
      })
      await get().refreshSessions()
      return true
    },

    async setShowArchivedSessions(show) {
      if (get().showArchivedSessions === show) return
      set({ showArchivedSessions: show })
      await get().refreshSessions()
    },

    async setSessionModel(sessionId, model) {
      const done = await run(() => api.request('session.setModel', { sessionId, model }))
      return done !== undefined
    },

    async setSessionThinkingLevel(sessionId, thinkingLevel) {
      const done = await run(() =>
        api.request('session.setThinkingLevel', { sessionId, thinkingLevel }),
      )
      return done !== undefined
    },

    async prefetchSessionView(sessionId) {
      if (sessionSubscriptionIsProtected(sessionId)) return
      const generation = ++hoverPrefetchGeneration
      hoverPrefetchedSessionId = sessionId
      enforceViewCache()

      const existing = get().views[sessionId]
      if (existing !== undefined && existing.lastSeq > 0) {
        prefetchedViews.add(sessionId)
        return
      }
      if (prefetchedViews.has(sessionId)) return

      prefetchedViews.add(sessionId)
      const result = await run(() =>
        api.request('session.subscribe', { sessionId, afterSeq: 0, restoreWorkspace: false }),
      )
      if (result === undefined) {
        prefetchedViews.delete(sessionId)
        return
      }
      prefetchSubscribedSessions.add(sessionId)

      if (sessionSubscriptionIsProtected(sessionId)) {
        prefetchedViews.delete(sessionId)
        prefetchSubscribedSessions.delete(sessionId)
        return
      }
      if (generation !== hoverPrefetchGeneration) {
        prefetchedViews.delete(sessionId)
        await releasePrefetchSubscription(sessionId)
        enforceViewCache()
        return
      }

      const snapshotView =
        result.snapshot === undefined
          ? undefined
          : sessionViewFromSubscribeSnapshot(sessionId, result.snapshot)
      if (snapshotView === undefined) {
        prefetchedViews.delete(sessionId)
        await releasePrefetchSubscription(sessionId)
        return
      }

      if (sessionSubscriptionIsProtected(sessionId)) {
        prefetchedViews.delete(sessionId)
        prefetchSubscribedSessions.delete(sessionId)
        return
      }

      set((state) => reduceInto(state, sessionId, result.events, snapshotView))

      if (sessionSubscriptionIsProtected(sessionId)) {
        prefetchedViews.delete(sessionId)
        prefetchSubscribedSessions.delete(sessionId)
        return
      }
      if (generation !== hoverPrefetchGeneration) {
        prefetchedViews.delete(sessionId)
        set((state) => ({ views: withoutKey(state.views, sessionId) }))
        await releasePrefetchSubscription(sessionId)
        enforceViewCache()
        return
      }
      await releasePrefetchSubscription(sessionId)
      enforceViewCache()
    },

    async selectSession(sessionId) {
      const previous = get().activeSessionId
      // P2-1：只选不订阅（上次订阅失败）时允许再选一次重试，别被「已选中」早退挡住。
      if (previous === sessionId && subscribed === sessionId) return
      hoverPrefetchGeneration += 1
      hoverPrefetchedSessionId = undefined
      if (previous !== undefined && previous !== sessionId) noteRecentOpened(previous)
      // P2-1：订阅代次。等待退订 / 订阅 IPC 期间再次切换时，旧调用的迟到响应按代次作废。
      const generation = ++subscribeGeneration
      set({ activeSessionId: sessionId })
      // 让顶栏与会话列先画出选中态，再跑退订/订阅的大 IPC。
      await Promise.resolve()
      if (generation !== subscribeGeneration) return
      // 先给新会话挂上缓冲，再退订旧会话：切换窗口里两个会话的事件都不丢。
      if (sessionId !== undefined) pending.set(sessionId, [])
      if (previous !== undefined && !shouldKeepSubscribed(previous, sessionId)) {
        await unsubscribe(previous)
      }
      if (generation !== subscribeGeneration) return
      if (sessionId === undefined) {
        enforceViewCache()
        return
      }
      // 等待期间已切到其他会话 / 同一会话重试：旧响应作废（主进程侧的退订由新调用的
      // unsubscribe 按 IPC 顺序补上）。订阅失败时保留选中，界面显示错误，再点一次即重试。
      const ok = await subscribeToSession(sessionId, generation)
      if (!ok || generation !== subscribeGeneration) return
      subscribed = sessionId
      noteRecentOpened(sessionId)
      enforceViewCache()
      await Promise.all([
        loaders.loadApprovals(sessionId),
        loaders.loadQuestions(sessionId),
        loaders.loadChanges(sessionId),
        loaders.loadChangeSets(sessionId),
      ])
    },

    async watchSession(sessionId) {
      const next = (watchRefs.get(sessionId) ?? 0) + 1
      watchRefs.set(sessionId, next)
      if (next > 1) return
      const ok = await subscribeToSession(sessionId)
      if (!ok) {
        watchRefs.delete(sessionId)
        return
      }
      await Promise.all([loaders.loadChanges(sessionId), loaders.loadChangeSets(sessionId)])
    },

    async unwatchSession(sessionId) {
      const current = watchRefs.get(sessionId)
      if (current === undefined) return
      if (current <= 1) watchRefs.delete(sessionId)
      else {
        watchRefs.set(sessionId, current - 1)
        return
      }
      if (get().activeSessionId === sessionId) return
      await unsubscribe(sessionId)
      enforceViewCache()
    },

    async compactSession() {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      const result = await run(() => api.request('session.compact', { sessionId }))
      return result?.compacted
    },

    async updateBrief(sessionId, content) {
      const result = await run(() => api.request('session.brief.update', { sessionId, content }))
      return result !== undefined
    },

    async sendPrompt(text, mode = 'normal', references) {
      const sessionId = get().activeSessionId
      const trimmed = text.trim()
      if (sessionId === undefined) return false
      // 附件（ADR-0052）：图片作为内容片段直接给模型；文件在发送时由主进程抽取文字。
      const content: ContentPart[] = [
        ...(trimmed === '' ? [] : [{ type: 'text' as const, text: trimmed }]),
        ...(references?.attachments ?? []).map(attachmentPart),
      ]
      if (content.length === 0) return false
      // `@` 文件引用由主进程读出内容附给模型（ADR-0037）；读不到的引用主进程会忽略。
      // `@Agent名` 与 `@会话名` 不算文件引用，由各自的 names 排除。
      const mentions = extractMentions(trimmed, [
        ...(references?.agentNames ?? []),
        ...(references?.sessionNames ?? []),
      ])
      const skills = references?.skills ?? []
      const agents = references?.agents ?? []
      const sessions = references?.sessions ?? []
      const send = references?.send
      // 运行中再发送会作为引导注入当前轮，不产生新的 turn.started；
      // 此时不置等待标记，否则界面会一直停在“运行中”。空闲发送仍需先标记：
      // turn.started 可能早于请求响应到达。
      // 计划轮与显式中断例外：主进程会 interrupt 当前轮再开新一轮，需要等待标记。
      const view = get().views[sessionId]
      const status = view === undefined ? 'idle' : sessionStatus(view)
      const steering =
        send !== 'interrupt' &&
        mode !== 'plan' &&
        (status === 'running' || status === SessionStatuses.WAITING_APPROVAL)
      if (!steering) setAwaiting(sessionId, true)
      const sent = await run(() =>
        api.request('session.prompt', {
          sessionId,
          content,
          ...(mentions.length > 0 ? { mentions } : {}),
          ...(skills.length > 0 ? { skills: skills.map((name) => ({ name })) } : {}),
          ...(references?.commands !== undefined && references.commands.length > 0
            ? { commands: [...references.commands] }
            : {}),
          // 协议只接受前 5 个 Agent / 会话，多出来的 `@` 仍按普通文字留在消息里。
          ...(agents.length > 0 ? { agents: agents.slice(0, MAX_PROMPT_AGENTS) } : {}),
          ...(sessions.length > 0 ? { sessions: sessions.slice(0, MAX_PROMPT_SESSIONS) } : {}),
          ...(mode === 'plan' ? { mode: 'plan' as const } : {}),
          ...(send === 'interrupt' ? { send: 'interrupt' as const } : {}),
        }),
      )
      if (sent === undefined && !steering) setAwaiting(sessionId, false)
      return sent !== undefined
    },

    async editMessage(messageId, text, references) {
      const sessionId = get().activeSessionId
      const trimmed = text.trim()
      if (sessionId === undefined) return false
      // 编辑后的文本可能删掉或新增了 `@` 引用；按新文本重新提取，和输入框发送走同一套展开。
      const mentions = extractMentions(trimmed, [
        ...(references?.agentNames ?? []),
        ...(references?.sessionNames ?? []),
      ])
      const agents = references?.agents ?? []
      const sessions = references?.sessions ?? []
      const content: ContentPart[] = [
        ...(trimmed === '' ? [] : [{ type: 'text' as const, text: trimmed }]),
        ...(references?.attachments ?? []).map(attachmentPart),
      ]
      if (content.length === 0) return false
      setAwaiting(sessionId, true)
      const sent = await run(() =>
        api.request('session.editMessage', {
          sessionId,
          messageId,
          content,
          ...(mentions.length > 0 ? { mentions } : {}),
          ...(references?.commands !== undefined && references.commands.length > 0
            ? { commands: [...references.commands] }
            : {}),
          ...(agents.length > 0 ? { agents: agents.slice(0, MAX_PROMPT_AGENTS) } : {}),
          ...(sessions.length > 0 ? { sessions: sessions.slice(0, MAX_PROMPT_SESSIONS) } : {}),
        }),
      )
      if (sent === undefined) setAwaiting(sessionId, false)
      return sent !== undefined
    },

    async regenerate(messageId) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      setAwaiting(sessionId, true)
      const sent = await run(() => api.request('session.regenerate', { sessionId, messageId }))
      if (sent === undefined) setAwaiting(sessionId, false)
      return sent !== undefined
    },

    async deleteTurn(messageId) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      const sent = await run(() => api.request('session.deleteTurn', { sessionId, messageId }))
      return sent !== undefined
    },

    async setGoal(sessionId, condition, prompt, content) {
      // 主进程会立即开始第一轮；先标记等待，turn.started 到达时由事件清除。
      setAwaiting(sessionId, true)
      const outcome = await runGoal(() =>
        api.request('goal.set', {
          sessionId,
          condition,
          ...(prompt !== undefined && prompt.trim() !== '' ? { prompt: prompt.trim() } : {}),
          ...(content === undefined ? {} : { content: [...content] }),
        }),
      )
      if (!outcome.ok) setAwaiting(sessionId, false)
      return outcome
    },

    pauseGoal: (sessionId) => runGoal(() => api.request('goal.pause', { sessionId })),

    async resumeGoal(sessionId) {
      setAwaiting(sessionId, true)
      try {
        const result = await api.request('goal.resume', { sessionId })
        // 已经 active 或预算耗尽时不会开新轮，也就没有 turn.started 来清除等待标记。
        if (result.messageId === undefined) setAwaiting(sessionId, false)
        return { ok: true }
      } catch (error) {
        setAwaiting(sessionId, false)
        return { ok: false, code: toError(error).code }
      }
    },

    clearGoal: (sessionId) => runGoal(() => api.request('goal.clear', { sessionId })),

    updateGoalCondition: (sessionId, condition) =>
      runGoal(() => api.request('goal.updateCondition', { sessionId, condition })),

    async approvePlan(planId, steps) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      setAwaiting(sessionId, true)
      const sent = await run(() =>
        api.request('plan.approve', {
          sessionId,
          planId,
          ...(steps && steps.length > 0 ? { steps: [...steps] } : {}),
        }),
      )
      if (sent === undefined) setAwaiting(sessionId, false)
      return sent !== undefined
    },

    async replan(planId, feedback) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      setAwaiting(sessionId, true)
      const sent = await run(() => api.request('plan.replan', { sessionId, planId, feedback }))
      if (sent === undefined) setAwaiting(sessionId, false)
      return sent !== undefined
    },

    async abandonPlan(planId) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      const sent = await run(() => api.request('plan.abandon', { sessionId, planId }))
      return sent !== undefined
    },

    async abort() {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return
      const stopped = await run(() => api.request('session.abort', { sessionId }))
      // 排队中的输入被取消时不会产生事件
      if (stopped !== undefined) setAwaiting(sessionId, false)
    },

    async setSessionAgent(sessionId, agent) {
      const done = await run(() => api.request('session.setAgent', { sessionId, agent }))
      if (done === undefined) return false
      set((state) => ({
        recentAgents: [agent.id, ...state.recentAgents.filter((id) => id !== agent.id)].slice(
          0,
          RECENT_AGENTS_MAX,
        ),
      }))
      writeRecentAgents(get().recentAgents)
      return true
    },

    async setSessionTeam(sessionId, teamId) {
      const done = await run(() => api.request('session.setTeam', { sessionId, teamId }))
      return done !== undefined
    },
  }

  return {
    actions,
    subscription: {
      isSubscribed: (sessionId) => subscribedSessions.has(sessionId),
      getPending: (sessionId) => pending.get(sessionId),
      clear() {
        pending.clear()
        subscribedSessions.clear()
        watchRefs.clear()
        subscribed = undefined
        prefetchedViews.clear()
        recentOpenedSessionIds = []
        hoverPrefetchedSessionId = undefined
        hoverPrefetchGeneration = 0
        prefetchSubscribedSessions.clear()
      },
    },
  }
}
