import { z } from 'zod'
import { Id } from '../../common.js'
import { GOAL_CONDITION_MAX } from '../../goal.js'
import { PromptContent } from './prompt.js'

export const goalRequests = {
  /**
   * 新建目标并立即开始第一轮（ADR-0047）。要求会话空闲、没有未结束目标与待审计划。
   * 目标不设轮次、活动时长或 token 预算，会一直自动续轮直到达成、判定为不可满足、用户结束或暂停。
   * `prompt` 是第一轮用户消息正文；省略时用 `condition`（兼容旧的 `/goal <条件>` 调用）。
   * 目标模式入口应把用户原文放进 `prompt`，把提取 / 规范化后的完成条件放进 `condition`。
   * `content` 给出时优先作为第一轮内容（可带附件）；省略时用 `prompt` / `condition` 的纯文本。
   */
  'goal.set': {
    params: z.object({
      sessionId: Id,
      condition: z.string().trim().min(1).max(GOAL_CONDITION_MAX),
      prompt: z.string().trim().min(1).optional(),
      content: PromptContent.optional(),
    }),
    result: z.object({ goalId: Id, messageId: Id }),
  },
  /** 暂停自动续轮；不中止正在跑的一轮。已经暂停时无操作。 */
  'goal.pause': { params: z.object({ sessionId: Id }), result: z.object({}) },
  /**
   * 恢复暂停的目标并立即继续。已经 active 时无操作，因此没有 `messageId`。
   */
  'goal.resume': {
    params: z.object({ sessionId: Id }),
    result: z.object({ messageId: Id.optional() }),
  },
  /** 结束目标；不中止正在跑的一轮。对已结束目标幂等。 */
  'goal.clear': { params: z.object({ sessionId: Id }), result: z.object({}) },
  /**
   * 更新未结束目标的完成条件。不要求会话空闲；与当前条件相同时无操作。
   * 不中断当前轮；新条件从下一轮与下一次判定起生效。
   */
  'goal.updateCondition': {
    params: z.object({
      sessionId: Id,
      condition: z.string().trim().min(1).max(GOAL_CONDITION_MAX),
    }),
    result: z.object({}),
  },
}
