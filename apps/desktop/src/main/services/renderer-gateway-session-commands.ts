/**
 * 会话命令契约（M11-06 从 `renderer-gateway.ts` 拆出）。
 *
 * 只包含类型；由 `SessionManager` 实现，网关负责展开引用后转发。
 */
import type { z } from 'zod'
import {
  RpcError,
  type MainForRenderer,
  type RendererForMain,
  type ResolvedMention,
  type RpcEndpoint,
} from '@cairn/protocol'
import type { PromptSuggestionService } from './prompt-suggestion-service.js'
import type { SessionForkService } from './session-fork-service.js'
import type { SideQuestionService } from './side-question-service.js'

export type Requests = (typeof MainForRenderer)['requests']
export type GatewayEndpoint = RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>
export type Handler<M extends keyof Requests> = (
  params: z.output<Requests[M]['params']>,
) => z.input<Requests[M]['result']> | Promise<z.input<Requests[M]['result']>>

/** 由会话管理器实现的会话命令。 */
export interface SessionCommands {
  readonly create: Handler<'session.create'>
  readonly list: Handler<'session.list'>
  /** 引用已在网关里展开（ADR-0037）：`mentions` 是能读到的那些，`context` 只给模型看。 */
  readonly prompt: (
    params: Omit<z.output<Requests['session.prompt']['params']>, 'mentions'> & {
      mentions?: ResolvedMention[] | undefined
      context?: string | undefined
    },
  ) => z.input<Requests['session.prompt']['result']>
  /** 编辑重发：引用已在网关里展开，与 `prompt` 相同。 */
  readonly editMessage: (
    params: Omit<z.output<Requests['session.editMessage']['params']>, 'mentions'> & {
      mentions?: ResolvedMention[] | undefined
      context?: string | undefined
    },
  ) => z.input<Requests['session.editMessage']['result']>
  readonly regenerate: Handler<'session.regenerate'>
  readonly deleteTurn: Handler<'session.deleteTurn'>
  readonly abort: Handler<'session.abort'>
  readonly rename: Handler<'session.rename'>
  readonly setPinned: Handler<'session.setPinned'>
  /** 开启 / 关闭自动处理跨会话请求（ADR-0067）。 */
  readonly setAutoHandleInbox: Handler<'session.setAutoHandleInbox'>
  readonly transcript: Handler<'session.transcript'>
  readonly exportTranscript: Handler<'session.exportTranscript'>
  /** ⌘K 的全文模式：在消息正文里搜索。 */
  readonly searchText: Handler<'session.searchText'>
  readonly archive: Handler<'session.archive'>
  readonly unarchive: Handler<'session.unarchive'>
  /** 定时任务会话转为普通会话（ADR-0053）。 */
  readonly convertScheduled: Handler<'session.convertScheduled'>
  /** 彻底删除已归档的会话（不可恢复）。 */
  readonly delete: Handler<'session.delete'>
  readonly setModel: Handler<'session.setModel'>
  readonly setThinkingLevel: Handler<'session.setThinkingLevel'>
  readonly setAgent: Handler<'session.setAgent'>
  /** 在会话里选用团队模板，或传 null 改回普通 Agent（M7-09）。 */
  readonly setTeam: Handler<'session.setTeam'>
  /** 当前 Agent 允许委派的目标（M4-02）：`@Agent` 候选与发送时展开共用。 */
  readonly delegationTargets: Handler<'agent.delegationTargets'>
  readonly compact: Handler<'session.compact'>
  readonly updateBrief: Handler<'session.brief.update'>
  readonly approvePlan: Handler<'plan.approve'>
  readonly replan: Handler<'plan.replan'>
  readonly abandonPlan: Handler<'plan.abandon'>
  /** 目标模式（ADR-0047）。 */
  readonly setGoal: Handler<'goal.set'>
  readonly pauseGoal: Handler<'goal.pause'>
  readonly resumeGoal: Handler<'goal.resume'>
  readonly clearGoal: Handler<'goal.clear'>
  readonly updateGoalCondition: Handler<'goal.updateCondition'>
}

export function registerSessionCommandHandlers(
  endpoint: GatewayEndpoint,
  commands: SessionCommands,
  promptSuggestions?: Pick<PromptSuggestionService, 'suggest' | 'cancel'> | undefined,
  sideQuestions?: Pick<SideQuestionService, 'ask' | 'cancel'> | undefined,
  sessionFork?: Pick<SessionForkService, 'fork'> | undefined,
): void {
  endpoint.handle('session.fork', (params) => {
    if (!sessionFork) throw new RpcError('session.fork_unavailable')
    return sessionFork.fork(params)
  })
  endpoint.handle('session.regenerate', (params) => commands.regenerate(params))
  endpoint.handle('session.deleteTurn', (params) => commands.deleteTurn(params))
  endpoint.handle('plan.approve', (params) => commands.approvePlan(params))
  endpoint.handle('plan.replan', (params) => commands.replan(params))
  endpoint.handle('plan.abandon', (params) => commands.abandonPlan(params))
  endpoint.handle('goal.set', (params) => commands.setGoal(params))
  endpoint.handle('goal.pause', (params) => commands.pauseGoal(params))
  endpoint.handle('goal.resume', (params) => commands.resumeGoal(params))
  endpoint.handle('goal.clear', (params) => commands.clearGoal(params))
  endpoint.handle('goal.updateCondition', (params) => commands.updateGoalCondition(params))
  endpoint.handle('session.compact', (params) => commands.compact(params))
  endpoint.handle('session.brief.update', (params) => commands.updateBrief(params))
  endpoint.handle('session.abort', (params) => commands.abort(params))
  endpoint.handle('session.rename', (params) => commands.rename(params))
  endpoint.handle('session.setPinned', (params) => commands.setPinned(params))
  endpoint.handle('session.transcript', (params) => commands.transcript(params))
  endpoint.handle('session.exportTranscript', (params) => commands.exportTranscript(params))
  endpoint.handle('session.searchText', (params) => commands.searchText(params))
  endpoint.handle('session.archive', (params) => commands.archive(params))
  endpoint.handle('session.unarchive', (params) => commands.unarchive(params))
  endpoint.handle('session.convertScheduled', (params) => commands.convertScheduled(params))
  endpoint.handle('session.delete', (params) => commands.delete(params))
  endpoint.handle('session.setModel', (params) => commands.setModel(params))
  endpoint.handle('session.setThinkingLevel', (params) => commands.setThinkingLevel(params))
  endpoint.handle('session.setAgent', (params) => commands.setAgent(params))
  endpoint.handle('session.setTeam', (params) => commands.setTeam(params))
  endpoint.handle('session.suggestPrompt', (params) =>
    promptSuggestions === undefined
      ? Promise.resolve({ suggestion: null })
      : promptSuggestions.suggest(params),
  )
  endpoint.handle('session.suggestPrompt.cancel', (params) => {
    promptSuggestions?.cancel(params)
    return {}
  })
  endpoint.handle('session.sideQuestion', (params) =>
    sideQuestions === undefined
      ? Promise.resolve({ status: 'error' as const, code: 'no_model' as const })
      : sideQuestions.ask(params),
  )
  endpoint.handle('session.sideQuestion.cancel', (params) => {
    sideQuestions?.cancel(params)
    return {}
  })
  endpoint.handle('agent.delegationTargets', (params) => commands.delegationTargets(params))
}
