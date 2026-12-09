import { z } from 'zod'
import { Id } from '../../common.js'
import {
  AgentTeamDetail,
  AgentTeamSummary,
  AgentTeamVersionSummary,
  TeamDraftInput,
} from '../../teams.js'

export const teamRequests = {
  /** 团队模板列表（M7-09）：草稿与已发布版本都在一份摘要里。 */
  'team.list': {
    params: z.object({ includeArchived: z.boolean().optional() }),
    result: z.object({ teams: z.array(AgentTeamSummary) }),
  },
  /** 一份团队模板：草稿优先，`published` 是最新的已发布版本，并带上校验结果。 */
  'team.get': {
    params: z.object({ teamId: Id, version: z.number().int().positive().optional() }),
    result: AgentTeamDetail,
  },
  /** 团队模板的已发布版本历史，按版本号升序；用于对比与恢复为草稿。 */
  'team.versions': {
    params: z.object({ teamId: Id }),
    result: z.object({ versions: z.array(AgentTeamVersionSummary) }),
  },
  /** 保存团队模板草稿：新模板可以不给 id；校验有问题时仍然保存，界面负责展示。 */
  'team.saveDraft': {
    params: z.object({ definition: TeamDraftInput }),
    result: AgentTeamDetail,
  },
  /** 发布当前草稿：校验不通过时报 `team.invalid`，版本号自增。 */
  'team.publish': {
    params: z.object({ teamId: Id }),
    result: AgentTeamDetail,
  },
  /** 归档团队模板：从默认列表隐藏，保留草稿与已发布版本。 */
  'team.archive': {
    params: z.object({ teamId: Id }),
    result: AgentTeamDetail,
  },
  /** 取消归档：模板重新出现在默认列表里，可继续编辑与发布。 */
  'team.unarchive': {
    params: z.object({ teamId: Id }),
    result: AgentTeamDetail,
  },
  /** 将已发布的用户团队模板导出为 JSON。 */
  'team.export': {
    params: z.object({ teamId: Id }),
    result: z.object({ json: z.string().max(262_144) }),
  },
}
