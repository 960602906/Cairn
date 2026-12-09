import { z } from 'zod'
import { Id } from '../../common.js'
import { PLAN_FEEDBACK_MAX, PlanStep } from '../../plan.js'

export const planRequests = {
  /**
   * 批准一份待审计划并开始执行（M3-05）。`steps` 是用户改过的步骤标题，按 id 对应；
   * 省略表示不改。随后以正常模式开始新的一轮，输入是批准后的计划。
   */
  'plan.approve': {
    params: z.object({
      sessionId: Id,
      planId: Id,
      steps: z.array(PlanStep).max(20).optional(),
    }),
    result: z.object({ messageId: Id }),
  },
  /** 拒绝当前计划并带着说明重新规划（M3-05）。新的一轮仍是计划模式。 */
  'plan.replan': {
    params: z.object({
      sessionId: Id,
      planId: Id,
      feedback: z.string().trim().min(1).max(PLAN_FEEDBACK_MAX),
    }),
    result: z.object({ messageId: Id }),
  },
  /** 放弃当前计划（M3-05），不再开始新的一轮。 */
  'plan.abandon': {
    params: z.object({ sessionId: Id, planId: Id }),
    result: z.object({}),
  },
}
