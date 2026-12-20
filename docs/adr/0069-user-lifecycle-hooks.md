# ADR-0069 用户生命周期 Hooks

- 状态：已接受（实施完成）
- 日期：2026-12-20
- 相关决策：[ADR-0068](0068-workspace-trust.md)（项目信任）、
  [ADR-0034](0034-linux-command-sandbox.md) / [ADR-0055](0055-macos-command-sandbox.md)（命令沙箱）、
  [ADR-0005](0005-event-sourcing-and-backup.md)（不可变事件）
- 实现：`packages/protocol/src/hooks.ts`、`packages/core/src/hooks.ts`、
  `packages/core/src/tool-pipeline.ts`、`packages/core/src/run-engine.ts`、
  `apps/desktop/src/main/services/hook-service.ts`、
  `apps/desktop/src/agent-host/host-hooks.ts`

## 背景

用户希望在工具调用与轮次的固定生命周期点挂载自动化脚本（格式化、lint、审计、拦截危险操作）。
这类脚本必须受权限引擎、沙箱和项目信任约束，不能因为 Hook 返回 `allow` 就绕过权限 `deny` / `ask`；
写后 Hook 修改文件后还必须在不可变事件流中追加新的 `file_changes`，否则撤销会报 `changes.conflict`。

## 决定

1. **事件面（首版）**：`beforeToolCall`、`afterToolCall`、`beforeTurn`、`afterTurn`。
   Hook 配置来自用户全局 `<userData>/hooks.json` 与项目 `.cairn/hooks.json`；项目级 Hook 仅在
   ADR-0068 的有效信任为 `true` 时加载，安全模式强制未信任。
2. **配置格式**：`HookConfigSchema` 校验 `event`、`command`、`matcher`（工具名或文件 glob，支持 `a|b`）、
   `timeoutMs`（100–60000，默认 15000）、`allowUnattended`、`enabled`。非法条目跳过，不影响其他 Hook。
3. **执行与判定**：核心只负责纯逻辑（解析、匹配、判定、脱敏），实际 Shell 由主进程注入 `HookRunner`
   执行，强制使用 `SandboxRunner` + `runCommand`、超时与 `AbortSignal`。环境变量注入
   `CAIRN_HOOK_EVENT` / `CAIRN_HOOK_DEPTH`；`depth > 0` 时跳过嵌套 Hook。
   - `beforeToolCall` 的非零退出码或结构化 stdout `{"action":"deny","reason":"..."}` 只能进一步拒绝；
     它永远不能覆盖权限引擎已经作出的 `deny` / `ask` 判定。
   - `afterToolCall` / `beforeTurn` / `afterTurn` 的失败作为附注记录，不影响工具或轮次结果。
   - 无人值守（`unattended: true`）默认跳过未显式设置 `allowUnattended: true` 的 Hook。
4. **时序**：`beforeToolCall` 在 `ToolPipeline` 阶段 5 权限判定与阶段 6 审批通过之后执行；
   `afterToolCall` 在阶段 8 工具执行成功后执行。`beforeTurn` 在轮次启动前、`afterTurn` 在终态事件发出后执行。
5. **文件改动闭环**：`afterToolCall` 执行前对受影响文件做内容快照；若 Hook 改动文件，追加独立的
   `file_changes` 记录（不篡改原记录，ADR-0005）并重新调用 `notifyFileChanged`，保证 `changes.revert`
   按字节匹配且模型拿到格式化后的最新诊断。
6. **不可信数据**：Hook 的 stdout / stderr 与结构化 reason 经 `redact` 过滤后作为系统附注进入工具结果，
   不得被模型当作用户指令执行。

## 后果

- 首版基础层可独立严格测试；后续接入只需注入 `HookRunner` 与 ToolPipeline / RunEngine 回调。
- 权限引擎仍是唯一授权源；Hook 只增加拒绝能力，不扩大权限。
- 无人值守与嵌套深度两道守卫避免脚本递归或卡住定时任务。
