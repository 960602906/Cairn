/** 自定义斜杠命令列表（M13-02）。 */
import { z } from 'zod'
import { Id } from '../../common.js'
import { SlashCommandList } from '../../slash-commands.js'

export const slashCommandRequests = {
  /**
   * 列出项目级与全局级自定义 `/` 命令（含被同名更高优先级命令遮蔽的条目）。
   * 传 `projectId` 时取项目配置的路径；只传 `workspacePath` 时按该工作区路径读取。
   */
  'slashCommand.list': {
    params: z.object({
      projectId: Id.optional(),
      workspacePath: z.string().min(1).max(4096).optional(),
    }),
    result: SlashCommandList,
  },
}
