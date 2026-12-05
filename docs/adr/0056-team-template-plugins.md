# ADR-0056 团队模板插件

- 状态：已恢复为内置模板（2026-12-05：团队模板从 git 记录恢复并改为引用内置 Agent，不再依赖插件；插件与市场部分废弃，数据库表与迁移保留）
- 日期：2026-12-02
- 相关决策：ADR-0050、ADR-0020、ADR-0029
- 相关文档：[架构设计](../architecture.md) §15；[供应商插件](../dev/provider-plugins.md)

## 背景

内置团队模板（`BUILTIN_TEAMS`）随应用发布，更新与本地化都要发版。供应商插件目录（ADR-0050）已在
`cairn-provider-plugins` 仓库用 `type` 区分插件种类；团队模板适合用同样的“只读目录 + 本地 JSON 文件”模式交付。

## 决定

- **插件是 JSON 文件**，装在应用数据目录 `team-plugins/`，格式为 `TeamPluginManifest`（`type: team`），
  展开后与已发布的 `AgentTeam` 等价；可选 `agents` 捆绑非内置 Agent，安装时经 `importPublishedFromPlugin`
  导入并发布。
- **官方目录**与供应商共用 `cairn-provider-plugins`：`index.json` 中仅 `type: "team"` 的项进入团队目录；
  省略 `type` 的项视为 `provider`，不会出现在团队目录里。插件文件默认在 `teams/<id>.json`（`url` 字段）。
- **显示名**使用 `team.name`（`LocalizedText`），不是 envelope 的 `name`；目录项可带 `teamName`。
- **来源**：`.provenance.json` 记录官方/第三方；`team.list` 合并插件模板与用户模板；未安装插件时官方
  范例不出现。团队 id 即插件 id，不做旧 `builtin.team-*` 映射（ADR-0057 起）。
- **只读**：插件模板与内置模板不可编辑；`team.export` 仅对用户模板，导出 JSON 字符串并捆绑引用到的非内置 Agent。
- **自动同步**：`team-plugins/.state.json` 记录用户卸载的官方模板；启动后 `syncOfficial` 安装尚未卸载的官方项。
- **IPC**：`teamPlugin.*`、`teamCatalog.*`（含可选 `teamCatalog.sync`）、`team.export`。
- **UI**：设置页团队模板区浏览目录（与 ADR-0050 供应商目录交互类似）；本 ADR 不包含 React 实现细节。

## 备选方案

- **继续只用内置模板**：无法独立更新官方协作范例。
- **在 `provider-plugins/` 混放**：与 ADR-0050 类型过滤冲突，目录职责不清。