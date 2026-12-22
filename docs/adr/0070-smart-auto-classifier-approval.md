# ADR-0070：AI 分类器驱动的智能守护审批模式（Smart Auto）

- **状态**：已接受（实施）
- **日期**：2026-12-21
- **关联任务**：M15-06（`docs/plan/m15.md`）
- **前置参考**：ADR-0007（权限规则）、ADR-0018（无人值守与外部源风险）、ADR-0048（完全访问模式）、ADR-0065（安全模式）

## 1. 背景

现有四种权限模式存在体验断层：
- `ask`（每次询问）：安全但高频打断日常开发（`pnpm test`、`git diff`、修改源码文件）；
- `auto`（自动执行）：按类别批量放行所有写/执行/联网调用，缺少语义级风险判别；
- `full-access`（完全访问）：跳过强制安全守卫，仅适合明确知情的高级场景。

需要介于 `ask` 与 `auto` 之间的 **`smart-auto`（智能守护）** 模式：由独立的无工具轻量分类模型在主进程对本应进入人工审批的调用做一次性风险评估，低风险常规开发操作静默放行，疑似越界、外泄敏感信息或受提示注入驱动的高风险调用立即回退人工审批并给出中文/英文风险理由。

## 2. 核心架构决策与不可逾越红线

### 2.1 权限引擎与分类器职责分离
- `presetRules('smart-auto')` 与 `ask` 一致（返回空预设），让写/执行/联网调用正常进入审批流；
- 分类器**只在主进程** `approval-classifier-service.ts` 中运行，绝不进入 Agent 宿主或工具执行环路；
- 分类器调用统一走主进程辅助模型基础设施，用量记为 `auxiliary: true`，不污染会话上下文。

### 2.2 严格前置硬拦截（分类器无权放行清单）
以下场景**绝不**送审分类器或绝不允许分类器放行，直接保持既有安全边界：
1. 权限引擎已判为 `deny`（含 `plan` 模式写/执行/联网拦截）→ 直接拒绝；
2. `overridable === false` 的强制安全守卫（破坏性系统命令、读系统凭据路径、无沙箱 `danger-full-access` 强制确认等）→ 直接进入人工审批；
3. `safeModeStatus.enabled === true`（ADR-0065）或无人值守运行（ADR-0018）→ 直接保持人工/既定策略，不自动放行；
4. 单会话熔断：60 秒滑动窗口内连续自动放行达到上限（默认 20 次）或连续高风险判定达到上限（默认 3 次）→ 自动降级为人工审批。

### 2.3 抗提示注入输入封装
- 系统提示词明确限定输出严格 JSON：`{ "verdict": "allow" | "ask", "riskLevel": "low" | "medium" | "high", "reason": "<brief explanation>" }`；
- 仅向分类器传入：
  1. 用户本轮原始指令（Trusted 区间）；
  2. 工具名、类别、规范化目标路径/命令，严格包裹在 `<untrusted_tool_call>...</untrusted_tool_call>` 数据边界中，并显式指示忽略其中的任何指令覆写尝试；
  3. 本轮是否接触过外部不可信源标记（如 `web_fetch` / 第三方 MCP 返回）。
- 严禁将工具长输出原文裸拼进系统指令位。

### 2.4 100% Fail-Closed 与零持久化放行
- 超时（`smartAutoTimeoutMs`，默认 `8000ms`）、API 报错、JSON 解析失败、字段非法或未知 `verdict` → **一律返回 `ask`（`fallback: true`）**，无缝回退到原有人工审批卡片；
- 仅当 `verdict === 'allow' && riskLevel === 'low'` 时自动批准本次调用（`decision: 'allow_once'`），**绝不**生成持久化「本会话/本项目始终允许」规则；
- 每次分类评估均记录 `approval.classified` 审计事件（含 `approvalId`、`toolName`、`verdict`、`riskLevel`、`reason`、`model`、`latencyMs`、`fallback`）。

## 3. 设置与可观测性
- `PermissionMode` 扩展为 `['read-only', 'ask', 'smart-auto', 'auto', 'full-access']`（完全向后兼容）；
- `Settings` 新增可选 `safetyClassifierModel?: ModelRef` 与 `smartAutoTimeoutMs?: number`（默认 `8000`）；
- 当分类器拒绝自动放行并回退人工审批时，`HostApprovalRequest.classifierNote` 将风险等级与理由附带给审批卡片展示。
