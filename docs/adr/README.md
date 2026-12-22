# 架构决策记录（ADR）

每条记录描述一个难以事后更改的决策：背景、决定、考虑过的备选方案、取舍和后果。

- **状态**：提议 → 已接受 → （可能）已替代或已废弃。被替代或废弃的记录不删除，只标注被哪条替代，或废弃的日期与原因。
- **修改方式**：不直接改写已接受的结论，而是新增一条 ADR 说明变化和原因。
- **待验证**：标注"待预研"的部分在 M0 验证后更新。

| 编号 | 标题 | 状态 |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | 使用 ADR 记录架构决策 | 已接受 |
| [0002](0002-electron-typescript.md) | 使用 Electron 与全栈 TypeScript | 已接受 |
| [0003](0003-agent-in-utility-process.md) | Agent 运行在独立的 utilityProcess 中 | 已接受 |
| [0004](0004-isolate-pi-behind-agentruntime.md) | 用 AgentRuntime 接口隔离 pi | 已接受 |
| [0005](0005-event-log-as-source-of-truth.md) | 以追加式事件日志作为会话的事实来源 | 已接受 |
| [0006](0006-sqlite-storage-with-migrations.md) | 使用 SQLite 存储并从第一天起支持迁移 | 已接受（引擎待预研） |
| [0007](0007-rule-based-permissions.md) | 基于规则的权限引擎 | 已接受 |
| [0008](0008-checkpoints-and-hunks.md) | 检查点与按块改动记录 | 已接受 |
| [0009](0009-typed-versioned-ipc.md) | 类型化、带版本的进程间通信协议 | 已接受 |
| [0010](0010-credential-provider.md) | 可扩展的凭据提供方与加密存储 | 已接受 |
| [0011](0011-openai-compatible-first.md) | 模型接入以 OpenAI 兼容接口优先 | 部分被 0021 替代 |
| [0012](0012-windows-command-execution.md) | Windows 命令执行方案 | 已接受 |
| [0013](0013-bilingual-i18n.md) | 中英双语国际化 | 已接受 |
| [0014](0014-permissive-dependency-licenses.md) | 只使用宽松许可证的依赖 | 已接受 |
| [0015](0015-pnpm-monorepo.md) | 使用 pnpm monorepo 并强制依赖边界 | 已接受 |
| [0016](0016-agent-definition-and-run.md) | Agent 定义与运行作为一等概念 | 已接受 |
| [0017](0017-unified-capability-layer.md) | 统一能力层：Tools、Skills 与 MCP | 已接受 |
| [0018](0018-interactive-and-unattended-runs.md) | 交互运行与无人值守运行 | 已接受 |
| [0019](0019-memory-scopes.md) | 记忆范围 | 已接受（M7-01～M7-05 实施） |
| [0020](0020-hub-and-spoke-delegation.md) | 多 Agent 采用以父运行为中心的委派模式 | 已接受 |
| [0021](0021-three-api-formats.md) | 首批支持 OpenAI、Anthropic、Gemini 三种接口格式 | 已接受 |
| [0022](0022-prompt-enhancement.md) | 输入优化：由用户触发、确认后发送 | 已废弃 |
| [0023](0023-platform-and-pluggable-engine.md) | 自研平台 + 可插拔 Agent 引擎（首选 pi） | 已接受 |
| [0024](0024-conversation-first-visual-style.md) | 界面采用“对话风”视觉风格 | 已接受 |
| [0025](0025-product-name-cairn.md) | 产品命名为 Cairn（石标） | 已接受 |
| [0026](0026-mcp-in-main-process.md) | MCP 连接放在主进程，宿主经 RPC 调用 | 已接受 |
| [0027](0027-context-compaction.md) | 上下文压缩：摘要替换模型历史，原始事件保留 | 已接受 |
| [0028](0028-plan-mode.md) | 计划模式：结构化计划、只读轮次与两个工具 | 已接受 |
| [0029](0029-custom-agents.md) | 自定义 Agent 存储、版本与运行隔离 | 已接受 |
| [0030](0030-multi-run-delegation.md) | 同一宿主内的多运行、父子运行与委派边界 | 已接受 |
| [0031](0031-isolated-workspaces.md) | 隔离工作区与改动集合并 | 已接受（M4-08 / M4-09） |
| [0032](0032-activity-center.md) | 活动中心与跨会话审批聚合 | 已接受（M4-06） |
| [0033](0033-run-inspector-and-snapshots.md) | 运行检查器与上下文快照 | 已接受（M4-04） |
| [0034](0034-windows-command-sandbox.md) | Windows 命令沙箱 | 已接受（M5-04 / M5-05、M5-10 验收） |
| [0035](0035-windows-packaging.md) | Windows 打包与分发 | 已接受（M5-02 / M5-03、M5-10 验收） |
| [0036](0036-auto-update-signing-and-rollback.md) | 自动更新、代码签名与回滚 | 已接受（M5-06～M5-08、M5-10 验收） |
| [0037](0037-composer-mentions.md) | 输入框的 `@` 引用 | 已接受 |
| [0038](0038-task-list-independent-of-plan-mode.md) | 待办列表独立于计划模式 | 已接受（核心解耦已落地） |
| [0039](0039-open-source-license-and-dco.md) | 开源许可证（MIT）与贡献者协议（DCO） | 已接受 |
| [0040](0040-linux-credential-refusal.md) | Linux 无系统密钥环时显式拒绝保存凭据 | 已取代（→ [0051](0051-local-credential-persistence.md)） |
| [0041](0041-macos-packaging-and-notarization.md) | macOS 打包、签名与公证 | 已接受（M6-02） |
| [0042](0042-linux-packaging.md) | Linux 打包与桌面集成 | 已接受（M6-03） |
| [0043](0043-cross-platform-ci-and-release.md) | 跨平台 CI 与发布流水线 | 已接受（M6-07；2026-12-08 修订产物命名） |
| [0044](0044-user-questions.md) | 用户提问：`ask_user` 工具与选项卡片 | 已接受 |
| [0045](0045-auto-fix-push-boundary.md) | 自动修复的推送边界：受控 Git 工具与分支守卫 | 已废弃 |
| [0046](0046-message-edit-and-regenerate.md) | 消息编辑重发与重新生成：追加式回退事件 | 已接受 |
| [0047](0047-goal-mode.md) | 目标模式：可验证完成条件、独立判定与自动续轮 | 已接受（实施） |
| [0048](0048-full-access-permission-mode.md) | 完全访问权限模式 | 已接受 |
| [0049](0049-macos-ad-hoc-signing.md) | macOS 默认 ad-hoc 签名 | 已接受 |
| [0050](0050-provider-catalog-and-plugins.md) | 供应商目录与声明式供应商插件 | 已移除（2026-12-05：插件功能整体移除；内置模板目录保留） |
| [0051](0051-local-credential-persistence.md) | 本机持久化凭据：不再依赖系统密钥环 | 已接受 |
| [0052](0052-composer-attachments.md) | 输入框附件：粘贴截图与文件 | 已接受 |
| [0053](0053-scheduled-tasks.md) | 定时任务：应用内调度、自动发起无人值守会话 | 已接受（实施） |
| [0054](0054-linux-command-sandbox.md) | Linux 命令沙箱：Landlock + seccomp | 已接受（实施） |
| [0055](0055-macos-command-sandbox.md) | macOS 命令沙箱：Seatbelt | 已接受（实施） |
| [0056](0056-team-template-plugins.md) | 团队模板插件 | 已恢复为内置（2026-12-05：引用内置 Agent，不再依赖插件） |
| [0057](0057-agent-template-plugins.md) | Agent 模板插件 | 已移除（2026-12-05：插件功能整体移除；内置 Agent 替代） |
| [0058](0058-open-in-external-terminal.md) | 在外部终端中打开 | 已取代（→ 0063；实现已移除） |
| [0059](0059-session-artifacts.md) | 会话产物（Artifacts）目录与右侧「产物」面板 | 已接受（实施） |
| [0060](0060-git-commit-graph-panel.md) | 右侧工作台只读 Git 提交图面板 | 已接受（实施） |
| [0061](0061-team-agent-plugin-boundary.md) | 团队模板与 Agent 插件的职责边界 | 已废弃（2026-12-05：团队模板改为内置，插件移除） |
| [0062](0062-memory-retrieval-and-extraction.md) | 记忆检索、自动提取与生命周期 | 已接受（待实施） |
| [0063](0063-embedded-terminal.md) | 内嵌终端：右侧工作台的 PTY 终端 | 已接受（主进程实施；外部终端已移除；界面待做） |
| [0064](0064-session-view-snapshots.md) | 会话投影快照：打开长会话时从缓存继续归约 | 已接受（实施） |
| [0065](0065-crash-fallback-and-safe-mode.md) | 主进程崩溃兜底、渲染进程恢复与安全模式 | 已接受（实施完成） |
| [0066](0066-storage-integrity-and-recovery.md) | 存储完整性检查、损坏库隔离与备份恢复 | 已接受（实施完成） |
| [0067](0067-session-collaboration.md) | 跨会话通信与文件冲突反馈 | 已接受（实施完成） |
| [0068](0068-workspace-trust.md) | 项目信任模型（Workspace Trust） | 已接受（实施完成） |
| [0069](0069-user-lifecycle-hooks.md) | 用户生命周期 Hooks | 已接受（基础层实施中） |
| [0070](0070-smart-auto-classifier-approval.md) | AI 分类器驱动的智能守护审批模式（Smart Auto） | 已接受（实施） |
| [0071](0071-sandbox-network-domain-allowlist.md) | 沙箱网络域名白名单（Local Proxy Allowlist） | 已接受（实施） |
| [0072](0072-unified-plugin-bundles.md) | 统一声明式插件包体系（Plugin Bundle） | 已接受（实施） |
| [0073](0073-local-first-channels-and-remote-approval.md) | 本地优先消息通道与远程审批（Channels & Remote Approval） | 已接受（实施） |
