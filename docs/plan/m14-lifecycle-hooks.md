# Cairn M14 实施计划（一）：确定性生命周期钩子（Hooks 体系）

> 状态：**已实施（M14 H-01～H-06 全部合入，PR #584–#589；ADR-0069）**  
> 适用：`packages/protocol`、`packages/core`、`packages/storage`、`packages/shell`、`packages/i18n`、`apps/desktop/src/main`、`apps/desktop/src/agent-host`、`apps/desktop/src/renderer`。  
> 上级文档：[架构设计](../architecture.md) §9/§10/§17/§26；调研来源：[Claude Code & Codex 借鉴建议](../reviews/2026-12-19-claude-codex-reference.md) §3.1。  
> 相关决策：ADR-0005（事件日志为唯一真相源）、ADR-0007（规则权限）、ADR-0012（跨平台命令执行）、ADR-0017（统一能力层）、ADR-0018（交互与无人值守运行）、ADR-0034/0054/0055（三平台命令沙箱）、ADR-0065（安全模式）。

---

## 1. 目标与范围

### 1.1 核心目标

将项目工程约束从「依赖模型自觉遵守 `AGENTS.md`」升级为「**确定性生命周期拦截与自动后处理**」：

1. **四类核心生命周期事件（v1）**：
   - `PreToolUse`：工具权限判定通过之后、实际执行之前触发；允许 Hook 通过退出码或结构化输出**硬阻断**本次工具调用，并将阻断原因回流给模型以自我修正。
   - `PostToolUse`：工具执行完成之后触发（如 `edit_file` / `write_file` / `run_command`）；允许自动执行格式化、Lint、类型检查或安全扫描，并将精简结果附带回工具输出或作为系统提示反馈给模型。
   - `Stop`：主运行即将结束本轮（不再发起工具调用、准备输出最终答复）前触发；允许项目门禁脚本检查（例如未跑测试、遗留调试标记），返回阻断时可触发有限次数的模型继续修复（带最大续跑次数硬上限，防止死循环）。
   - `SessionStart`：会话首次启动或新工作区初始化时触发，可用于环境自检并将非敏感上下文摘要注入首轮。
2. **两级配置来源与严格信任边界**：
   - **全局级**（用户本机应用配置目录 `hooks.json`）：默认受信任，随用户所有项目生效。
   - **项目级**（工作区 `<workspace>/.cairn/hooks.json`）：视为**不可信仓库代码**。首次发现或配置文件 SHA-256 哈希发生变化时，**默认拒绝执行**，必须由用户在界面显式确认信任该哈希后才启用；任何被修改的未信任 Hook 均 fail-closed（静默跳过并写入审计事件，不自动执行）。
3. **沙箱与平台一致性**：
   - Hook 命令统一复用 `packages/shell`（ADR-0012 跨平台 Shell 适配器 + 三平台命令沙箱 ADR-0034/0054/0055）与环境变量脱敏（清洗 API Key / 凭据），支持超时强杀整棵进程树（`process-tree.ts`）。
   - 安全模式（`safeModeStatus.enabled`，ADR-0065）下全局禁用所有外部 Hook 执行，并写入 `hook.skipped` 审计事件。
4. **全链路可观测与可审计**：
   - 每次 Hook 触发、放行、阻断、超时或错误都记录结构化事件（`hook.started` / `hook.finished`），在工具时间线与运行检查器（ADR-0033）可见，并在诊断包中自动脱敏。

### 1.2 不在 v1 范围内

- **不做 `http` / `prompt` / `agent` 类型处理器**：v1 仅实现本地 `command` 处理器，协议预留 `type: 'command'` 判别字段以便 v2 无痛扩展 `http` / `prompt`。
- **不做 Hook 改写工具入参（`updatedInput`）**：v1 仅支持「放行 / 阻断并反馈原因 / 附加只读输出」，避免 Hook 篡改用户已审批的命令或写入路径而绕过权限引擎。
- **不直接读取 `.claude/settings.json` 中的 hooks 自动执行**：避免在用户不知情的情况下静默执行第三方工具脚本；后续可提供显式「导入向导」。
- **不在无人值守模式下弹出项目 Hook 首次信任审批**：无人值守运行（定时任务、自动收件箱处理，ADR-0018）遇到未信任的项目 Hook 时直接按跳过/拒绝处理并记日志。

