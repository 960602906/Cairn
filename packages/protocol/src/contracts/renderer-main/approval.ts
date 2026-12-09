import { z } from 'zod'
import { Id } from '../../common.js'
import { ApprovalDecision } from '../../events.js'
import { APPROVAL_FEEDBACK_MAX_LENGTH } from '../../limits.js'
import { HostApprovalRequest } from '../host-main.js'

/** 等待用户决定的审批（M1-11b）：内容与宿主的 `host.approval.request` 相同。 */
export const PendingApproval = HostApprovalRequest
export type PendingApproval = HostApprovalRequest

export const approvalRequests = {
  /** 会话中等待用户决定的审批（M1-11b），按请求顺序。界面收到 `approval.*` 事件后重新读取。 */
  'approval.pending': {
    params: z.object({ sessionId: Id }),
    result: z.object({ approvals: z.array(PendingApproval) }),
  },
  /**
   * 决定一个审批（M1-11b，架构 §10.4）：允许一次、本会话 / 本项目始终允许（保存生成的规则）、拒绝
   * （`feedback` 交给模型）。审批已结束或不存在时报 `approval.not_found`。
   */
  'approval.resolve': {
    params: z.object({
      sessionId: Id,
      approvalId: Id,
      decision: ApprovalDecision,
      feedback: z.string().max(APPROVAL_FEEDBACK_MAX_LENGTH).optional(),
    }),
    result: z.object({}),
  },
}

export const approvalEvents = {
  /**
   * 会话的未决审批有变化（新请求、已决定或被取消，M1-11b）；界面重新读取 `approval.pending`。
   * 只推送给订阅了该会话的窗口。审批请求在 `approval.requested` 事件之后才登记，因此不能只靠事件。
   */
  'approval.changed': z.object({ sessionId: Id }),
}
