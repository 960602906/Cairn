/**
 * 记忆条目（M7-04，ADR-0019；M10-01 扩展生命周期字段）：用户可见的记忆数据，供设置页与会话信息面板管理。
 *
 * Agent 读取记忆走内部查询（`host.memory`），不经过这些协议；这里只给界面列出、创建、编辑与删除。
 */
import { z } from 'zod'
import { Id, Timestamp } from './common.js'
import { MemoryScope } from './agents.js'
import { MemoryProposalKinds, MemorySources, MemoryStatuses } from './constants.js'

/** 单条记忆的正文上限，与 `remember` 工具一致。 */
export const MEMORY_CONTENT_MAX = 2_000

export const MemoryStatus = z.enum([MemoryStatuses.PROPOSED, MemoryStatuses.ACTIVE])
export type MemoryStatus = z.infer<typeof MemoryStatus>

/**
 * 条目来源（M10-01）：`remember` 是模型调用工具写入，`extract` 是回合后自动提取（M10-02），
 * `user` 是用户在设置页直接创建，`compaction_extract` 是压缩后的补充提取（M10-02）。
 */
export const MemorySource = z.enum([
  MemorySources.REMEMBER,
  MemorySources.EXTRACT,
  MemorySources.USER,
  MemorySources.COMPACTION_EXTRACT,
])
export type MemorySource = z.infer<typeof MemorySource>

/** 提议条目要执行的动作：默认创建；`correct` / `forget` 在用户确认后取代或删除 `correctsMemoryId`。 */
export const MemoryProposalKind = z.enum([
  MemoryProposalKinds.CREATE,
  MemoryProposalKinds.CORRECT,
  MemoryProposalKinds.FORGET,
])
export type MemoryProposalKind = z.infer<typeof MemoryProposalKind>

/** 重要性的取值范围：0（最低）～1（最高）。新条目默认 0.5。 */
export const MEMORY_IMPORTANCE_MIN = 0
export const MEMORY_IMPORTANCE_MAX = 1
export const MEMORY_IMPORTANCE_DEFAULT = 0.5

/**
 * 一条记忆。`sessionId` 只出现在会话范围，`projectId` 只出现在项目范围；
 * `sourceRunId` / `sourceAgentId` 说明是哪次运行的哪个 Agent 写入的。
 *
 * M10-01：`importance`、`pinned`、`useCount`、`lastUsedAt` 参与注入排序；
 * `supersededBy` 指向取代它的新条目（被取代者不再注入）；`source` 说明来源。
 */
export const MemoryEntry = z.object({
  memoryId: Id,
  scope: MemoryScope,
  content: z.string().min(1),
  status: MemoryStatus,
  sessionId: Id.optional(),
  projectId: Id.optional(),
  sourceRunId: Id.optional(),
  sourceAgentId: Id.optional(),
  importance: z.number().min(MEMORY_IMPORTANCE_MIN).max(MEMORY_IMPORTANCE_MAX),
  pinned: z.boolean(),
  useCount: z.number().int().nonnegative(),
  lastUsedAt: Timestamp.optional(),
  supersededBy: Id.optional(),
  /** 更正或遗忘提议指向的目标条目 id。 */
  correctsMemoryId: Id.optional(),
  proposalKind: MemoryProposalKind.optional(),
  source: MemorySource,
  createdAt: Timestamp,
  updatedAt: Timestamp,
})
export type MemoryEntry = z.infer<typeof MemoryEntry>