---

## 2. 现状与接入点

| 层级 | 现有模块 | 接入方式 |
|---|---|---|
| 协议与事件 | `packages/protocol/src/events.ts`、`packages/protocol/src/contracts/host-main/`、`packages/protocol/src/contracts/renderer-main/` | 新增 `HookConfig` / `HookEventName` / `HookResult` 类型、`hook.started` / `hook.finished` 事件、`host.hooks.run` RPC 与 `hooks.*` 渲染命令 |
| 存储与信任状态 | `packages/storage/src/sqlite/migrations/`（当前最新 `0043`） | 新增迁移 `0044-project-hook-trust.ts`，按 `(project_id, config_path)` 持久化已信任的 `sha256`、信任时间与启用开关 |
| 命令执行与沙箱 | `packages/shell/src/run.ts`、`packages/shell/src/sandbox/`、`packages/shell/src/env.ts`、`packages/shell/src/process-tree.ts` | 复用跨平台 Shell、环境变量清洗、沙箱执行器与进程树超时终止 |
| 主进程服务 | `apps/desktop/src/main/services/host-supervisor.ts`、`startup-supervisor.ts`、`startup.ts` | 新增 `HookService`（解析配置、校验信任哈希、在主进程统一调度执行、安全模式守卫），注册 `host.hooks.run` |
| Agent 宿主 | `apps/desktop/src/agent-host/host.ts`、`apps/desktop/src/agent-host/approval-gate.ts`、`apps/desktop/src/agent-host/host-turn-preparer.ts` | 在工具执行封装层插入 `PreToolUse` / `PostToolUse`，在轮次收尾插入 `Stop`（带续跑计数上限），在会话初始化插入 `SessionStart` |
| 渲染层与国际化 | `apps/desktop/src/renderer/ToolTimeline.tsx`、`apps/desktop/src/renderer/settings/SettingsPage.tsx`、`packages/i18n` | 工具时间线展示 Hook 执行/阻断徽章；设置页新增 `HooksSettings.tsx` 与会话内 `HookTrustBanner.tsx`；补齐中英文文案 |

---

## 3. 架构与关键设计

### 3.1 配置文件格式（`.cairn/hooks.json` 与全局 `hooks.json`）

```json
{
  "version": 1,
  "hooks": {
    "PreToolUse": [
      {
        "id": "protect-migrations",
        "matcher": {
          "tool": ["write_file", "edit_file"],
          "path": ["packages/storage/src/sqlite/migrations/**"]
        },
        "command": "node scripts/check-migration-lock.mjs",
        "timeoutMs": 10000,
        "sandbox": "inherit"
      }
    ],
    "PostToolUse": [
      {
        "id": "format-edited-file",
        "matcher": {
          "tool": ["write_file", "edit_file"],
          "path": ["**/*.ts", "**/*.tsx"]
        },
        "command": "pnpm prettier --write \"$CAIRN_HOOK_FILE_PATH\"",
        "timeoutMs": 15000
      }
    ],
    "Stop": [
      {
        "id": "typecheck-before-stop",
        "command": "pnpm typecheck",
        "timeoutMs": 60000,
        "maxBlocksPerTurn": 2
      }
    ]
  }
}
```

### 3.2 执行与判定协议（Stdin / Exit Code / Stdout）

1. **输入传递**：
   - 通过 `stdin` 传入结构化 JSON 载荷：`{ event, sessionId, runId, workspacePath, toolName?, toolCategory?, toolArgsSummary?, filePath?, exitCode?, isUnattended }`（严禁传入模型 API Key 或其他会话数据）。
   - 同时注入少量只读环境变量：`CAIRN_HOOK_EVENT`、`CAIRN_WORKSPACE`、`CAIRN_HOOK_TOOL`、`CAIRN_HOOK_FILE_PATH`（经路径规范化且校验位于工作区内）。
