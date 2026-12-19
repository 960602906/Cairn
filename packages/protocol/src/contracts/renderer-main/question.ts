import { z } from 'zod'
import { Id } from '../../common.js'
import { AskUserAnswer, AskUserRequest } from '../../questions.js'

/** 等待用户回答的提问：内容与宿主的 `host.question.request` 相同。 */
export const PendingQuestion = AskUserRequest
export type PendingQuestion = AskUserRequest

export const questionRequests = {
  /** 会话中等待用户回答的提问（`ask_user`），按请求顺序。 */
  'question.pending': {
    params: z.object({ sessionId: Id }),
    result: z.object({ questions: z.array(PendingQuestion) }),
  },
  /**
   * 回答一个提问：每个问题给出选中的选项与/或自定义回答；`cancelled: true` 表示用户放弃了这次
   * 提问，不给答案。提问已结束或不存在时报 `question.not_found`。
   */
  'question.resolve': {
    params: z.object({
      sessionId: Id,
      questionId: Id,
      answers: z.array(AskUserAnswer).optional(),
      cancelled: z.boolean().optional(),
    }),
    result: z.object({}),
  },
}

export const questionEvents = {
  /**
   * 会话的待回答提问有变化（新请求、已回答或被取消）；界面重新读取 `question.pending`。
   * 只推送给订阅了该会话的窗口。
   */
  'question.changed': z.object({ sessionId: Id }),
}
