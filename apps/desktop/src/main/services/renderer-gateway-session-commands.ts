/**
 * 会话命令契约（M11-06 从 `renderer-gateway.ts` 拆出）。
 *
 * 只包含类型；由 `SessionManager` 实现，网关负责展开引用后转发。
 */
import type { z } from 'zod'
import type { MainForRenderer, ResolvedMention } from '@cairn/protocol'

export type Requests = (typeof MainForRenderer)['requests']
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
