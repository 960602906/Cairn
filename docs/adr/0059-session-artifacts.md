# ADR-0059 会话产物（Artifacts）目录与右侧「产物」面板

- 状态：已接受（实施）
- 日期：2026-12-02
- 相关决策：ADR-0005（事件日志为准）、ADR-0007（权限规则引擎）、ADR-0028（计划模式）、ADR-0052（输入框附件）
- 实现：`packages/protocol/src/artifacts.ts`、`packages/core/src/permissions.ts`、
  `packages/tools/src/paths.ts`、`packages/tools/src/write-tools.ts`、
  `apps/desktop/src/main/services/artifact-service.ts`、`apps/desktop/src/renderer/ArtifactsPanel.tsx`、
  `apps/desktop/src/renderer/ArtifactViewer.tsx`

## 背景

Agent 在调研、规划与问题排查过程中产生的临时文档、调查报告、计划快照与生成的图片，此前没有独立的存放与查看位置：若写入项目目录会污染用户的 Git 工作区并触发检查点与改动集；而用户粘贴发送的截图和文档附件也只能在对话流中逐条查找。

## 决定

- **按会话隔离的独立产物目录。** 每个会话拥有位于应用数据目录下的 `<appData>/artifacts/<sessionId>/`；彻底删除会话时一并清理，归档时保留。单文件上限 20 MiB，单会话总容量上限 200 MiB。
- **虚拟前缀 `@artifacts/…`。** 复用内置 `read_file`、`write_file`、`edit_file` 与 `list_dir` 解析 `@artifacts` 虚拟根（经 `resolveWorkspacePath` 与 `realpath` 防软链越界），避免与工作区内的 `artifacts/` 目录重名冲突；命令执行环境注入 `CAIRN_ARTIFACTS_DIR`（清洗后再注入，不放宽 `CAIRN_*` 过滤规则）。
- **草稿区权限与改动边界。** 内置 `write_file` / `edit_file` 写向 `@artifacts/…` 时视为会话私有草稿区：免审批（含 `read-only` 与计划模式），跳过工作区 `changes.record` 与检查点，改发 `artifact.written` 事件；执行命令仍按原权限模式审批。
- **子运行隔离与计划快照。** 委派子运行默认写入 `runs/<runId>/`，可只读访问父运行产物；计划批准时自动导出一份只读 `plan.md` 快照到产物目录。
- **双数据源合并与面板体验。** 主进程 `ArtifactService` 合并 `artifact.written` 事件归因与磁盘扫描（未登记文件标为 `command`），辅以防抖 `fs.watch` 实时推送 `artifact.changed`；右侧工作台新增可添加的「产物」面板与首页入口卡片，分「Agent 产出」与「我发送的附件」两组展示，支持 Markdown 预览/源码切换、图片内嵌、代码高亮、外部应用打开及另存到工作区。

## 后续工作

- 将 `<appData>/artifacts/<sessionId>/` 纳入 macOS Seatbelt、Linux Landlock 与 Windows 命令沙箱的可写白名单，以及设置页存储占用统计与残留清理。