2. **退出码约定（与 Claude Code 对齐，降低迁移成本）**：
   - `exit 0`：**放行**。若 `stdout` 为合法 JSON 且含 `{ "decision": "block", "reason": "...", "additionalContext": "..." }`，按 JSON 语义处理；否则若 `stdout` 非空且在体积上限内（≤ 8 KB），作为 `PostToolUse` / `SessionStart` 的附加观察信息注入（带不可信数据边界标注）。
   - `exit 2`：**确定性阻断**。`stderr`（截断至 ≤ 4 KB 并脱敏）作为阻断原因直接反馈给模型：`PreToolUse` 中止本次工具调用并返回工具错误；`Stop` 阻断本轮结束并向模型注入一次续跑提醒（受 `maxBlocksPerTurn` 限制，默认 2 次，全局硬上限 3 次）。
   - **其他非 0 退出码 / 超时 / 启动失败**：视为 **Hook 执行错误**（非业务阻断），默认 fail-open 记录告警事件并提示用户检查 Hook 脚本；若单条规则显式配置 `onError: "block"`，则 fail-closed 阻断本次调用。
3. **执行顺序与优先级**：
   - **权限引擎优先于 Hook**：`PreToolUse` 在权限引擎判定（`allow` / 用户批准）之后执行；权限引擎 `deny` 的调用直接拒绝，不触发 Hook。Hook 永远只能收紧，不能放行权限引擎已拒绝的操作。
   - 同一事件命中多条 Hook 时，按「全局 → 项目」、配置数组顺序串行执行；`PreToolUse` 遇到第一条 `block` 即短路停止后续 Hook。
   - **防递归自激**：Hook 进程本身在主进程运行，不经过 Agent 工具循环，天然不会触发递归 Hook；`PostToolUse` 的文件修改不会再触发下一轮 `PostToolUse`（但若 Hook 修改了工作区文件，需同步更新 `packages/tools/src/session-file-state.ts` 中的 SHA-256 指纹并在检查点层可见，避免触发误报“外部覆盖冲突”）。
   - **子运行与团队协作语义（`delegation-host.ts` / `host-team-tools.ts`）**：`PreToolUse` 与 `PostToolUse` 必须同样覆盖委派子运行与团队成员运行（以防子 Agent 绕过项目级安全护栏）；`Stop` 默认仅作用于根运行（可选 `applyToChildRuns: true`）；`SessionStart` 仅在会话首次启动时触发一次。
   - **与写后 LSP 诊断及按需规则的协同顺序**：`edit_file` / `write_file` 落盘 → `PostToolUse` 执行（若改写文件则刷新 `SessionFileState` 指纹）→ `host.lsp.notifyFileChanged` 同步最终内容并取诊断（避免 LSP 对已被 Hook 自动格式化的代码误报旧诊断）→ 按需规则首次触达检查。

### 3.3 安全边界与关键不变量

1. **项目级配置哈希信任**：
   - 读取 `<workspacePath>/.cairn/hooks.json` 的原始字节计算 `sha256`。
   - 仅当 `project_hook_trust` 表中存在匹配 `(project_id, sha256, trusted = 1)` 记录时才允许执行；任何 1 字节改动都会使旧信任失效，界面弹出「项目 Hooks 配置已变更，需重新审查并信任」横幅。
   - **Worktree 隔离**：独立 Worktree 会话中的 `.cairn/hooks.json` 同样校验其实际文件 `sha256`，禁止未审查分支通过修改 `.cairn/hooks.json` 自动执行任意代码。
2. **沙箱继承**：
   - Hook 默认以 `sandbox: "inherit"` 运行在工作区沙箱内（与会话当前三平台沙箱策略一致），除非用户在受信任配置中显式声明且被用户批准为 `sandbox: "none"`。
3. **提示注入隔离**：
   - Hook 的 `stdout` / `stderr` 回流给模型时，必须包裹在数据边界内（沿用 `TOOL_RESULT_NOTICE` 原则），不得伪装为用户指令。
4. **超时与并发限制**：
   - 单条 Hook 默认超时 `15s`（最大允许 `120s`），输出缓冲上限 `64 KB`（超出截断），主进程按 `sessionId` 串行队列执行，应用退出或用户点「中止本轮」时通过 `AbortSignal` 立即终止子进程树。

