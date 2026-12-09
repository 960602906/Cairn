import { z } from 'zod'
import { DurationMs, Id } from '../../common.js'
import {
  GOAL_CONDITION_MAX,
  GOAL_MAX_DURATION_MS_LIMIT,
  GOAL_MAX_TOKENS_LIMIT,
  GOAL_MAX_TURNS_LIMIT,
} from '../../goal.js'
import { PromptContent } from './prompt.js'

export const goalRequests = {
  /**
   * 新建目标并立即开始第一轮（ADR-0047）。要求会话空闲、没有未结束目标与待审计划。
   * `maxTurns` / `maxDurationMs` / `maxTokens` 省略时使用默认预算；`maxTokens` 的默认值来自
   * 设置里的「目标 token 预算」，未设置时不设 token 预算。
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
      maxTurns: z.number().int().min(1).max(GOAL_MAX_TURNS_LIMIT).optional(),
      maxDurationMs: DurationMs.min(60_000).max(GOAL_MAX_DURATION_MS_LIMIT).optional(),
      maxTokens: z.number().int().min(1).max(GOAL_MAX_TOKENS_LIMIT).optional(),
    }),
    result: z.object({ goalId: Id, messageId: Id }),
  },
  /** 暂停自动续轮；不中止正在跑的一轮。已经暂停时无操作。 */
  'goal.pause': { params: z.object({ sessionId: Id }), result: z.object({}) },
  /**
   * 恢复暂停的目标并立即继续。已经 active 时无操作，因此没有 `messageId`；
   * 预算耗尽时只触发最终判定、不开始新轮，同样没有 `messageId`。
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
