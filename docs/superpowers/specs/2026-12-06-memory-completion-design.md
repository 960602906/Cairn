# 记忆补全设计规格（精简）

> 状态：待实施  
> **Canonical 设计**（实现者首要阅读）：[`docs/design/memory-completion.md`](../../design/memory-completion.md)  
> 里程碑：[M10 计划](../../plan/m10.md) · 决策：[ADR-0062](../../adr/0062-memory-retrieval-and-extraction.md) · 范围基线：[ADR-0019](../../adr/0019-memory-scopes.md)

本文档只锁定范围与决策摘要，**不重复** canonical 中的架构与模块细节。

## 1. 已锁定决策

| 主题 | 决策 |
|---|---|
| 范围模型 | 三层 session / project / global（ADR-0019），全部逻辑在层内完成 |
| 写入默认 | `propose`；`agentAutoMemory` 默认 off；无人值守无 auto 则禁止写 |
| builtin.coder | 读+提议写 session、project、**global** |
| 子 Agent | explorer/reviewer/tester：读 session+project，写 never |
| 用户 Agent | 默认 propose；向导默认 session+project，global 显式开启 |
| 形成方式 | 回合后自动提取（默认提议）+ `remember`；`forget` / `update_memory`；supersede |
| 提取范围 | 仅 durable 偏好/约定/约束/决定；每轮 ≤3 提议；近重复合并 |
| 过滤 | 秘密/令牌/证件丢弃；敏感个人属性默认丢弃（设置默认 off） |
| 检索 | CJK 可用 FTS5 必选；嵌入可选、仅本地、用户已有供应商 |
| 注入 | core ~2 KB + recall ~2～4 KB；总 ~6 KB；pin 不 FIFO 裁 |
| 压缩 | ADR-0027 只压历史；记忆继续注入；摘要不替代记忆 |
| 安全 | 记忆不可信；投毒/覆盖评价为零 |
| AGENTS.md | 不自动编辑；可建议写入项目说明 |
| 排除 | 无 Mem0/Zep/图谱/云同步/聊天全文当记忆 |

## 2. 范围（M10-01～M10-04）

1. **M10-01**：模式字段、forget/update、排序注入、UI 创建/钉选  
2. **M10-02**：post-turn 提取、过滤器、压缩后可选提取、相关设置  
3. **M10-03**：FTS5 中文、混合召回、recall、core/recall 预算  
4. **M10-04**：合并/衰减、eval CI、检查器、文档回溯、UI 设计评审门禁  

## 3. 非目标

- 产品版本号 bump（除非另行要求）
- 自动修复、沙箱、`permissionMode=ask` 默认变更
- 第二套与 canonical 冲突的记忆架构说明

## 4. 评价门槛（实现阶段）

提取精确率 ≥0.85、召回 ≥0.70、秘密 recall=0、检索 top-5 ≥0.90（≥100 条）、跨项目泄漏=0、
stale-after-correction=0、投毒=0；fixtures 中文/混排优先；live 用 DeepSeek V4.1 Flash。

## 5. UI

新界面高档克制，仅 `tokens.css` 令牌；zh-CN + i18n。**视觉实装前须设计批准**（见实施计划）。