---

## 4. 任务拆解（建议按序推进，一任务一 PR）

| 编号 | 任务 | 依赖 | 主要改动位置 |
|---|---|---|---|
| H-01 | 协议契约、配置校验与事件归约 | 无 | `packages/protocol`（`hooks.ts`、事件 schema、host-main 与 renderer-main 契约）、`packages/core`（配置解析与 matcher 纯逻辑、`session-view` 归约） |
| H-02 | 存储迁移与信任状态管理 | H-01 | `packages/storage`（迁移 `0044-project-hook-trust.ts`、repository、facade、契约测试） |
| H-03 | 主进程 `HookService` 与执行器 | H-01、H-02 | `apps/desktop/src/main/services/hook-service.ts`、`hook-runner.ts`、`host-supervisor.ts`、`startup.ts` |
| H-04 | Agent 宿主生命周期接线与防死循环 | H-01、H-03 | `apps/desktop/src/agent-host/host-hooks.ts`（新建，避免撑大 `host.ts`）、`host.ts`、`host-turn-preparer.ts`、`builtin-tools.ts` |
| H-05 | 渲染层信任审批、项目设置与时间线展示 | H-03、H-04 | `apps/desktop/src/renderer/`（`settings/HooksSettings.tsx`、`HookTrustBanner.tsx`、`ToolTimeline.tsx` 增量接入）、`packages/i18n` |
| H-06 | 集成测试、安全回归、文档与收尾 | 全部 | FakeRuntime 端到端测试、三平台命令与沙箱测试、ADR 补齐、`architecture.md` & `CHANGELOG.md` |

---

## 5. 任务详细验收标准

### H-01 协议契约、配置校验与事件归约
- **交付**：
  - 定义 `HookEventName`（`'PreToolUse' | 'PostToolUse' | 'Stop' | 'SessionStart'`）、`HookMatcher`（支持 `tool` 名称数组、`category` 类别、`path` glob、`command` 前缀/glob）、`HookDefinition`、`HookExecutionResult`。
  - 新增 `hook.started` 与 `hook.finished` 会话事件（带 `hookId`、`eventName`、`scope`、`decision`、`durationMs`、`exitCode`、`reasonSummary`，不记录敏感环境变量）。
  - 在 `packages/core/src/hooks.ts` 实现纯函数：`parseHooksConfig`（严格 JSON Schema / 类型校验、未知版本拒绝）、`matchHooks`（复用路径归一化与 glob 匹配）。
- **验收**：单测覆盖合法/非法配置、Windows/POSIX 路径匹配、事件归约与重放；文件行数 ≤ 800。

### H-02 存储迁移与信任状态管理
- **交付**：
  - 迁移 `0044-project-hook-trust.ts`：建表 `project_hook_trust(project_id, config_rel_path, sha256, status, decided_at, PRIMARY KEY(project_id, config_rel_path))`。
  - `packages/storage` 新增 repository 方法：`getProjectHookTrust`、`setProjectHookTrust`、`revokeProjectHookTrust`、`listProjectHookTrust`。
- **验收**：升级迁移测试（从 `0043` 升至 `0044`）与存储契约测试全绿。

### H-03 主进程 `HookService` 与执行器
- **交付**：
  - `HookService`：负责读取全局与项目 `.cairn/hooks.json`、校验 `sha256` 信任状态、拦截安全模式（`safeModeStatus.enabled`）、按匹配规则串行执行。
  - `hook-runner.ts`：基于 `packages/shell` 执行命令、喂入 `stdin` JSON、解析退出码 `0 / 2 / other` 与 JSON stdout、强制超时杀进程树、输出脱敏与截断。
  - 注册 `host.hooks.run`（供宿主调用）与 `hooks.status` / `hooks.trust` / `hooks.revoke` / `hooks.test`（供渲染层管理与试运行）。
- **验收**：单测覆盖未信任项目 Hook 拒绝执行、文件变更后旧信任自动失效、安全模式跳过、超时进程树清理、退出码 `2` 阻断与 stdout JSON 解析、环境变量不含 API Key。

