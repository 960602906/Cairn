# ADR-0057 Agent 模板插件

- 状态：已废弃（2026-12-05：官方目录、启动同步与插件市场 UI 移除，待重新规划；Agent 本地 JSON 导入与已安装插件仍保留）
- 日期：2026-12-02
- 相关决策：ADR-0056、ADR-0050、ADR-0016
- 相关文档：[架构设计](../architecture.md) §3；[供应商插件](../dev/provider-plugins.md)

## 背景

内置探索员、审查员与测试员随应用发布，更新需发版。团队模板插件（ADR-0056）已证明官方目录 + 本地 JSON 的可行性；协作型 Agent 应以同样方式交付，仅保留 `builtin.coder` 为真正的内置 Agent。

## 决定

- **仅 `builtin.coder` 为内置 Agent**；探索员、审查员、测试员改为官方 Agent 插件（`agent-explorer` 等）。
- **插件是 JSON 文件**，装在 `agent-plugins/`，格式为 `AgentPluginManifest`（`type: agent`），`agent` 字段为 `AgentDraftFields`（不含 id；已安装 id 为插件 `id`）。
- **官方目录**与供应商共用 `cairn-provider-plugins`：`index.json` 中 `type: "agent"` 的项进入 Agent 目录；文件默认 `agents/<id>.json`。
- **显示名**使用 `agent.name`（`LocalizedText`），不是 envelope 的 `name`。
- **来源**：`.provenance.json` 记录官方/第三方；`agent.list` 合并插件 Agent；`AgentSource` 扩展 `official` / `third-party` / `local`（Markdown 导入仍为 `imported`）。
- **只读**：插件 Agent 不可编辑；卸载通过删除插件文件。
- **`builtin.coder` 委派**：静态定义 `allowedAgents: []`；运行时有官方插件安装则动态合并 `agent-explorer`、`agent-reviewer`、`agent-tester`。
- **自动同步**：`agent-plugins/.state.json` 记录用户卸载的官方项；启动后 `syncOfficial` 与团队插件并行。
- **团队模板**：`coordinator` 仍为 `builtin.coder`；成员引用插件 id；可选 `agents` 捆绑字段供离线安装。
- **IPC**：`agentPlugin.*`、`agentCatalog.*`（含 `agentCatalog.sync`）。
- **UI**：本 ADR 不包含 React 实现。

## 备选方案

- **继续四个内置 Agent**：无法独立更新官方协作 Agent，与团队插件模型不一致。
- **团队捆绑导入代替 Agent 插件**：目录无法单独浏览/安装 Agent，职责不清。