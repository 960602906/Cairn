# ADR-0062 记忆检索、自动提取与生命周期

- 状态：已接受（待实施）
- 日期：2026-12-06
- 上级决策：[ADR-0019](0019-memory-scopes.md)（三层范围，不修改）
- 相关决策：[ADR-0027](0027-context-compaction.md)（压缩不替代记忆）、
  [ADR-0018](0018-interactive-and-unattended-runs.md)（无人值守写入闸门）、
  [ADR-0020](0020-hub-and-spoke-delegation.md)（子 Agent 只读记忆、主会话可提取）
- 相关文档：[记忆补全设计](../design/memory-completion.md)、[M10 计划](../plan/m10.md)

## 背景

M7 按 ADR-0019 实现了三层隔离、`remember` + 用户确认、按更新时间 FIFO 注入与设置页管理。
实际使用中的缺口：用户必须主动说「记住」；纠正后旧条目仍可能被注入；中文检索效果差；
相关约定在条目变多后容易被 FIFO 裁掉；无人值守与定时任务无法在「无用户」时安全提议写入。

产品希望在 **不推翻三层范围**、**不引入托管记忆 SaaS 或知识图谱** 的前提下，补齐提取、
遗忘/更新/取代、混合检索与分层注入，并把记忆明确视为不可信背景。

## 决定

### 1. 保留 ADR-0019 的三层范围

会话、项目、全局继续严格隔离；提取、更新、遗忘、检索、排序与注入 **全部** 在此模型内完成。
不采用跨层扁平索引，不把记忆托管给 Mem0/Zep 等外部服务，不用知识图谱作为主存储。

### 2. 自动提取 + 既有 `remember`

- 交互根运行在成功回合结束后 **自动提取** durable 事实（偏好、约定、约束、决定），**默认以提议**
  落库（设置「从对话生成记忆」默认开启）。
- 保留 `remember`；新增 `forget`、`update_memory`；支持 **supersede** 链，使更正后旧条目不再注入。
- 每轮最多 3 张提议卡片；近重复合并。秘密/令牌/个人证件丢弃；敏感个人属性默认丢弃（独立设置
  默认关）。
- 上下文压缩（ADR-0027）后可 **可选** 再提取；压缩摘要 **不得** 写入记忆表替代已确认条目。

### 3. 混合检索与分层注入

- **SQLite FTS5** 为必选路径，分词须支持 **中文**（trigram/n-gram 等），不得仅依赖空格分词 +
  嵌入作为唯一中文方案。
- **嵌入** 可选：仅用用户已配置的供应商嵌入 API，向量 **只存本地**；无嵌入时中文检索仍须达标。
- 每轮注入：**always-on core（约 2 KB）** + **按需 recall（约 2～4 KB）**，总记忆预算约 **6 KB**，
  与 `AGENTS.md`、对话历史独立；**钉选** 条目不因 FIFO 被裁。
- 排序综合 pin、importance、useCount、lastUsedAt、更新时间，替代 M7 纯 FIFO。

### 4. Agent 策略与写入闸门（延伸 M7）

- `builtin.coder`：**读 + 提议写** session、project、**global**（用户已确认）；仍默认 propose。
- explorer / reviewer / tester：读 session + project，**写 never**；主会话可从委派结果提取。
- 用户 Agent：默认 propose；向导默认 session + project，global 须显式开启。
- 默认写入路径仍为 **propose**；`agentAutoMemory` **默认关**。无人值守/定时在无 auto 全开启时
  **不得** propose（无确认对象）。

### 5. 安全与边界

- 记忆为 **不可信背景**，不得覆盖安全规则；CI 须含记忆投毒与泄漏用例。
- 不自动编辑 `AGENTS.md`/Skill；可提示「建议写入项目说明」。
- 无云端记忆同步、无 Cairn 嵌入云、不用原始聊天全文检索替代可编辑记忆。

## 备选方案

- **托管记忆服务（Mem0/Zep）**：减少自研，但违背本地优先、范围隔离与数据驻留假设。
- **仅扩大 FIFO 上限**：不解决检索与纠正；中文与规模问题依旧。
- **只用嵌入、不用 FTS**：离线与中国语文本检索不可靠。
- **压平三层为单一向量库**：跨项目泄漏风险高，与 ADR-0019 冲突。

## 后果

- 需要新迁移（条目元数据、FTS5、可选向量列）、主进程提取与检索管线、工具与 UI 扩展。
- `MEMORY_CONTEXT_MAX_BYTES` 从 4 KB 升至约 6 KB；注入逻辑复杂度上升，须用评价集与 ≥95% 覆盖率约束。
- M7 文档中「按更新时间裁剪」的描述在 M10 实施后由 Runtime §22 与 ADR-0019 实施节指向本 ADR。
- `builtin.coder` 的 `global` 范围属产品行为变更，须在 M10 与 Agent 文档中明示。

## 实施

按 [M10 计划](../plan/m10.md) 分四阶段交付；Canonical 设计见
[记忆补全设计](../design/memory-completion.md)；任务分解见
[superpowers 实施计划](../superpowers/plans/2026-12-06-memory-completion.md)。