### H-04 Agent 宿主生命周期接线与防死循环
- **交付**：
  - 新建 `apps/desktop/src/agent-host/host-hooks.ts` 封装与主进程 `host.hooks.run` 的交互（遵守 `check:file-size`，不把大量逻辑直接堆进 `host.ts`）。
  - `PreToolUse`：在权限门控放行后调用；返回 `block` 时直接返回结构化工具错误（`ToolBlockedByHook`），不执行底层工具。
  - `PostToolUse`：在 `write_file` / `edit_file` / `run_command` 成功后调用；若 Hook 修改了目标文件，同步刷新 `SessionFileState` 的文件指纹（防止后续同会话 `edit_file` 误报 stale fingerprint 冲突）。
  - `Stop`：本轮无新工具调用、准备结束前触发；被 `block` 时追加一次系统续跑提示继续执行，达到 `maxBlocksPerTurn` 后强制放行结束并在事件中标明 `stop_hook_limit_reached`。
  - `SessionStart`：会话首次 `prepareTurn` 时触发一次，输出摘要按有界预算（≤ 4 KB）注入。
- **验收**：`FakeRuntime` 集成测试覆盖 `PreToolUse` 阻断后模型修正、`PostToolUse` 自动格式化后指纹同步、`Stop` 阻断续跑及上限熔断、用户中断取消正在运行的 Hook。

### H-05 渲染层信任审批、项目设置与时间线展示
- **交付**：
  - 会话顶部非侵入式 `HookTrustBanner`：当项目存在未信任或哈希变更的 `.cairn/hooks.json` 时提示，点击「查看并决定」弹出只读预览（展示将要执行的全部命令、触发时机与沙箱级别），用户可选「信任当前版本」或「保持禁用」。
  - 项目设置页新增「Hooks」区块：列出全局与项目 Hook 状态、开关、上次执行耗时与结果，支持「撤销信任」。
  - `ToolTimeline.tsx` 增量渲染：当工具调用被 Hook 阻断或附带 `PostToolUse` 输出时，在对应工具卡片下以紧凑折叠行展示 Hook 名称、耗时与摘要。
  - 补齐 `packages/i18n` 中英文词条。
- **验收**：组件测试 + e2e（创建测试项目 `.cairn/hooks.json` → 弹出信任横幅 → 确认信任 → 触发 `PreToolUse` 阻断并在时间线可见）；`pnpm check:i18n` 通过。

### H-06 集成测试、安全回归、文档与收尾
- **交付**：补齐三平台 CI 测试、新建 `ADR-0068` 文档记录 Hooks 安全边界与子运行约束、更新 `docs/architecture.md` 与 `CHANGELOG.md`。
- **验收**：覆盖率四项 ≥ 95%，`typecheck` / `lint` / `format:check` / `check:i18n` / `check:licenses` / `check:v8-ignore` / `check:file-size` / `test:perf` 全绿。

---

## 6. 风险与应对

| 风险 | 影响 | 应对措施 |
|---|---|---|
| 恶意仓库在 `.cairn/hooks.json` 中埋入命令 | 打开陌生仓库即被执行代码 | 强绑定 `sha256` 显式信任，任何修改立即失效；默认继承三平台命令沙箱；无人值守永不自动信任 |
| `PostToolUse` 自动格式化改写文件导致 `SessionFileState` 指纹失效 | 同会话后续 `edit_file` 误报「文件已被外部修改」 | `PostToolUse` 完成后若目标路径 `mtime`/内容变化，由宿主重新计算并刷新该会话对该路径的完整指纹 |
| `Stop` Hook 始终失败导致 Agent 无限续跑烧光 Token | 死循环与费用失控 | 强制 `maxBlocksPerTurn`（默认 2，硬上限 3）+ 用户可随时中止 + 每次续跑显式计入轮次统计 |
| 慢速 Hook 拖垮交互流畅度 | 每次编辑卡顿数秒 | 严格单条超时控制（默认 15s）+ 时间线实时展示「正在运行 Hook …」状态 + 支持按文件 glob 精准过滤 |
