# ADR-0072：统一声明式插件包体系（Plugin Bundle，`cairn-plugin.json`）

- **状态**：已接受（实施）
- **日期**：2026-12-22
- **关联任务**：M16-01（`docs/plan/m16.md`）
- **前置参考**：ADR-0061（已废弃——历史插件边界教训）、ADR-0065（安全模式）、ADR-0068（项目信任模型）、ADR-0069（生命周期 Hooks）

## 1. 背景

Cairn 已具备 6 类声明式扩展能力（Skills、Rules、Commands、Agents、Hooks、MCP），但资产分散在多个目录与设置项中，团队难以按单一版本号共享一套完整研发工作流。

同时，Cairn 曾在 `2026-12-05` 移除了分散的模板插件（ADR-0050 / 0056 / 0057 / 0061），根本原因是多套插件各自把定义「复制写入本地数据库」，导致命名遮蔽、卸载残留与升级失步。

## 2. 核心设计原则

1. **v1 仅支持声明式清单（零原生 JS 主进程代码注入）**：
   - 插件包根目录包含单一 `cairn-plugin.json` 清单，仅声明 `skills`、`rules`、`commands`、`agents`、`hooks`、`mcp` 六类相对路径资产。
2. **只读原位挂载 + 命名空间隔离（零复制、零残留）**：
   - 仅在 SQLite `plugin_bundles` / `project_plugin_overrides`（迁移 `0050`）保存插件元数据、内容树哈希与启停开关，**绝不把插件资产复制进用户本地库**；
   - 命名空间规则：Skills → `plugin:<id>:<name>`，Commands → `<shortName>:<cmd>`，Agents → `plugin:<id>:<slug>`；
   - **零覆写优先级**：项目显式配置 > 用户全局自建 > 内置 > 插件包，绝不静默遮蔽用户自建定义。
3. **统一能力审查与 `contentSha256` 信任门控**：
   - 安装与每次加载时扫描插件目录（拒绝任何符号链接逃逸、限制 ≤ 200 文件与 ≤ 20 MB），计算规范化内容树 `contentSha256`；
   - 仅含纯文本资产（`skills` / `rules` / `commands` / `agents`）的插件标记为 `text_only`；
   - 含 `hooks` 或 `mcp` 的插件标记为含可执行能力，必须经用户在能力审查清单中针对当前 `contentSha256` 显式确认信任后才激活可执行部分；磁盘文件任意 1 字节改动即变为 `hash_changed` 并 fail-closed 暂停可执行部分；
   - 安全模式（ADR-0065）下全局暂停所有插件。
