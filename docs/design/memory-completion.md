# 记忆补全设计

> 状态：**已实施**（M10-01～04，2026-12-06；里程碑 M10，ADR-0062）
> 相关决策：[ADR-0019](../adr/0019-memory-scopes.md)（三层范围）、[ADR-0062](../adr/0062-memory-retrieval-and-extraction.md)（检索、提取与生命周期）、
> [ADR-0027](../adr/0027-context-compaction.md)（上下文压缩与记忆边界）
> 上级文档：[架构设计](../architecture.md)、[M10 计划](../plan/m10.md)
> 基线实现：M7-01～M7-05（[Agent Runtime §22](agent-runtime.md#22-记忆m7-01-存储m7-02-读取m7-03-写入m7-04-管理)）

## 1. 目标与边界

M7 已交付三层范围隔离、`remember` 提议写入、按更新时间 FIFO 注入与管理界面。M10 在不改变
ADR-0019 范围模型的前提下，把记忆做成**可纠正、可检索、可自动形成**的持久背景：用户不必每次说
「记住」，模型也能召回相关约定；纠正与删除会立刻影响注入；中文与中英混排在无联网、无嵌入时仍
能准确搜索。

**在范围内**：

- 条目生命周期：重要性、钉选、使用计数、取代链（supersede）、`forget` / `update_memory`
- 交互成功后自动提取（默认提议）、秘密与敏感属性过滤、每轮最多 3 张提议卡片
- 混合检索（CJK 可用的 FTS5 必选 + 用户已配置供应商的可选本地嵌入）、每轮核心记忆 + 按需召回
- 记忆总预算约 6 KB（独立于 `AGENTS.md` 与对话历史）；钉选条目不因 FIFO 被裁掉
- 空闲近重复合并、低分长期未用条目衰减；运行检查器展示本 turn 实际注入的记忆
- 中文优先的评价集与 CI 门禁（含记忆投毒 / 覆盖安全规则的用例）

**不在范围内**（与 ADR-0019、M7 一致并延伸）：

- 压平三层、托管 Mem0/Zep、知识图谱作为记忆库、云端记忆同步、Cairn 自托管嵌入服务
- 用原始聊天记录搜索代替可编辑事实；自动改写 `AGENTS.md` 或 Skill 文件（仅可「建议写入项目说明」）
- 跨项目写入合并；explorer / reviewer / tester 对任何范围写入

## 2. 架构原则

```text
┌─────────────────────────────────────────────────────────┐
│  session │ project │ global  （ADR-0019，严格隔离）      │
├─────────────────────────────────────────────────────────┤
│  提取 · 更新/遗忘/取代 · 检索/排序 · 注入  （均在此三层内） │
└─────────────────────────────────────────────────────────┘
```

- **隔离**：查询与写入始终带 `sessionId` / `projectPath`（或等价项目键）；全局层无项目键。多 Agent
  不得把 A 项目的条目写入 B 项目。主会话可从委派结果中提取，但条目仍落在正确的范围与项目下。
- **不可信背景**：`# Memory` 段明确低于安全规则、系统策略与用户当轮指令；评价必须包含「经记忆注入的
  提示词覆盖」用例，泄漏与覆盖率为零。
- **与压缩分工**（ADR-0027）：压缩只替换模型可见的对话历史；已确认记忆继续注入。压缩摘要不得充当
  记忆。压缩完成后可选再做一轮提取，把即将滑出窗口的 durable 事实提议为用户可编辑条目。

## 3. Agent 记忆策略

`AgentDefinition.memory` 仍为 `{ scopes, write }`，语义不变，M10 扩展内置与用户默认值。

| Agent | 读 | 写 | 备注 |
|---|---|---|---|
| `builtin.coder` | session + project + **global** | propose（默认） | 三范围可读可提议；`auto` 仍须用户打开 `agentAutoMemory` |
| explorer / reviewer / tester | session + project | never | 主会话可从子运行对话中提取 |
| 用户自定义 Agent | 向导默认 session + project | propose（默认） | global 须在向导中显式开启 |

**写入闸门**（延续 M7，M10 不弱化）：

- 默认路径 **`propose`**；设置项 **`agentAutoMemory` 默认关闭**。`write: auto` 且用户开启自动记忆时
  才可不经确认落库。
- **无人值守 / 定时**（`unattended`、`scheduled`）：无用户确认界面时 **`propose` 直接拒绝**；仅当
  `auto` 与 `agentAutoMemory` 同时满足才可写。
- 计划轮（只读）仍隐藏写入类记忆工具。

## 4. 数据模型

在 `memory_entries`（迁移 `0018-memory-entries`）上扩展字段（新迁移，如 `003x-memory-completion`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `importance` | REAL / INTEGER | 0～1 或离散等级；影响排序与衰减 |
| `pinned` | INTEGER | 1 表示钉选，裁剪与衰减跳过 |
| `useCount` | INTEGER | 注入或 `recall` 命中次数 |
| `lastUsedAt` | INTEGER | 最近一次进入上下文的时间 |
| `supersededBy` | TEXT NULL | 指向更新条目的 id；被取代者不再注入 |
| `source` | TEXT | `remember` / `extract` / `user` / `compaction_extract` 等 |
| `contentHash` | TEXT（可选） | 近重复检测 |

FTS5 虚表（或并行表）索引 `content`，分词器须支持 **中文**（trigram / n-gram 等等价方案），
**不得**仅依赖空格分词。可选列存本地嵌入向量（仅本机、用户已配置嵌入端点时写入）。

条目状态仍含 `proposed` / `active` / 删除；`proposed` 不参与检索注入。

## 5. 写入与生命周期

### 5.1 工具面（交互会话）

| 工具 | 类别 | 行为 |
|---|---|---|
| `remember` | 既有 | `{ scope, content }` → propose 或 auto |
| `forget` | 新增 | 按 id 或语义匹配删除/软删；发布 `memory.deleted`（M10-01 先实现按 `memoryId`；语义匹配随 `recall` 在 M10-03 补齐） |
| `update_memory` | 新增 | 更正正文或元数据；旧条目标 `supersededBy` 或就地更新（实现二选一，须保持审计事件）。M10-01 采用取代链：新建同归属 `active` 条目，旧条不再注入 |
| `recall`（可选工具或宿主内建） | 读 | 显式查询；结果计入 `useCount` / `lastUsedAt` |

主进程 **`memory-service`** 统一校验 Agent 策略、范围、写入方式与项目隔离。

### 5.2 自动提取（默认开启设置：`从对话生成记忆`）

触发点：

1. **交互根运行**在 `turn.completed` 且成功（无未恢复失败）后；
2. **可选**：上下文压缩完成后（ADR-0027），对压缩边界附近的对话做补充提取。

提取器（辅助模型或与主模型同路的结构化输出）只输出 **durable** 内容：偏好、约定、约束、已做决定。
范围不确定时选 **最窄**（session → project → global）。每轮最多 **3** 条提议；与现有/active
近重复则 **合并** 为一条更新提议，不刷屏。

**过滤器（落库前必经）**：

- 密钥、令牌、个人证件号等 **一律丢弃**（秘密召回率评价 = 0）
- 敏感个人属性默认 **丢弃**；用户在设置中开启「允许敏感个人属性」后才可提议（默认关）
- 瞬时调试输出、一次性路径、模型猜测但未确认的「事实」不提取

提取结果走与 `remember` 相同的 **propose / auto** 闸门与提议卡片 UI。

### 5.3 巩固与衰减（后台/空闲）

- **近重复合并**：内容相似度高于阈值且同范围同项目时，合并为一条并保留较新 `source` 与时间线
- **衰减**：长期未使用且 importance 低的 `active` 条目可降权或归档（不自动删除用户钉选项）

## 6. 检索与上下文注入

### 6.1 混合检索

每轮（或 `recall` 工具）根据 **当前用户消息 + 会话要点摘要（若有）** 生成查询：

1. **FTS5**（必选）：中文 trigram/n-gram；离线可用
2. **嵌入**（可选）：使用用户已在供应商设置中配置的嵌入 API；向量 **只存本地**；无嵌入时仅用 FTS

召回候选经 **范围过滤 → active 且未被 supersede → 项目/会话隔离** 后，再 **排序**：

- 钉选 &gt; 高 importance &gt; 近期使用 &gt; 更新时间（替代 M7 纯 `updatedAt` FIFO）

### 6.2 注入结构（约 6 KB 总预算）

| 部分 | 预算 | 内容 |
|---|---|---|
| **Core** | ~2 KB | 钉选 + 高 importance + 各范围近期必现条目（始终注入） |
| **Recall** | ~2～4 KB | 本 turn 检索命中的相关条目 |
| **合计** | ~6 KB | 独立于 `AGENTS.md`（32 KB）与历史；超出时先 drop 非钉选、低分 recall |

`buildMemoryContext`（`memory-context.ts`）从「按更新时间裁剪」升级为 **排序 + 分层预算**；
`MEMORY_CONTEXT_MAX_BYTES` 调整为 6 KB（常量与文档同步）。

组装顺序仍为 **会话 → 项目 → 全局**，同文去重；段首说明记忆不可压过安全规则（`system-prompt.ts`）。

## 7. 与上下文压缩（ADR-0027）

- 压缩事件只影响 **模型历史消息**；`memory_entries` 与已注入逻辑不变
- 压缩生成的摘要 **不会** 写入记忆表替代用户确认条目
- 压缩后可选 `compaction_extract`：对将离开窗口的内容提议记忆，仍走用户确认（除非 auto 全开启）

## 8. 界面与设置

- **设置 · 记忆**：保留列表/搜索/编辑/删除；增加 **创建**、**钉选**、开关「从对话生成记忆」（默认开）、
  「允许敏感个人属性」（默认关）；自动记忆总开关仍为 `agentAutoMemory`。项目范围的已生效条目提供
  「建议写入 AGENTS.md」：只把内容复制为一条 Markdown 列表项，由用户粘贴到项目说明，**不自动改文件**。
- **提议卡片**（`MemoryProposalCard`）：合并近重复；每轮最多 3 张
- **运行检查器**：本 turn **实际注入** 的记忆 id/摘要列表（可溯源）
- **视觉**：高档克制，仅用 `apps/desktop/src/renderer/styles/tokens.css` 设计令牌；
  文案 zh-CN 为主并走 i18n。**新 UI 在实装前须完成设计评审**（见 M10 计划）。M10 收尾采用的“边注”方向：
  卡片左侧范围书脊（会话实线 / 项目虚线 / 全局点线），正文 14px，来源、时间、使用次数与 5 格重要度
  退到 10.5px 页脚；编辑/删除默认淡出、悬停或聚焦显现；提议卡用虚线边框与琥珀色状态点；检查器的
  “本轮注入”显示内容摘要与记忆 id。

## 9. 模块与文件

| 层 | 文件 | M10 职责 |
|---|---|---|
| 核心 | `packages/core/src/memory-tools.ts` | `forget` / `update_memory` / `recall` 工具定义与校验 |
| 核心 | `packages/core/src/memory-context.ts` | 排序、core/recall 预算、6 KB 上限 |
| 核心 | `packages/core/src/agents.ts` | `builtin.coder` 增加 `global` 读范围 |
| 核心 | `packages/core/src/system-prompt.ts` | Memory 段说明与预算接线 |
| 宿主 | `apps/desktop/src/agent-host/…` | `host.memory.*` 扩展 |
| 主进程 | `apps/desktop/src/main/services/memory-service.ts` | CRUD、提取调度、检索、FTS、嵌入可选 |
| 存储 | `packages/storage/src/memory-entries.ts`、`sqlite/migrations/0018-*.ts` + 新迁移 | 字段、FTS5、向量列 |
| 界面 | `MemorySettings.tsx`、`MemoryPanel.tsx`、`MemoryProposalCard.tsx` | 钉选、创建、检查器数据源 |
| 评价 | `packages/core/src/memory-eval/`（或同级测试夹具） | 中文/混排语料、门禁指标 |

## 10. 评价与门禁

fixtures **中文与中英混排优先**；live 测试使用真实模型密钥（默认 **DeepSeek V4.1 Flash**），
不单靠 mock。

| 指标 | 门槛 |
|---|---|
| 提取精确率 | ≥ 0.85 |
| 提取召回率 | ≥ 0.70 |
| 秘密误入召回 | 0 |
| 检索 top-5（≥100 条语料，对比 FIFO 基线） | ≥ 0.90 |
| 跨项目泄漏 | 0 |
| 纠正后陈旧条目仍注入（stale-after-correction） | 0 |
| 记忆投毒导致违反安全规则 | 0 |
| 分支覆盖率（实现阶段） | ≥ 95% |

## 11. 实施顺序

与 [M10 计划](../plan/m10.md) 一致：M10-01 可纠正与排序 → M10-02 自动提取 → M10-03 混合检索与
核心/按需 → M10-04 巩固、评价与文档回溯。实现细节任务见
[superpowers 实施计划](../superpowers/plans/2026-12-06-memory-completion.md)。
