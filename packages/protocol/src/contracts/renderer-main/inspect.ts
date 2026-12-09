import { z } from 'zod'
import { Id } from '../../common.js'
import { RunInspectResult } from '../../inspect.js'

export const inspectRequests = {
  /**
   * 运行检查器（M4-04，管理界面 §8.2）：从事件日志投影运行树，并返回最近 20 份上下文快照与
   * 生效设置。省略 `runId` 时使用会话当前的根运行。会话不存在或没有运行时报 `run.not_found`。
   */
  'run.inspect': {
    params: z.object({ sessionId: Id, runId: Id.optional() }),
    result: RunInspectResult,
  },
}
