# ADR-0068 项目信任模型（Workspace Trust）

- 状态：已接受（实施完成）
- 日期：2026-12-20
- 相关决策：[ADR-0031](0031-session-worktree.md)（隔离 Worktree）、
  [ADR-0065](0065-crash-fallback-and-safe-mode.md)（安全模式）、
  [ADR-0067](0067-session-collaboration.md)（跨会话通信与项目隔离）
- 实现：`packages/storage/src/sqlite/migrations/0044-project-trust.ts`、
  `packages/protocol/src/contracts/renderer-main/project.ts`、
  `apps/desktop/src/main/services/project-service.ts`、
  `apps/desktop/src/main/services/workspace-trust-service.ts`、
  `apps/desktop/src/renderer/ProjectTrustBanner.tsx`、
  `apps/desktop/src/renderer/WorkspaceList.tsx`

## 背景

打开一个仓库不等于信任仓库里的可执行配置。`.cairn/` 目录中的配置分为两类：

- **受控只读 / 提示类**：`AGENTS.md`、`.cairn/skills`、`.cairn/commands`。它们只作为提示词或模板注入模型，
  不直接触发宿主机命令，但仍可能引导模型行为，注入时必须标注为不可信项目上下文。
- **可执行 / 越权风险类**：`.cairn/hooks.*`（M13-04）与 `.cairn/agents/*.md`（M13-05）中的工具、委派与
  脚本配置。仅打开陌生仓库就自动加载它们，会带来本地命令执行与越权风险。

已有 `readAgentsMd` / `enableProjectSkills` 只是功能开关，不表达“用户是否信任该仓库”。

## 决定

1. **项目信任状态**：
   - 每个项目持久化 `trustState: 'unknown' | 'untrusted' | 'trusted'`。
   - 新建项目与历史项目迁移后均为 `unknown`（未信任）；只有用户在界面显式确认后才变为 `trusted`。
   - 用户可在工作空间菜单中撤销信任（设为 `untrusted`），撤销后再次显示受限提示条。
   - 有效信任 `effectiveTrusted = trustState === 'trusted' && !safeMode`。
2. **分层边界**：
   - `AGENTS.md`、`.cairn/skills`、`.cairn/commands` 继续由独立开关控制（`readAgentsMd`、
     `enableProjectSkills`，项目命令由 M13-02 服务提供），但注入模型时始终标注不可信项目来源。
   - `.cairn/hooks.*` 与 `.cairn/agents/*.md` **必须**受有效信任门控；未信任或安全模式下静默忽略，
     并在 `project.configStatus` 查询结果中对每个条目返回 `blockedByTrust: true`。
3. **Worktree 与安全模式**：
   - 隔离 Worktree 会话继承所属主项目的信任状态，但读取当前 Worktree 路径下的 `.cairn/` 配置。
   - 安全模式开启时强制视为未信任，禁用所有项目级 Hooks 与项目 Agent，即使项目此前已确认信任。
4. **存储与协议**：
   - 迁移 `0044_project-trust` 在 `projects` 表新增 `trust_state TEXT NOT NULL DEFAULT 'unknown'`，
     带取值约束；对降级测试夹具可安全重放（重复列忽略）。
   - `ProjectSummary.trustState` 暴露当前状态；`project.update` 支持更新 `trustState`；
     `project.configStatus` 返回信任状态、安全模式、有效信任以及 `.cairn/hooks.*` / `.cairn/agents/*.md`
     的 `blockedByTrust` 状态。
5. **界面与无人值守**：
   - 会话顶部显示非阻塞受限提示条，提供「确认信任」；工作空间菜单可授予 / 撤销信任。
   - 无头 / 定时任务等无人值守场景不得绕过有效信任；M13-04 的 Hooks 加载与 M13-05 的项目 Agent 加载
     必须通过 `workspace-trust-service` 的 `isTrusted` / `configStatus` 判定。

## 后果

- 默认更安全：仅打开仓库不会启用项目级可执行配置；用户确认一次后同一项目持久生效。
- 未信任项目的 Hooks / 项目 Agent 在状态查询中可见但被阻断，便于界面解释与后续 M13-04/05 接入。
- 安全模式与信任状态解耦但叠加：退出安全模式后恢复项目自身信任状态。
- 项目命令模板不因未信任而隐藏（只读、用户主动触发），但展开内容始终标注为不可信项目来源。
