import { z } from 'zod'
import { ActivityDecision, ActivityListResult } from '../../activity.js'
import { MemoryScope } from '../../agents.js'
import {
  ChangeSetApplyResult,
  ChangeSetConflictResolution,
  ChangeSetInfo,
  ChangeSetSummary,
} from '../../change-sets.js'
import { FileChangeSummary, FileContent } from '../../changes.js'
import { CheckpointId, CheckpointRestorePlan, CheckpointSummary } from '../../checkpoints.js'
import { Id, ModelRef } from '../../common.js'
import { APPROVAL_FEEDBACK_MAX_LENGTH } from '../../limits.js'
import { MEMORY_CONTENT_MAX, MemoryEntry, MemoryStatus } from '../../memory.js'

export const memoryRequests = {
  /**
   * 确认或忽略一条记忆提议（M7-03）。确认后条目生效，忽略时删除候选；界面靠
   * `memory.accepted` / `memory.rejected` 事件把卡片收起来，所以这里不返回内容。
   * 条目不存在时报 `memory.not_found`。
   */
  'memory.respond': {
    params: z.object({
      /** 提议所在的会话；管理界面处理遗留提议时可以省略。 */
      sessionId: Id.optional(),
      memoryId: Id,
      action: z.enum(['accept', 'reject']),
    }),
    result: z.object({}),
  },
  /**
   * 列出记忆（M7-04，管理界面）。跨项目、跨会话列出全部条目，可按范围与状态筛选；
   * Agent 读取记忆仍走内部查询，不受这里影响。
   */
  'memory.list': {
    params: z.object({
      scope: MemoryScope.optional(),
      status: MemoryStatus.optional(),
    }),
    result: z.object({ entries: z.array(MemoryEntry) }),
  },
  /** 编辑一条记忆的内容（M7-04）。内容会按更新时间重新排序注入。 */
  'memory.update': {
    params: z.object({
      memoryId: Id,
      content: z.string().trim().min(1).max(MEMORY_CONTENT_MAX),
    }),
    result: z.object({ entry: MemoryEntry }),
  },
  /**
   * 用户直接创建一条记忆（M10-01）。`session` 范围必须给出 `sessionId`，`project` 范围必须给出
   * `projectId`；创建后立即生效（`active`），来源记为 `user`。
   */
  'memory.create': {
    params: z.object({
      scope: MemoryScope,
      content: z.string().trim().min(1).max(MEMORY_CONTENT_MAX),
      sessionId: Id.optional(),
      projectId: Id.optional(),
      importance: z.number().min(0).max(1).optional(),
    }),
    result: z.object({ entry: MemoryEntry }),
  },
  /** 钉选或取消钉选一条记忆（M10-01）；钉选项在注入裁剪时优先保留。 */
  'memory.pin': {
    params: z.object({ memoryId: Id, pinned: z.boolean() }),
    result: z.object({ entry: MemoryEntry }),
  },
  /**
   * 删除一条记忆（M7-04）。给出 `sessionId` 时删除记进那个会话的事件日志（用于让该会话里的
   * 提议卡片一起消失）；不给出时只有会话范围的条目能记事件，项目与全局条目只改存储。
   */
  'memory.delete': {
    params: z.object({
      memoryId: Id,
      sessionId: Id.optional(),
    }),
    result: z.object({}),
  },
  /** 查询当前记忆嵌入模型与本地向量索引进度（ADR-0062 §3）。 */
  'memory.embeddingStatus': {
    params: z.object({}),
    result: z.object({
      configured: z.boolean(),
      model: ModelRef.optional(),
      indexed: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
    }),
  },
  /** 测试指定嵌入模型是否可用并返回向量维度。 */
  'memory.testEmbedding': {
    params: z.object({
      model: ModelRef,
    }),
    result: z.object({
      ok: z.boolean(),
      dims: z.number().int().positive().optional(),
      error: z.string().optional(),
    }),
  },
  /** 跨会话活动快照（M4-06）：待审批、运行中与最近完成。 */
  'activity.list': {
    params: z.object({}),
    result: ActivityListResult,
  },
  /**
   * 在活动中心就地决定一个审批（M4-06）：按 approvalId 路由到所属会话。审批已结束或不存在时报
   * `approval.not_found`。
   */
  'activity.resolve': {
    params: z.object({
      approvalId: Id,
      decision: ActivityDecision,
      feedback: z.string().max(APPROVAL_FEEDBACK_MAX_LENGTH).optional(),
    }),
    result: z.object({}),
  },
  /** 会话的文件改动记录（M1-08b），按发生顺序。 */
  'changes.list': {
    params: z.object({ sessionId: Id }),
    result: z.object({ changes: z.array(FileChangeSummary) }),
  },
  /**
   * 整文件撤销（M1-08b）：按与发生相反的顺序把文件恢复为改动前的内容。
   * 会话正在运行时拒绝；文件在改动之后又被修改过（与记录的内容不一致）时整体拒绝，不做部分撤销。
   * 返回撤销产生的改动记录（`revertOf` 指向被撤销的改动）。
   */
  'changes.revert': {
    params: z.object({ sessionId: Id, changeIds: z.array(Id).min(1).max(1000) }),
    result: z.object({ changes: z.array(FileChangeSummary) }),
  },
  /**
   * 按块撤销（M3-06）：只撤销这一块。文件里这一块的改后内容必须仍能按上下文行对上（允许整体偏移），
   * 对不上时报 `changes.hunk_conflict`。返回撤销产生的改动记录（`revertOf` 指向原改动）。
   * 每一块都撤销后，原改动状态变为 `reverted`。
   */
  'changes.revertHunk': {
    params: z.object({
      sessionId: Id,
      changeId: Id,
      hunkIndex: z.number().int().nonnegative(),
    }),
    result: z.object({ changes: z.array(FileChangeSummary) }),
  },
  /**
   * 一次改动前后的内容（M2-07，界面据此显示 diff）：`create` 没有 `before`，`delete` 没有 `after`。
   * 二进制文件与过大的文本只返回大小。改动不属于该会话时报 `changes.not_found`，内容在 blob 存储中
   * 找不到时报 `changes.content_missing`。
   */
  'changes.content': {
    params: z.object({ sessionId: Id, changeId: Id }),
    result: z.object({ before: FileContent.optional(), after: FileContent.optional() }),
  },
  /**
   * 为隔离 worktree 会话生成改动集（按创建时的基线提交与当前隔离目录内容对比）。
   */
  'changeset.create': {
    params: z.object({ sessionId: Id }),
    result: z.object({
      changeSetId: Id,
      files: z.array(
        z.object({
          path: z.string(),
          added: z.number().int().nonnegative(),
          removed: z.number().int().nonnegative(),
        }),
      ),
    }),
  },
  /**
   * 会话的改动集（M4-09，ADR-0031）：写入类子运行或隔离会话在隔离工作区中的改动，按创建顺序。
   * 只含汇总，文件明细由 `changeset.get` 读取。
   */
  'changeset.list': {
    params: z.object({ sessionId: Id }),
    result: z.object({ changeSets: z.array(ChangeSetSummary) }),
  },
  /** 一个改动集的详情（含每个文件的 diff）。改动集不属于该会话时报 `changeset.not_found`。 */
  'changeset.get': {
    params: z.object({ sessionId: Id, changeSetId: Id }),
    result: z.object({ changeSet: ChangeSetInfo }),
  },
  /**
   * 合并改动集到主工作区（M4-09）：先建检查点（`before_merge`），再按文件写入。
   * `paths` 省略时合并全部待处理文件；给出时只合并这些路径（按文件接受）。
   * 主工作区在基线之后改过的文件标记为冲突，不写入。合并后恢复检查点即可回退。
   */
  'changeset.apply': {
    params: z.object({
      sessionId: Id,
      changeSetId: Id,
      paths: z.array(z.string().min(1)).max(5000).optional(),
    }),
    result: ChangeSetApplyResult,
  },
  /**
   * 拒绝改动集（M4-09）：`paths` 省略时拒绝整个改动集，给出时只拒绝这些文件。
   * 拒绝不写主工作区；被拒绝的文件保持 `rejected`。
   */
  'changeset.reject': {
    params: z.object({
      sessionId: Id,
      changeSetId: Id,
      paths: z.array(z.string().min(1)).max(5000).optional(),
    }),
    result: z.object({ changeSet: ChangeSetInfo }),
  },
  /**
   * 处理一个冲突文件（M4-09 扩展）：保留主工作区（`keep-main`）、在原改动集上继续合并
   * （`continue`，写入会话工作区里重新编辑后的版本），或交给用户手动处理（`manual`）。
   * 旧请求 `take-child` 仍可解析，但会被明确拒绝且不写主工作区。
   */
  'changeset.resolveConflict': {
    params: z.object({
      sessionId: Id,
      changeSetId: Id,
      path: z.string().min(1),
      resolution: ChangeSetConflictResolution,
    }),
    result: z.object({ changeSet: ChangeSetInfo }),
  },
  /** 会话的检查点（M1-12c），按创建顺序；会话所属项目没有影子仓库时为空。 */
  'checkpoint.list': {
    params: z.object({ sessionId: Id }),
    result: z.object({ checkpoints: z.array(CheckpointSummary) }),
  },
  /**
   * 预览恢复到会话的某个检查点（M1-12c）：先建检查点，返回恢复将改动的文件，不改动工作区。
   * 检查点不属于这个会话时报 `checkpoint.not_found`；同一项目有会话正在运行时报 `run.busy`。
   */
  'checkpoint.preview': {
    params: z.object({ sessionId: Id, checkpointId: CheckpointId }),
    result: CheckpointRestorePlan,
  },
  /**
   * 把工作区恢复到会话的某个检查点（M1-12c，架构 §11.3）：先建检查点（`checkpoint.created`，原因
   * `before_restore`），再改写工作区并写入 `checkpoint.restored`。对话不截断（M1 不提供）。
   * 错误与 `checkpoint.preview` 相同；恢复期间会话不接受输入。
   */
  'checkpoint.restore': {
    params: z.object({ sessionId: Id, checkpointId: CheckpointId }),
    result: CheckpointRestorePlan,
  },
}

export const memoryEvents = {
  /** 活动中心快照有变化（M4-06）；界面重新读取 `activity.list`。 */
  'activity.changed': z.object({}),
  /** 点击系统通知后打开对应会话（M4-06）；界面负责切到会话页。 */
  'activity.open': z.object({ sessionId: Id }),
}
