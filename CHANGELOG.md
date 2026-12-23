# Changelog

本文件记录 Cairn 的用户可见变化，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Changed

- 会话列表为需要人工操作的会话显示行尾标记：等待工具审批显示「待审批」，`ask_user` 询问卡片等待选择显示「待回答」，计划模式提出计划等待批准执行显示「待执行」；当前选中的会话不显示标记，切走后自动恢复。主进程在 `session.list` 返回轻量 `attention` 字段（来自审批 / 提问服务与轻量计划事件头），未打开的会话也能显示。
  The session list now shows a trailing marker for sessions that need your action: "Approval" for pending tool approvals, "Answer" for `ask_user` question cards, and "Run plan" for proposed plans awaiting approval. The active session hides the marker and restores it when you switch away. The main process adds a lightweight `attention` field to `session.list` (from the approval/question services and plan head events), so closed sessions show markers too.

- 重新设计活动页：按待审批 → 运行中 → 后台任务 → 最近完成排序，每段合并为一张发丝分隔的列表卡；后台任务默认只显示运行中与最近 24 小时内结束的最多 5 条（更早的折叠），命令行单行截断，输出按 ANSI 解析并在限高终端区内滚动；最近完成默认显示 5 条，其余折叠。
  Redesigned the Activity page: sections now follow Pending approvals → Running → Background tasks → Recently completed, each rendered as a single hairline-divided list card. Background tasks show running commands plus at most 5 finished within the last 24 hours (older ones fold away), commands truncate to one line, and output is ANSI-parsed inside a height-limited terminal panel. Recently completed turns show 5 by default with the rest folded.

- 定时任务错过的 Cron 触发现在会在重新打开应用后记录为「已跳过」，并提示用户可手动运行；仍不会在启动时自动补跑无人值守任务。
  Missed cron triggers are now recorded as skipped after reopening Cairn, with a prompt that users can run the task manually; unattended tasks are still never caught up automatically.

### Added

- 双向远程审批与 IM 通道（ADR-0073，M16-03）：新增 `remote-approval-broker.ts`（256-bit 单次消费短期 `actionToken`、显式 `allowedSenderIds` 白名单鉴权、硬性权限天花板仅允许 `approve_once` / `deny` / `pause_goal` / `abort_run` / `nudge` 绝不生成永久规则或绕过不可覆盖守卫、桌面端一键紧急暂停 `channels.setRemotePaused`）及 Telegram（长轮询 + Inline Keyboard）、Slack（Socket Mode + Block Kit）、飞书（长连接交互卡片）零公网端口双向通道适配器。
  Bidirectional remote approval and IM channels (ADR-0073, M16-03): added `remote-approval-broker.ts` (256-bit single-use TTL `actionToken`, explicit `allowedSenderIds` allowlist, hard permission ceiling limited to `approve_once` / `deny` / `pause_goal` / `abort_run` / `nudge` with zero persistent rules and non-overridable guard protection, plus emergency desktop pause via `channels.setRemotePaused`) alongside zero-open-port Telegram, Slack Socket Mode, and Feishu interactive card adapters.

- 本地优先消息通道核心与出站 Webhook（ADR-0073，M16-02）：新增 `packages/protocol/src/channels.ts`、迁移 `0051`（`notification_channels` 表，仅存 `secret_ref` 零明文密钥）、`webhook-channel.ts`（HMAC-SHA256 签名 `X-Cairn-Signature-256`、防重放时间戳、指数退避重试）与 `channel-service.ts`（严格 `redact` 脱敏摘要、安全模式暂停、投递日志），以及 `channels.*` IPC 与 `ChannelsSettings` 设置面板。
  Local-first notification channels and outbound Webhooks (ADR-0073, M16-02): added `packages/protocol/src/channels.ts`, migration `0051` (`notification_channels` storing only `secret_ref`, never plaintext secrets), `webhook-channel.ts` (HMAC-SHA256 `X-Cairn-Signature-256`, timestamp header, exponential backoff retries), `channel-service.ts` (strict `redact` payload sanitization, Safe Mode pause, delivery log), `channels.*` RPCs, and `ChannelsSettings` UI.

- 统一声明式插件包体系（Plugin Bundle，ADR-0072，M16-01）：新增 `cairn-plugin.json` 清单协议、迁移 `0050`（`plugin_bundles` / `project_plugin_overrides`）、只读原位挂载引擎 `plugin-bundle-service.ts`（拒绝符号链接逃逸、限制文件数/体积、按 `contentSha256` 门控可执行 Hooks/MCP 并在 1 字节改动后 fail-closed 暂停、安全模式全局暂停、卸载零残留），以及 `plugins.*` IPC 与 `PluginsSettings` 设置面板。
  Unified declarative Plugin Bundles (ADR-0072, M16-01): added `cairn-plugin.json` manifest schema, migration `0050` (`plugin_bundles` / `project_plugin_overrides`), read-only in-place mounting in `plugin-bundle-service.ts` (symlink/limit guards, `contentSha256` executable trust gating with fail-closed `hash_changed`, Safe Mode suspension, zero-residue uninstall), `plugins.*` RPCs, and `PluginsSettings` UI.

## [0.2.9] - 2026-12-23

### Added

- 沙箱网络域名白名单（ADR-0071，M15-07）：扩展 `SandboxNetwork` 支持 `allowlist`、新增 `SandboxExecution.networkEnforcement` 与 `sandbox.network.blocked` 审计事件；在 `@cairn/core` 提供精确域名与前缀通配匹配器（拒绝 `*`、IP 字面量与后缀欺骗）及 `npm` / `pypi` / `github` / `crates` / `golang` 预设组；在主进程实现按需 `127.0.0.1:0` 本地 HTTP/CONNECT 代理（随机认证令牌、仅放行 80/443 端口与 DNS 私网/元数据 SSRF 拦截），并在 macOS Seatbelt 联动回环端口强约束、在 Linux/Windows 上如实上报 `proxy-env-only`，设置页支持预设组与自定义域名配置。
  Sandbox network domain allowlist (ADR-0071, M15-07): extended `SandboxNetwork` with `allowlist`, added `SandboxExecution.networkEnforcement` and `sandbox.network.blocked`; added strict domain matcher and preset groups (`npm`, `pypi`, `github`, `crates`, `golang`) in `@cairn/core` rejecting `*`, IP literals, and suffix spoofing; built an on-demand `127.0.0.1:0` local HTTP/CONNECT proxy with random auth token, port 80/443 restriction, and DNS SSRF guard; enforced loopback-only proxy outbound in macOS Seatbelt while honestly reporting `proxy-env-only` on Linux/Windows; added preset toggles and custom domain configuration in Settings → Sandbox.

- 智能守护审批模式（Smart Auto，ADR-0070，M15-06）：新增 `PermissionMode = 'smart-auto'`、`safetyClassifierModel` 与 `smartAutoTimeoutMs` 设置、`approval.classified` 审计事件及主进程 `approval-classifier-service.ts`；在严格遵守不可覆盖守卫/安全模式/无人值守拦截、单会话 60 秒熔断、`<untrusted_tool_call>` 反提示注入边界与 100% fail-closed 回退的前提下，仅对低风险常规开发操作执行单次放行（绝不生成持久化规则），并将分类器风险理由展示在审批卡片顶部。
  Smart Auto classifier approval mode (ADR-0070, M15-06): added `PermissionMode = 'smart-auto'`, `safetyClassifierModel` and `smartAutoTimeoutMs` settings, `approval.classified` audit event, and main-process `approval-classifier-service.ts` with non-overridable guard/safe-mode/unattended hard blocks, 60s circuit breaker, `<untrusted_tool_call>` anti-injection framing, 100% fail-closed fallback, one-time-only low-risk approval (never creating persistent rules), and risk rationale display on approval cards.

- 会话分支（Session Fork，M15-05）：新增迁移 `0049`（`sessions.forked_from_session_id` 外键 `ON DELETE SET NULL`、`forked_from_seq`、`forked_from_turn_id`）、`session.fork` IPC 与原子分叉服务 `session-fork-service.ts`，支持按任意历史序号截取并净化事件前缀、复制该分叉点之前的 `scope: 'session'` 记忆快照、可选基于最近检查点提交派生独立 Worktree，写入 `session.forked` 审计事件，并在渲染层提供 `ForkSessionDialog` 与可跳转父会话的 `ForkLineageBadge` 血缘标识。
  Session Fork (M15-05): added migration `0049` (`sessions.forked_from_session_id` with `ON DELETE SET NULL`, `forked_from_seq`, `forked_from_turn_id`), `session.fork` IPC, and atomic `session-fork-service.ts` to slice and sanitize event prefixes, clone session-scoped memories up to the fork point, optionally check out an isolated Worktree from the nearest checkpoint commit, emit `session.forked`, and render `ForkSessionDialog` and `ForkLineageBadge` in the UI.

- Worktree 生命周期初始化与清理脚本（M15-04）：支持项目级 `<workspace>/.cairn/worktree.json` 配置 `copyFiles`、`setupCommand`、`teardownCommand` 与 `timeoutMs`，通过迁移 `0048` 实施逐文件 SHA-256 哈希信任、安全模式与未信任 fail-closed 拦截，严格校验相对路径/禁止符号链接逃逸与文件体积上限（20 文件 / 单文件 5 MB / 总计 20 MB），并在独立 Worktree 会话顶部展示实时进度、折叠日志与信任/重试操作条。
  Worktree lifecycle setup and teardown scripts (M15-04): added project `<workspace>/.cairn/worktree.json` support for `copyFiles`, `setupCommand`, `teardownCommand`, and `timeoutMs` with per-file SHA-256 hash trust (migration `0048`), safe-mode and fail-closed untrusted gating, strict path/symlink/size guards (20 files / 5 MB per file / 20 MB total), best-effort teardown before cleanup, and a live progress/review banner in Worktree sessions.

- 权限规则自检与试运行器（M15-03）：新增 `@cairn/core` 无副作用诊断引擎 `explainPermission` 与正反例断言校验 `validateRuleAssertions`（支持在 `PermissionRule.assertions` 中声明 `shouldMatch` / `shouldNotMatch` 防止 `git *` 等过宽通配符误放行）；新增 `permissions.test` 只读 IPC 并在「设置 → 权限与审批」内置「权限规则测试器」面板，实时展示最终判定、命中规则链（含被压制条目）、命令分段与强制安全守卫。
  Permission rule self-test and tester (M15-03): added side-effect-free `explainPermission` and `validateRuleAssertions` in `@cairn/core` (supporting optional `PermissionRule.assertions` `shouldMatch` / `shouldNotMatch` checks to catch overly broad wildcards like `git *`); added read-only `permissions.test` IPC and a Permission Rule Tester panel under Settings → Permissions displaying the final decision, full matched rule chain with suppressed entries, parsed command segments, and safety guards.

- MCP 工具按需发现与懒加载（M15-02）：当会话可用 MCP 工具数超过阈值（默认 15，可在「设置 → MCP 服务」切换自动 / 始终全量 / 始终按需及自定义阈值）时，自动改向模型暴露轻量只读元工具 `search_mcp_tools` 与系统提示词稳定层 Server 目录摘要；检索命中的工具经 `RunEngine.refreshTools` 在同一轮下一步即时激活并保留完整第三方权限审批与 Hooks 约束，同时在上下文圆环明细展示已激活工具数与估算节省 Token。
  On-demand MCP tool search and lazy loading (M15-02): when available MCP tools exceed the threshold (default 15, configurable under Settings → MCP Servers as auto / eager / lazy), Cairn exposes a lightweight read-only `search_mcp_tools` meta-tool and a cache-friendly server catalog summary instead of sending all third-party schemas upfront; matched tools activate immediately on the next step of the same turn via `RunEngine.refreshTools` while preserving `third-party` approvals and hooks, with active/total counts and estimated saved tokens shown in the context breakdown.

- 无污染旁路提问与思考强度快捷指令（M15-01）：新增 `/btw [问题]` 斜杠指令与 `SideQuestionPopover` 浮层，基于当前会话有界只读快照调用辅助模型执行单轮无工具问答，支持主会话运行中随时提问、取消与一键复制，不写入主对话事件日志也不占用主上下文窗口（仅计入 `auxiliary: true` 辅助用量）；同步新增 `/effort <low|medium|high>` 思考强度快捷指令别名。
  Ephemeral side questions and effort shortcut (M15-01): added `/btw [question]` and `SideQuestionPopover` above the composer to answer single-shot questions from a bounded read-only session snapshot via the auxiliary model—usable even while a turn is running, with cancel and copy support, zero main conversation event writes, and zero context-ring growth (counted only as `auxiliary: true` usage); also added `/effort <low|medium|high>` as a quick thinking-level command.

### Fixed

- 修复工作空间列表中置顶项目的图钉被悬停时出现的「新建会话」按钮遮挡的问题：存在「新建会话」按钮时按两个右侧操作按钮预留宽度。
  Fixed the pinned project pin badge in the workspace list being covered by the hover "new conversation" button: reserve room for both right-side action buttons when the new-conversation button is shown.

- 修复改动列表与改动集审阅里「新文件 / 已删除」标记与长文件名重叠的问题：路径与标记放入可裁剪的弹性分组，长文件名在标记前截断。
  Fixed the new-file/deleted badge overlapping long file names in the change list and change-set review: the path and badge now share a shrinkable, clipped flex group.

- 修复 `read_file` 在显式传入覆盖整个文件的 `offset`/`limit`、或分段读取覆盖整个文件时未被记为完整读取，导致随后的 `edit_file`/`write_file` 被误判为未读取而拒绝、会话改动记录和顶栏改动文件数不显示的问题。
  Fixed full-file reads via explicit `offset`/`limit` or segmented chunks not being recorded as a full read, which wrongly rejected later `edit_file`/`write_file` calls and left session change records and the header's changed-file count empty.

- 修复从消息里的文件行号链接打开文件时整页布局被向上滚动的问题：文件预览只滚动自身到目标行，不再触发 `scrollIntoView` 带动外层容器；右侧标签条也只横向滚动自身，会话内查找定位与产物面板「定位到消息」同样只滚动对话列。
  Opening a file at a line reference from a chat message no longer scrolls the whole layout upward: the file preview scrolls only its own container to the target line instead of calling `scrollIntoView`; the side-panel tab strip scrolls only itself horizontally, and in-chat find jumps plus artifact jump-to-message scroll only the chat column.

- 降低渲染进程内存占用（#606）：侧栏不再在空闲时预取所有会话的完整视图，改为悬停单个会话时预取；会话视图缓存改为 LRU，最多保留最近打开的 3 个会话，切换、取消选择或订阅结束后释放其余缓存视图。
  Reduced renderer memory usage (#606): the sidebar no longer prefetches full views of every session while idle and instead prefetches a single session on hover; the session view cache is now an LRU keeping up to 3 recently opened sessions, releasing other cached views on session switch, deselect, or when a watch subscription ends.

- 修复聊天消息中超长 URL 与无空格长字符串（百分号编码链接、路径、令牌）超出消息气泡或面板边界的问题（#610）：用户消息、助手 Markdown、思考正文、压缩摘要、工具错误、计划详情、PR 评论、记忆卡片与输入框高亮中的长字符串在容器内换行，链接保持可点击与原有样式。
  Fixed very long URLs and unbroken strings (percent-encoded links, paths, tokens) in chat messages overflowing message bubbles or panels (#610): long strings wrap inside their container in user messages, assistant Markdown, thinking body, compaction summaries, tool errors, plan details, PR comments, memory cards, and the composer highlight, while links stay clickable with their existing styling.

- M15 实测缺陷修复（#612）：MCP 懒加载的工具在同一轮的下一步即可被模型看到并调用；会话分支按轮次结束检查点解析分叉时的文件状态，并在助手轮次悬停操作栏新增「从此轮创建分支」；沙箱域名白名单本地代理接入命令执行与网络拦截审计事件；zh-CN 界面下智能守护审批分类器的风险理由按界面语言显示。
  M15 fixes from real-app testing (#612): lazily loaded MCP tools become visible and callable on the next step of the same turn; session forks resolve the file state at the fork point from turn-end checkpoints, and the assistant turn hover bar gains “Fork from this turn”; the sandbox domain allowlist local proxy is wired into command execution and blocked-network audit events; Smart Auto classifier risk reasons follow the UI language under zh-CN.

## [0.2.8] - 2026-12-21

### Added

- 确定性生命周期 Hooks 增强（M14 H-01～H-06）：新增 `stop`（轮次结束门禁，支持有限次续跑与硬上限 3 次熔断）与 `sessionStart`（首轮环境摘要注入，上限 4 KB）事件，兼容按事件分组配置与结构化 `matcher`；项目级 `.cairn/hooks.json` 升级为逐文件 SHA-256 哈希信任（迁移 `0047`），任意 1 字节改动即失效并在会话顶部弹出只读审查横幅；新增 `hook.started` / `hook.finished` 会话事件、工具时间线紧凑执行徽章与「设置 → 生命周期 Hooks」管理与试运行面板；写后 Hook 修改文件时同步刷新会话文件指纹。
  Deterministic lifecycle hooks enhancements (M14 H-01–H-06): added `stop` (pre-completion gate with bounded continuation and hard cap of 3) and `sessionStart` (first-turn summary injection capped at 4 KB) events, supporting versioned event-map configs and structured matchers; project `.cairn/hooks.json` now requires per-file SHA-256 hash trust (migration `0047`), invalidating on any single-byte edit with a read-only review banner in chat; added `hook.started` / `hook.finished` events, compact tool-timeline badges, a Settings → Lifecycle Hooks management & test-run panel, and `SessionFileState` fingerprint sync after post-tool edits.

- 生命周期 Hooks 设置页增强与 Agent Hooks 管理工具（#593）：「设置 → 生命周期 Hooks」支持逐条启用/停用、在资源管理器中打开配置文件，以及按指纹更新的 `list_hooks` / `create_hook` / `update_hook` / `delete_hook` Agent 管理工具（改动后热重载运行中的宿主）；项目 Hooks 的信任审查、撤销信任与单条试运行与上述列表控件统一在同一设置页展示。
  Lifecycle Hooks settings enhancements and agent hook administration (#593): Settings → Lifecycle Hooks adds per-entry enable/disable, reveal config file in the system file manager, and agent admin tools `list_hooks` / `create_hook` / `update_hook` / `delete_hook` with fingerprint updates (live reload on running hosts after edits); project hook trust review, revoke trust, and single-hook test runs share the same settings page as the list controls.

- 项目副工作目录（#583）：项目可挂载额外副工作目录（工作空间菜单「管理副目录」）；副目录内文件可读写并参与检查点，但不加载其中的 AGENTS.md、技能、Hooks 与项目 Agent。
  Secondary workspace folders (#583): projects can attach extra secondary workspace folders (workspace menu → Manage secondary folders); files in those folders are readable and writable and participate in checkpoints, but AGENTS.md, skills, hooks, and project agents inside them are not loaded.

- 内置技能重命名与 MCP 管理工具（#590）：内置技能规范为 `mcp-management`、`plan-interview`、`agent-management` 与 `skill-authoring`，移除 `add-mcp` / `grill-me` 等旧别名与斜杠兼容；交互 Agent 新增 5 个 MCP 管理工具（`list_mcp_servers` / `get_mcp_server` / `create_mcp_server` / `update_mcp_server` / `delete_mcp_server`），与「设置 → MCP」共用同一存储。
  Built-in skill rename and MCP admin tools (#590): built-in skills are standardized as `mcp-management`, `plan-interview`, `agent-management`, and `skill-authoring`, removing legacy aliases such as `add-mcp` / `grill-me` and slash compatibility; interactive agents gain five MCP admin tools (`list_mcp_servers` / `get_mcp_server` / `create_mcp_server` / `update_mcp_server` / `delete_mcp_server`) backed by the same storage as Settings → MCP.

- 输入框快捷键 `Cmd/Ctrl+Enter` 打断当前运行并立即发送（#581）：会话运行中 `Enter` 仍为引导注入当前轮，`Esc` 仍只停止不发送；`Cmd/Ctrl+Enter` 中止当前轮并以输入内容开启新一轮（计划模式同样先中止再开只读计划轮），空输入框占位符与 `/help` 按平台显示对应快捷键。
  Composer shortcut Cmd/Ctrl+Enter to interrupt and send (#581): while a session runs, Enter still steers into the current turn and Esc still stops without sending; Cmd/Ctrl+Enter aborts the current turn and starts a new one with the typed input (plan mode still interrupts first, then starts a read-only plan turn), with platform-aware placeholder and /help entries.

### Changed

- 模型选择器始终完整保留供应商分组并优化视觉层级（#592）：搜索过滤时仍展示完整供应商分组（最近使用仅为子集时不再隐藏其余模型）；当全部已启用模型均已出现在「最近使用」中时自动隐藏该分组；加强最近行与分组行的选中态、图标与无障碍标识。
  Model picker keeps complete provider groups with clearer hierarchy (#592): filtered lists still show full provider groups (recents no longer hide the rest when they are only a subset); the Recent section hides automatically when every enabled model is already listed there; stronger selected-state, icon, and accessibility styling for recent vs grouped rows.

### Fixed

- 聊天回复中的 Markdown 本地文件/图片链接点击后直接在右侧文件预览打开，失效链接不再显示为死链（#596）：识别相对路径、`file://`、绝对路径与百分号编码的本地链接（含查询、片段与行锚点），经路径解析缓存渲染为可点文件引用；无法解析的本地链接退回纯文本。
  Markdown local file/image links in chat replies open in the right-hand file preview, and broken local links no longer look clickable (#596): recognizes relative paths, `file://`, absolute paths, and percent-encoded local URLs (including query, fragment, and line anchors), resolves them through the path cache as file-reference links; unresolved local links render as plain text.

- 改动列表打开的文件在切分支后仍保留已记录的 diff（#591）：从会话改动列表或轮次改动打开文件时始终显示会话中记录的 diff（当前分支已无该文件或 worktree 主目录缺失时亦然）；自文件树等其他入口打开的 #502 干净提交校验不变；预览缺失文件时说明分支不含该文件并可回到改动视图。
  Files opened from the changes list keep their recorded diff after switching branches (#591): opening from the session changes list or turn changes always shows the diff recorded in the session, even when the current branch no longer has the file or a worktree session lacks it on main; the #502 clean-commit check still applies only to other entry points such as the file tree; missing-file preview explains that the branch does not contain the file and offers a return to the changes view.

- M13 项目级 Agent、信任横幅与 LSP 启动修复（#580）：受信任项目的 `.cairn/agents` 合并进宿主 Agent 列表并在每次委派前刷新策略；信任横幅按钮对比度与 `projects.changed` 广播修复信任 UI 陈旧状态；`node_modules/.bin` 语言服务器在需要时经 Node / `ELECTRON_RUN_AS_NODE` 正确启动。
  M13 project-agent, trust-banner, and LSP spawn fixes (#580): trusted project `.cairn/agents` merge into host agent definitions with delegation policy refreshed before each delegate call; trust banner button contrast and `projects.changed` broadcasts fix stale trust UI; `node_modules/.bin` language servers launch via Node / `ELECTRON_RUN_AS_NODE` when required.

## [0.2.7] - 2026-12-20

### Added

- 网页抓取与搜索工具（M13-01）：新增 `web_fetch` 与 `web_search` 工具（`network` 类别，默认需审批，审批摘要显示 URL / 查询词）。主进程使用 Electron `net.fetch` 抓取，逐跳校验 SSRF / 私网地址 / DNS，限制 2MB 与 15 秒，将 HTML 转为 Markdown 并以不可信数据边界注入、脱敏与截断；搜索支持 Brave 与 Tavily，API Key 存入本地密钥库并在「设置 → 通用」配置，未配置时给出明确提示。
  Web fetch and search tools (M13-01): new `web_fetch` and `web_search` tools (category `network`, ask by default, with the URL / query shown in the approval summary). The main process fetches with Electron `net.fetch`, validating SSRF / private addresses / DNS on every redirect hop, capping at 2 MB and 15 seconds, converting HTML to Markdown inside an untrusted-data boundary, redacting and truncating; search supports Brave and Tavily, with API keys stored in the local key store and configured under Settings → General, plus a clear hint when no key is configured.

- 自定义斜杠命令（M13-02）：支持项目 `.cairn/commands/*.md` 与全局 `~/.cairn/commands/*.md` 提示词模板，frontmatter 支持 `description`、`argumentHint` 与 `mode`，展开 `$ARGUMENTS` 与 `$1..$9`（支持引号参数，无占位符时追加参数）；优先级为内置 > 项目 > 全局 > 技能并标记被覆盖的命令。输入框与新对话页按来源展示并补全，消息中保留原始 `/cmd args`，模板展开到上下文；`mode` 仅在空闲或新对话生效，运行中忽略并提示。
  Custom slash commands (M13-02): prompt templates in project `.cairn/commands/*.md` and global `~/.cairn/commands/*.md`, with frontmatter for `description`, `argumentHint`, and `mode`, expanding `$ARGUMENTS` and `$1..$9` (quoted arguments supported, arguments appended when no placeholder exists); precedence is built-in > project > global > skills with shadowed commands marked. The composer and new-session page list and complete commands by source, keep the original `/cmd args` in the message, and expand the template into context; `mode` only applies when idle or in a new conversation, with a notice when ignored during a run.

- 项目信任模型（M13-03）：项目默认未信任（历史项目升级后同样为未信任），会话顶部显示信任提示与确认按钮，工作空间菜单可授予或撤销信任；未信任项目或安全模式下不加载 `.cairn/hooks.json` 与 `.cairn/agents/*.md`，Worktree 会话继承主项目信任但扫描当前工作区。
  Workspace trust (M13-03): projects are untrusted by default (including after upgrade), with a trust banner and confirm button at the top of the session and grant/revoke actions in the workspace menu; untrusted projects and safe mode do not load `.cairn/hooks.json` or `.cairn/agents/*.md`, and worktree sessions inherit the main project's trust while scanning their own workspace.

- 用户生命周期 Hooks（M13-04）：全局与受信任项目的 `hooks.json` 可通过 `beforeToolCall` 拒绝 / 放行工具，通过 `afterToolCall` 与轮次事件附加提示；Hook 经沙箱执行，支持超时、取消、同文件串行、无人值守与嵌套深度守卫，并对输出脱敏；`afterToolCall` 修改的文件会生成独立 `file_changes` 并通知 LSP，委派子运行同样接入。
  User lifecycle hooks (M13-04): global and trusted-project `hooks.json` can deny / allow tool calls via `beforeToolCall` and attach notes on `afterToolCall` and turn events; hooks run in the sandbox with timeouts, cancellation, per-file serialization, unattended and nesting-depth guards, and redacted output; files changed by `afterToolCall` produce their own `file_changes` and notify LSP, and delegated sub-runs are covered too.

- 项目级 Agent（M13-05）：受信任项目的 `.cairn/agents/*.md` 作为只读项目 Agent 出现在设置页与选择器（`project:<projectId>:<slug>`），内容哈希变化时保存不可变版本快照，权限预设只收紧；支持打开源文件与复制为用户 Agent，并接入委派白名单与 `@Agent`。
  Project-level agents (M13-05): `.cairn/agents/*.md` in trusted projects appear as read-only project agents in Settings and the picker (`project:<projectId>:<slug>`), with immutable version snapshots when content hashes change and permissions only narrowed; they can open their source file or be copied to a user agent, and join the delegation allowlist and `@Agent` mentions.

- LSP 写后增量诊断（M13-06）：`edit_file` / `write_file` 后区分本次新引入、已消除与既有错误（忽略行号偏移），可附带跨文件新增错误（上限 5 条）与等待中状态；新增默认关闭的「编辑时自动启用语言服务端」设置，开启后在并发上限内按需冷启动。
  Incremental post-edit LSP diagnostics (M13-06): after `edit_file` / `write_file`, diagnostics distinguish newly introduced, resolved, and pre-existing errors (ignoring line shifts) and can include new errors in other files (up to 5) plus a pending state; a new "auto-start language servers on edit" setting (off by default) cold-starts servers on demand within a concurrency cap.

- 浏览器预览与截图传图（M13-07）：新增只读 `browser_preview` 工具，用离屏隐藏窗口打开严格限定的本机回环地址，采集控制台错误、加载失败、崩溃与页面异常、DOM 文本与缩放截图（存入 blob，支持 JPEG 回退与文本降级），安全模式禁用、无人值守默认禁用、非视觉模型自动降级；工具结果截断时保留图片片段（最多 4 张），模型资料新增 `supportsVision` 可在模型编辑弹窗配置，持久化事件剥离图片 base64 仅保留 blob 引用。
  Browser preview and screenshot input (M13-07): a new read-only `browser_preview` tool opens strictly loopback-only URLs in a hidden offscreen window and collects console errors, load failures, crashes, page exceptions, DOM text, and scaled screenshots (stored as blobs with JPEG fallback and text degradation), disabled in safe mode and unattended runs by default and degrading for non-vision models; tool-result truncation keeps image parts (up to 4), model profiles gain `supportsVision` configurable in the model edit dialog, and persisted events strip image base64 while keeping blob references.

- 下一句提示建议（#561、#577）：一轮结束后输入框内显示下一条提示建议，Tab 或右方向键填入但不发送；建议由辅助模型按当前会话预测，只计入辅助用量、不写入对话也不改变上下文；按会话与轮次缓存并在输入、发送、停止、计划模式或关闭设置时取消丢弃；末尾以更淡的 Tab 提示叠层显示，并附读屏说明；「设置 → 通用 → 提示建议」可关闭（默认开启）。
  Next-prompt suggestions (#561, #577): after a turn finishes the composer shows a suggested next prompt; Tab or Right Arrow fills it without sending. Suggestions are predicted by the auxiliary model for the current session, count only toward auxiliary usage, never enter the conversation or context, are cached per session and turn, and are cancelled and discarded on input, send, stop, plan mode, or when the setting is off; a lighter Tab hint is drawn in an overlay with a screen-reader description; Settings → General → Prompt suggestions turns it off (on by default).

- 独立工作区自动回收与更高上限（#578）：会话独立工作区默认并发上限从 8 提升到 15；达到上限或磁盘配额时，按已归档优先、会话更新时间从旧到新回收空闲且未置顶、未锁定、未运行的 worktree，回收前在项目影子仓库保存快照，再次打开会话、继续会话、启动终端或恢复检查点时按原路径恢复；无可回收工作区时返回明确的 `workspace.limit` / `workspace.disk_quota` 错误，彻底删除会话时清理快照引用。
  Automatic worktree reclamation and a higher limit (#578): the default concurrent isolated-worktree limit rises from 8 to 15; when the limit or disk quota is reached, idle worktrees that are not pinned, locked, or running are reclaimed (archived first, then oldest session update time), saving a snapshot in the project's shadow repository first and restoring it at the original path when the session is reopened or continued, or a terminal or checkpoint is resumed; when nothing can be reclaimed a clear `workspace.limit` / `workspace.disk_quota` error is returned, and permanently deleting a session cleans up its snapshot references.

### Changed

- 移除右侧工作台「会话消息」面板、首页入口、标签栏未读角标及面板内的收件箱 / 写消息 / 回复 / 标为已读操作；跨会话信箱、`@会话`、`send_message` / `read_message` 与未读消息自动注入保留。「空闲时自动处理收到的请求」改在左侧会话操作菜单开关（默认关闭）；改动集审查的冲突文件上补充说明：已通知本会话助手读取最新内容并在其工作区重新编辑，改好后由用户在这里继续合并，现有冲突操作与后台冲突报告投递不变。
  Removed the right-workbench Session messages panel, its home entry, tab unread badge, and the in-panel inbox / compose / reply / mark-read actions; the cross-session inbox, `@session` mentions, `send_message` / `read_message`, and automatic unread injection remain. “Handle incoming requests automatically when idle” now lives in the left session actions menu (off by default), and conflicted files in change-set review explain that this session's assistant was notified to read the latest content and re-edit in its workspace before the user continues the merge here; existing conflict actions and background conflict-report delivery are unchanged.

- 内部铺垫：新增按路径按需规则的核心解析（frontmatter、Glob 匹配与预算拼装）及系统提示词易变层 `scopedRules` 槽位，以及 Diff 行内批注数据模型与结构化 Prompt 格式化；尚未接入界面与运行时。
  Internal groundwork: added the core parser for path-scoped rules (frontmatter, Glob matching, and budgeted assembly) plus a volatile-layer `scopedRules` slot in the system prompt, and the diff inline-comment data model with structured prompt formatting; not yet wired into the UI or runtime.

### Fixed

- 跨会话文件冲突修复（#555）：改动集合并支持按文件做三方自动合并（主目录未改直接写入、改动不重叠自动合并、重叠保持冲突并报告、两边内容相同视为成功、二进制 / 过大文件不自动合并、合并前仍建检查点）；冲突后可在原改动集上「继续合并已解决版本」（`read_main_file` 记录会话看到的主目录指纹，写入前确认主目录未再变化且工作区确已重新编辑，否则拒绝并重新报冲突），不再提供或接受 `take-child`；普通会话的 `write_file` / `edit_file` 写入前按会话记录的内容 SHA-256 指纹校验（局部读取、输出截断与单行截断不算完整读取，检查与写入位于同一文件短锁内，完全访问模式同样生效），拒绝基于旧内容覆盖其他会话的改动。
  Cross-session file-conflict fixes (#555): change-set merges now perform a file-level three-way merge (write the session version when main is unchanged, auto-merge non-overlapping edits, keep overlapping edits as conflicts with an inbox report, treat identical contents as success, never auto-merge binary/oversized files, and still create a checkpoint before writing); after a conflict the original change set offers "continue merge with resolved version" (using the main-workspace fingerprint recorded by `read_main_file`, writing only when main has not changed again and the session workspace was actually re-edited, otherwise refusing and sending a fresh conflict report), and `take-child` is no longer offered or accepted; ordinary-session `write_file`/`edit_file` verify a per-session content SHA-256 fingerprint before writing (partial reads, output truncation, and line truncation do not count as a full read; the check and write share a short per-file lock; full-access mode is covered too), refusing overwrites based on stale content.

- 修复会话列表状态与重新规划表单残留（#557）：会话活动变化时通过 `activity.changed` 合并刷新会话列表并保留已订阅会话的本地状态，忽略过期的后台响应；重新规划草稿按计划与会话隔离，新计划直接显示审批条，不再残留上一份计划的反馈。
  Fixed stale session-list status and replanning form state (#557): session list refreshes coalesce on `activity.changed` while preserving local status for subscribed sessions and ignoring stale background responses; replanning drafts are scoped per plan and session so a new plan shows its approval bar without leftover feedback from the previous plan.

- 修复语言服务器进程关闭管道后异步写入 stdin 触发未处理 EPIPE 的问题，避免测试与主进程出现未捕获异常。
  Fixed unhandled EPIPE errors when asynchronously writing to a language server's stdin after the process closes its pipe, preventing uncaught exceptions in tests and the main process.

## [0.2.6] - 2026-12-19

### Added

- 跨会话消息支持在主输入框用 `@` 选择同项目目标会话：写下提示词（可同时 `@` 文件或拖入图片、附件）后，当前会话的 Agent 会结合上下文自动写成完整交接消息，并通过 `send_message` 发给目标会话；无需口头叮嘱格式，也保留直接对 Agent 说“通知会话 X”的自然语言方式。
  Cross-session messaging now supports selecting a same-project target session with `@` in the main composer: after writing a prompt (optionally with `@` file mentions, images, or attachments), the current session's agent composes a complete handoff from the available context and sends it via `send_message`; there is no need to dictate the handoff format, and direct natural-language requests to notify another session still work.

- 跨会话消息（M13）：同项目会话可在右侧工作台「消息」面板或由 Agent 通过 `send_message` 工具异步互发消息（消息落库、未读/已读状态与事件推送）；Agent 在下一轮系统提示中看到未读消息（有界注入），也可开启会话级「空闲时自动处理收到的请求」开关，在收到请求且会话空闲时自动发起一轮无人值守运行（默认关闭）；收件箱面板提供未读角标、回复与发送表单。
  Cross-session messaging (M13): sessions in the same project can exchange asynchronous messages from the Messages panel in the workbench or via the agent's `send_message` tool, with persistent storage, unread/read state, and events; the agent sees unread messages in its next turn's system prompt (bounded injection) and can enable a per-session "handle incoming requests automatically when idle" toggle to start an unattended turn on incoming requests (off by default); the inbox panel offers unread badges, replies, and a send form.

- 改动集合并冲突反馈（M13）：合并产生冲突时，除 `changeset.conflict` 事件外，还会把结构化冲突报告（冲突路径与重做步骤）写入拥有该改动集的会话收件箱；Agent 可用新增只读工具 `read_main_file` 查看主工作区文件的最新内容，再重新编辑 worktree 并重新生成改动集；现有 keep-main / take-child / manual 冲突处理保持不变。
  Change-set merge conflict feedback (M13): when applying a change set hits conflicts, a structured conflict report (conflicted paths and redo steps) is written to the inbox of the session that owns the change set in addition to the `changeset.conflict` event; agents can inspect the current main-workspace version with the new read-only `read_main_file` tool before re-editing their worktree and generating a new change set; existing keep-main / take-child / manual resolutions are unchanged.

### Changed

- 移除输入框工具栏里的 `#GitHub` 按钮与弹层；粘贴 GitHub Issue/PR 链接自动拉取上下文的芯片能力保留。
  Removed the `#GitHub` button and popover from the composer toolbar; pasting GitHub Issue/PR URLs still attaches context chips.

- 工作空间列表改用系统配色的文件夹图标（macOS 蓝 / Windows 黄），行高与图标略微放大，并移除工作空间选中背景以免与会话选中态混淆；会话缩进同步调整。
  The workspace list now uses system-colored folder icons (blue on macOS, yellow on Windows) with slightly larger rows and icons, and no redundant selected background competing with the selected session; session indentation is adjusted to match.

### Fixed

- 修复窄窗口下右侧工作台以浮层打开时，切换会话后旧浮层仍保持打开并让主聊天区处于 inert 状态、无法发送消息的问题；切换会话时浮层自动收起（宽屏常驻工作台保持打开）。
  Fixed an issue on narrow windows where an open workbench overlay stayed open after switching sessions and left the main chat inert, blocking message sending; switching sessions now closes the overlay while keeping the docked workbench open on wide windows.

- 跨会话消息入口改到右侧工作台首页的「会话消息」卡片，并改掉容易误解的「收件箱」文案：空状态说明这是同项目会话之间互发消息的地方，有未读时直接显示条数；不再出现在「+」面板菜单里。
  The cross-session message entry now lives on the workbench home card named “Session messages” instead of the “+” panel menu, and the misleading “Inbox” label is gone: the empty state explains that these are messages between sessions in the same project, with an unread count shown inline.

- 修复界面体验问题：审批卡 / 提问卡上的 Enter 不再劫持已聚焦按钮（避免误批准或误提交）；窄屏侧栏抽屉改为模态对话框，Esc / 遮罩关闭或收起侧栏后焦点回到「展开侧栏」；浅色与 Prism 主题的弱文字、代码注释和行号达到 WCAG AA 4.5:1；跨会话消息面板的下拉箭头统一、英文长文案可换行；Windows / Linux 自绘窗口按钮不再盖住模态对话框。
  Fixed UI issues: Enter no longer hijacks focused buttons on approval and question cards (no accidental approval or submit); the narrow sidebar is now a modal dialog that returns focus to the expand button on Escape, scrim click, or collapse; weak text, code comments, and line numbers in light and Prism themes meet WCAG AA 4.5:1; the cross-session Messages panel uses the shared select chevron and wraps long English labels; custom Windows/Linux window controls no longer sit above modal dialogs.

- 收敛前端渲染开销：流式 token 更新不再击穿已完成消息组的 memo，diff 卡片不再随拖动逐像素重渲染，终端、文件树与 Git 提交图减少无谓重渲染和挂载开销。
  Reduced frontend rendering work: streaming token updates no longer invalidate completed message groups, diff cards no longer re-render for every pixel of a sidebar drag, and the terminal, file tree, and Git commit graph avoid unnecessary re-renders and mounting cost.

- 跨会话协作跟进：长消息预览被截断时 Agent 可用 `read_message` 读取全文，`send_message` 目标列表每轮刷新；自动处理改为发起成功后标记已读并框定不可信消息，失败不再丢消息；冲突报告先给可执行步骤并按合并目标指向 `read_main_file` 或 `read_file`，`read_main_file` 仅能读取本会话冲突路径；收到跨会话消息时发送不含正文的系统通知。
  Cross-session collaboration follow-up: agents can read full truncated messages with `read_message` and `send_message` targets refresh each turn; auto-handling marks a message read only after the unattended turn starts and frames it as untrusted so failures no longer lose messages; conflict reports put executable steps first and point to `read_main_file` or `read_file` based on the merge target, `read_main_file` is limited to the session's conflicted paths, and incoming messages show a system notification without message content.

- 修复隔离 worktree（游离 HEAD）会话点击 Git → PR 时因 `gh pr view` 无法识别分支而弹出未知错误的问题：现在会明确提示该会话没有可关联分支，并为 `github.*` 错误补上可读文案与主进程错误原因。
  Fixed an unknown-error banner when opening Git → PR from an isolated worktree (detached HEAD) session, where `gh pr view` could not resolve a branch; the panel now explains that the session has no branch, and `github.*` errors show readable localized messages with the underlying reason.

- 「回到底部」按钮仅在距底部超过阈值（240px 与可视高度一半取较小值）时显示，避免轻触上滑就弹出按钮遮挡消息。
  The "scroll to bottom" button now appears only when you are beyond a distance threshold from the bottom (the smaller of 240px and half the visible height), so a slight scroll no longer pops a button that covers messages.

## [0.2.5] - 2026-12-18

### Added

- 记忆语义检索（Embedding）：新增 `memoryEmbeddingModel` 设置，支持 OpenAI-compatible `/embeddings` 与 Gemini `:embedContent`；写入、更新与确认记忆时异步建立向量索引，空闲巩固自动补齐缺失向量，记忆召回改为关键词与语义的混合检索；「设置 → 记忆 → 提取与策略」可选择供应商与模型、测试连通性并查看索引进度。
  Added semantic memory retrieval (embeddings): a new `memoryEmbeddingModel` setting supports OpenAI-compatible `/embeddings` and Gemini `:embedContent`, vectors are indexed asynchronously on memory writes, updates and approvals with missing ones backfilled during idle consolidation, and recall now runs hybrid keyword + semantic search; Settings → Memory lets you pick a provider and model, test connectivity and check indexing progress.

- 新增只读 `lsp` 工具与通用 LSP 客户端：主进程按工作区懒启动并复用语言服务器（TypeScript/JavaScript、Python、Go、Rust、C/C++），提供 definition、references、hover 与文档/工作区符号查询，支持按符号名查找、跟踪 import/re-export 跳到真实实现并附带源码片段；`edit_file` / `write_file` 写入后若已有活跃服务器会同步变更并可返回新增诊断；未安装对应服务器时平滑退回 `search` / `read_file`。
  Added a read-only `lsp` tool and generic LSP client: language servers (TypeScript/JavaScript, Python, Go, Rust, C/C++) are launched lazily per workspace and reused in the main process, covering definition, references, hover, and document/workspace symbol queries, symbol-name lookup, and import/re-export following to real implementations with source snippets; `edit_file` / `write_file` sync changes to an already-active server and can return new diagnostics; when no server is installed, agents fall back to `search` / `read_file`.

- GitHub 工作流集成：新增 `Git → PR` 面板查看当前分支 PR 的 CI 检查与评论、一键「带入对话处理」，并由 AI 生成 PR 标题与描述草稿（推送与创建 PR 仍需显式确认）；输入框 `#GitHub` 选择器与粘贴的 Issue/PR URL 可直接引用上下文（以不可信上下文边界注入）。复用本地 `gh` 登录态、不保存凭据，非 GitHub 仓库会隐藏相关入口。
  Added GitHub workflow integration: a new Git → PR panel shows the current branch's PR with CI checks and comments, a one-click "bring into chat" action, and AI-generated PR title/description drafts (pushing and creating the PR still need explicit confirmation); the composer's `#GitHub` picker and pasted Issue/PR URLs attach context behind untrusted-context boundaries. It reuses the local `gh` login without storing credentials and hides GitHub-only entry points for non-GitHub repositories.

- 新增内置专家团模板与六位只读领域专家（安全、性能、可访问性、兼容性、架构、测试策略）：提供通用「专家团」以及「发布前体检专家团」「重构评审专家团」「界面体验专家团」四个模板。主控按问题在同一轮并行召集专家，核对关键结论后输出共识、分歧与未覆盖风险，再自行修改代码；专家不进入内置 Agent 列表与会话选择器，也不在普通会话中默认可委派。
  Added built-in expert panel templates and six read-only domain experts (security, performance, accessibility, compatibility, architecture, test strategy): a general "Expert panel" plus "Pre-release checkup", "Refactor review", and "UI experience" panels. The coordinator convenes relevant experts in parallel, verifies key claims, and reports consensus, disagreements, and uncovered risks before making any edits. Experts stay hidden from the built-in agent list and picker and are not delegate targets in ordinary sessions.

### Changed

- 右侧工作台「计划」与「目标」面板合并为统一的「进度」面板，按 目标 → 计划 → 独立任务列表 分块展示，并自动去重已被当前计划吸收的任务列表；目标条、计划卡与任务进度均跳转到该面板，同时兼容旧的 `plan` / `goal` 标识。
  The right-side workbench Plan and Goal tabs are merged into a single Progress panel laid out as Goal → Plan → standalone task lists, automatically deduplicating task lists absorbed by the active plan; the goal bar, plan cards and task progress all open this panel, with backward compatibility for legacy `plan` / `goal` ids.

- 重构 Agent / 团队选择器为二级列表：主列表只保留智能体、计划、目标与「更多 Agent」「团队模板」入口；自定义 Agent 收进「更多 Agent」，全部团队模板收进「团队模板」二级列表并分为「常用模板」与「专家团」，专家团直接显示成员领域。搜索绕过层级直接命中，支持返回按钮与 `←` 返回，当前选中项在入口行显示「当前：…」；`AgentTeamSummary` 新增 `members` 供选择器分组与领域展示。
  Redesigned the agent and team picker as a two-level list: the main list keeps only Agent, Plan, Goal, a "More agents" entry when custom agents exist, and a single "Team templates" entry; custom agents move into the secondary agent list, and all team templates move into a secondary list split into "Templates" and "Expert panels" with expert domains shown inline. Search bypasses the hierarchy, Back/ArrowLeft returns, and the active custom agent or team is marked "Current: …" on its entry; `AgentTeamSummary` now carries `members` for grouping and domain labels.

### Fixed

- `remember` / `forget` 记忆提议同样静默：所有待审批记忆统一进入记忆面板，不再在对话区弹窗。
  `remember` / `forget` memory proposals are now silent as well: all pending memories queue in the memory panel instead of popping up over the conversation.

- 修复 worktree 会话中 Git「改动」面板与文件 Diff 仍读取项目主目录，导致点击改动文件看不到实际差异的问题；现在按会话工作区读取提交图、未提交状态与文件差异。
  Fixed the Git changes panel and file diff in worktree sessions reading the project root instead of the session workspace, so clicking a changed file no longer shows an empty diff; commit graph, working status, and file diff now use the session workspace.
- 修复点击对话导航条跳转轮次时整页一起上移的问题：轮次定位现在只滚动对话列自身，不再用 `scrollIntoView` 连带滚动外层容器。
  Fixed the whole page scrolling upward when clicking a turn on the conversation rail: turn navigation now scrolls only the chat column instead of using `scrollIntoView` and dragging outer scroll containers along.
- 修复切换会话后聊天列总是回到顶部的问题：每个会话离开时的滚动位置会记住，切回时恢复原位置；新会话仍默认贴底。
  Fixed the chat column resetting to the top after switching sessions: each session now remembers its scroll position and restores it when you switch back, while new sessions still start pinned to the bottom.

## [0.2.4] - 2026-12-16

### Added

- 目标模式判定新增结构化 `submit_goal_verdict` Tool Call 输出与分级容错纠错重试，并在连续空转时触发门控；判定失败时面板提示可在「通用设置 → 目标判定模型」中单独指定模型。
  Goal-mode evaluation now uses structured `submit_goal_verdict` tool calls with tiered error-correction retries and idle gating, and shows a hint in the Goal panel when evaluation fails suggesting a dedicated model in General Settings → Goal evaluation model.

### Changed

- 记忆自动提取改为后台静默执行：project 级别新增记忆直接生效，global 与更正记忆静默进入记忆面板待审批（不再在输入框上方弹窗），并收紧范围与节流冷却；侧栏记忆面板与设置页精简为扁平发丝线列表与行内编辑/删除确认。
  Automatic memory extraction now runs silently in the background: new project-level memories take effect immediately while global and correction memories quietly queue for approval in the memory panel (without popping up above the composer), with tighter scope and cooldown throttling; the sidebar Memory panel and settings page are streamlined into a flat hairline list with inline edit/delete confirmation.

- 优化内置系统提示词、委派与后台辅助提示词：按稳定到易变重排主系统提示词以提升缓存命中率，委派透传 `outputSchema` 约束，并结构化压缩摘要与记忆更正引导。
  Refined built-in system, delegation, and background helper prompts: reordered the main system prompt from stable to volatile for better cache hit rates, forwarded `outputSchema` constraints in delegations, and structured compaction summaries and memory-correction guidance.

- 聊天消息流的轮内块间距统一为 14px、轮间保持 28px，并补上消息尾部的块间距；同屏层次更紧凑、分组更清晰。行内代码与用户消息反引号的底色按视觉规范统一。
  Chat message spacing now uses 14px between blocks and 28px between turns, including the stream tail, so turns read as compact, well-separated groups. Inline-code backgrounds in assistant prose and user messages follow the visual spec consistently.

- 内部精简：计划 / 审查 / 流水线卡片、分隔行、折叠体、链接样式与列表键盘滚动逻辑各自收敛到单一定义，减少重复实现；删除了 0 引用的圆角令牌。
  Internal cleanup: plan / review / pipeline cards, divider rows, collapsible bodies, link styles and list keyboard scrolling now each have a single definition instead of duplicated copies; an unused radius token was removed.

### Fixed

- 消除空输入框误出滚动条的问题，并修复长对话点击「回到底部」中途失效的回归。
  Fixed an unexpected scrollbar appearing on an empty composer input and fixed "scroll to bottom" stopping midway in long conversations.

- 修复右侧工作台对话框打开时 ⌘F 被吞掉的问题：Esc 与查找 / 工作台快捷键现在使用同一套浮层守卫。
  Fixed ⌘F being swallowed while a side-panel dialog was open: Escape and the find / workbench shortcuts now share one overlay guard.

- 长会话里点击轮次导航现在统一走消息流的定位句柄，能对尚未渲染的轮次正确跳转。
  Clicking a turn in the long-session rail now always uses the message stream's scroll handle, so turns that are not yet rendered can be reached correctly.

## [0.2.3] - 2026-12-16

### Added

- 定时任务新增「在独立 Worktree 中运行」开关：开启后每次触发自动在隔离的 Git worktree 中创建会话并执行，避免与主工作区改动冲突。
  Scheduled tasks now support a "Run in isolated worktree" toggle: when enabled, each trigger creates and runs its session in an isolated git worktree so background runs do not conflict with the main workspace.

- `read_file` 工具新增大文件结构概览（M12-07）：未指定 `offset`/`limit` 且文件超过 2000 行或 200 KB 时，自动返回顶层声明、导出与类/函数行号概览及分段读取提示，无结构文本保持原分段读取。
  `read_file` now returns a structural outline (top-level declarations, exports, classes, and functions with line numbers) for large files (> 2000 lines or > 200 KB) when `offset`/`limit` are omitted, falling back to normal chunked reading for unstructured files.

- 新增安全模式与崩溃循环保护（M12-02）：`<userData>/crash-state.json` 原子记录启动与致命异常状态，10 分钟内连续 3 次异常启动自动进入安全模式，也支持 `--safe-mode` 或 `CAIRN_SAFE_MODE=1` 手动进入；安全模式下禁用 GPU 加速、MCP 自动连接、自动更新检查、记忆维护/提取与定时任务，顶部横幅提供诊断导出与退出重启入口。
  Added safe mode and crash-loop protection (M12-02): `<userData>/crash-state.json` atomically tracks launches and fatal exits, automatically entering safe mode after 3 abnormal launches within 10 minutes (or manually via `--safe-mode` / `CAIRN_SAFE_MODE=1`). Safe mode disables GPU acceleration, MCP auto-connect, auto-update checks, memory maintenance/extraction, and scheduled tasks, with a top banner to export diagnostics or exit and restart.

### Fixed

- 修复长对话回到底部后立即发送新消息时短暂出现「回到底部」按钮的问题：把发送后的滚动同样视为布局调整，内容变高期间保持贴底。
  Fixed the "scroll to bottom" button briefly appearing after jumping to the bottom of a long conversation and immediately sending a new message; post-send scrolling is now treated as a layout adjustment so the view stays pinned while content grows.
- 端到端测试的对话请求筛选会忽略没有 `messages` 的模型探测请求，避免 Windows 上偶发 `Cannot read properties of undefined` 失败。
  E2E chat-request filtering now ignores model-discovery requests without `messages`, avoiding intermittent `Cannot read properties of undefined` failures on Windows.
- 聊天消息流分组与思考折叠：助手正文（包括轮次中途的说明）始终显示在折叠之外，活动组只收连续的思考与工具调用，追加消息不会再把已显示的正文收进折叠；流式正文不再提前折进思考区，思考与活动组一律默认折叠、运行中不再自动展开后又收起。
  Chat stream grouping and thinking collapse: assistant prose (including mid-turn notes) always stays outside collapsed activity groups, which now contain only consecutive thinking and tool calls, so new messages never move already-visible prose into a collapse; streamed prose is no longer routed into the thinking region, and thinking/activity groups stay collapsed by default instead of auto-expanding while running and collapsing afterwards.
- 侧栏工作空间会话列表会在当前活动会话位于前 8 条之后时自动展开；侧栏按项目分组的顺序改为按组内最近更新的会话排序，不再被较旧的置顶会话拉到前面。
  The sidebar workspace session list now auto-expands when the active session is past the first eight items, and project groups are ordered by their most recently updated session instead of being pulled forward by an older pinned session.

## [0.2.2] - 2026-12-15

### Added

- 新建会话页新增「Worktree」隔离开关与侧栏标识：开启后主会话在独立 Git worktree 中运行，不与主工作区或其它并行会话冲突；右侧改动面板支持一键生成改动集并按文件审阅合并回主目录。
  Added a "Worktree" isolation toggle on the new-session toolbar and a worktree badge in the sidebar: when enabled, the session runs in an isolated git worktree without conflicting with the main workspace or other parallel sessions, and the diff panel supports creating and merging change sets back to the project directory.

- 主进程与 Agent 宿主新增崩溃与启动失败兜底（M12-01）：入口提前初始化脱敏日志 `main.log` 并捕获 `uncaughtException` / `unhandledRejection`（重复错误去重）；渲染进程首次崩溃自动重载、短时间二次崩溃或加载失败/超时（15s）显示带重试与打开目录的本地恢复页；本地崩溃转储仅落盘不上传，诊断包列出转储元数据。
  Added crash and startup-failure fallbacks for the main process and agent host (M12-01): minimal redacted logging initializes before startup, global uncaught/rejection errors are deduplicated, renderer crashes auto-reload once before showing a local recovery page (also shown on load failure or 15s timeout), and local-only crash dumps are listed in diagnostics without uploading.
- 存储启动新增完整性检查与损坏恢复（M12-03）：打开 SQLite 前运行 `PRAGMA quick_check`；检测到损坏、非数据库文件、schema 过新或迁移失败时不再静默退出，而是将原库隔离为 `.corrupt-*` / `.failed-*` 并提供原生恢复对话框（从最新有效备份恢复、选择备份文件、二次确认后新建空库或退出）；迁移备份按最近 3 份 / 30 天保留，诊断包 `storage.json` 记录校验与备份状态。
  Added startup SQLite integrity checks and recovery (M12-03): `PRAGMA quick_check` runs before opening; corrupted files, `SQLITE_NOTADB`, newer schemas, or migration failures are quarantined as `.corrupt-*` / `.failed-*` instead of silently exiting, with a native recovery dialog to restore a validated backup, pick a backup file, reset after confirmation, or quit. Migration backups retain the latest 3 copies within 30 days and are reported in diagnostics.
- 右侧工作台「Git」面板新增独立的「改动」视图并与文件树、文件标签联动：按「已暂存的更改」与「更改」分组展示工作区真实未提交文件（支持列表与紧凑目录树切换、路径过滤、状态标记及一键引用到对话），有未提交文件时在 `Git` 标签显示计数角标并默认打开改动列表；单击任意未提交文件直接在侧栏文件标签查看对比 `HEAD` 的完整 Diff，文件树同步高亮改动文件与父目录圆点，并在轮次推进或窗口切回时自动刷新。
  The right-side Git panel now includes a dedicated "Changes" view wired to the file tree and file tabs: uncommitted working-tree files are grouped into "Staged Changes" and "Changes" (with list/compact-tree toggle, path filtering, status badges and one-click chat mention), showing a count badge on the `Git` tab and defaulting to the changes view when dirty. Clicking any uncommitted file opens its full diff against `HEAD` in a file tab, the file tree highlights modified files and ancestor directories, and working-tree status refreshes automatically on turn updates and window focus.

### Fixed

- 对话导航条的悬浮预览现在只显示用户消息，宽度随内容自适应；点击刻度后移出、或指针离开刻度轨道时会正常收起，不再粘住。没有用户消息的续跑、定时任务轮次不再生成刻度。
  The conversation rail preview now shows only the user message with a content-sized width; it closes after clicking a tick or leaving the track instead of sticking, and turns without a user message (continuations, scheduled tasks) no longer get ticks.
- 修复 `project.clone` 可被渲染层用来向任意绝对目录克隆并登记项目的问题：父目录必须是主进程目录对话框确认过的路径或已登记项目。
  Fixed `project.clone` allowing the renderer to clone into and register an arbitrary absolute directory: the parent path must now come from a main-process directory dialog or a registered project.
- 检查点现在会在事件、工具结果与撤销确认框中说明没有纳入的嵌套 Git 仓库（此前只提示过大的文件），避免误以为恢复覆盖了这些目录。
  Checkpoints now report nested Git repositories that were not included in the checkpoint in events, tool results and the undo dialog (previously only oversized files were reported), so restoring is not mistaken for covering those directories.

## [0.2.1] - 2026-12-12

### Changed

- 右侧工作台的「终端」与「后台」合并为一个「运行」标签：标签内用分段控件切换用户终端与受管后台命令，终端在切换后保持挂载；工作台首页的入口同步合并。
  The Terminal and Background tabs in the workspace panel are now a single Run tab with a segmented control for the user terminal and managed background commands; the terminal stays mounted when switching, and the workspace home entry is merged.
- 审查循环与流水线工具只在对应团队模板的会话里提供：普通会话只注册通用 `delegate`，团队选择器不再显示协作模式标记；两者仍保留为独立能力，不统一为阶段图。
  Review-loop and pipeline tools are now offered only in sessions using the matching team template: ordinary sessions register only the generic `delegate`, and the team picker no longer shows the collaboration-pattern label. Both remain separate capabilities and are not collapsed into a stage graph.
- 计划、任务列表与目标共用同一套步骤行与右侧进度面板外壳（机制不合并）；移除无引用的运行时间线组件，并清理 ADR-0022 的文档残留。
  Plans, task lists and goals now share the same step rows and right-side progress-panel shell (the mechanisms stay separate); the unused run-timeline component was removed and the remaining ADR-0022 documentation was cleaned up.

### Fixed

- 修复从 0.2.0 之前升级后，本地 Agent 或团队模板仍保存已移除的委派预算字段时，首页启动报错 `rpc.internal`、无法加载列表的问题：读取时先剥离旧字段再校验。
  Fixed `rpc.internal` on home-screen startup after upgrading from before 0.2.0 when locally stored agent or team rows still contained the removed delegation budget field: legacy fields are stripped before strict validation so lists load again.
- 修复委派子运行的助手输出偶发混入主会话对话流的问题：在 `run.created` 进入投影前即按子运行过滤，流式增量也不再出现在主会话底部。
  Fixed delegated child assistant output occasionally rendering in the parent conversation stream: child runs are filtered even before `run.created` lands in the projection, and live deltas no longer appear in the parent session tail.
- 修复 2000 轮长会话打开约需 22 秒的问题：产物列表不再每次全量归约事件，订阅对已追平的客户端只回快照元数据，对话导航条长会话只挂载少量刻度；首屏、订阅耗时与整页 DOM 节点均达到 M11-02 门槛。
  Fixed 2,000-turn sessions taking ~22 s to open: artifact listing no longer fully reduces the event log on every call, subscribe returns only snapshot metadata when the client is already current, and the turn rail mounts a bounded number of ticks; first-screen time, subscribe latency and total DOM nodes now meet the M11-02 targets.
- 会话列表不再为每个会话单独查询并解析事件正文：改为一次批量读取列表头，并用 SQL `json_extract` 只取状态/团队等轻量字段；500 会话夹具上列表耗时从约 90～281 ms 降到约 56 ms。
  The session list no longer queries and parses event payloads once per session: it now reads list headers in a single batch and uses SQL `json_extract` for the few status/team fields; on the 500-session fixture listing drops from ~90–281 ms to ~56 ms.

## [0.2.0] - 2026-12-11

### Added

- 设置 → 关于新增「导出诊断信息…」：一键生成本地脱敏 zip（应用与构建版本、沙箱能力、设置摘要、MCP 状态、最近 2 MB 日志、运行时采样与存储统计），可附到 GitHub issue；诊断包不包含会话内容、记忆正文、API Key 或完整 MCP 命令参数，也不会自动上传。应用菜单「帮助」在 macOS 提供同名入口。
  Settings → About now has "Export diagnostics…": one click creates a redacted local zip with app/build versions, sandbox capability checks, a settings summary, MCP status, the last 2 MB of logs, a runtime sample and storage counts, ready to attach to a GitHub issue. The bundle contains no conversation content, memory text, API keys or full MCP command arguments, and is never uploaded automatically. On macOS the Help menu offers the same entry.

### Changed

- 目标与委派不再设预算：目标没有轮次、活动时长或 token 上限，目标轮也不设步数、token、时长或成本限额；委派不再接受任务书预算，子运行也不应用自身 Agent 的运行限额。移除设置里的「目标 token 预算」、Agent 委派策略的「子任务预算比例」与相关事件字段；旧事件仍可回放。
  Goals and delegations are no longer budgeted: goals have no turn, active-time or token cap, and goal turns ignore step, token, duration and cost limits; delegation no longer accepts task-brief budgets, and child runs ignore their agent's run limits. Removed the goal token budget setting, the child budget share in agent delegation policy, and the related event fields; existing events still replay.
- 长会话打开改为投影快照：主进程在轮次结束后缓存会话视图，重新打开或重启恢复时从最近的快照继续归约，只补发快照之后的事件；事件日志仍是唯一事实来源，快照版本不匹配、损坏或编辑/重新生成/删除本轮后会自动丢弃并回退全量归约。
  Long sessions now open from projection snapshots: after a turn finishes, the main process caches the session view and later opens or restarts resume from the latest snapshot, reducing only the events after it. The event log remains the source of truth; mismatched versions, corrupted snapshots, and edited/regenerated/deleted turns automatically discard the cache and fall back to a full reduction.
- 长对话改为按轮次虚拟滚动：只渲染视口附近的轮次，2000 轮会话的消息列表节点数从约 51.7 万降到千级，滚动不再出现长任务；流式输出仍会自动跟随到底，上滚后出现「回到底部」。左侧对话导航与 `⌘F` / `Ctrl+F` 查找改为基于会话数据定位，可直接跳到未渲染的轮次并高亮，展开/收起活动组后高度会重新测量。虚拟滚动阈值以上的会话才启用，短会话保持整列渲染。
  Long conversations now virtualize by turn: only turns near the viewport are rendered, cutting the 2,000-turn message list from roughly 517k DOM nodes to the low thousands and eliminating long tasks while scrolling. Streaming still follows to the bottom, and scrolling up shows "back to bottom". The conversation rail and `⌘F` / `Ctrl+F` find now locate turns from session data, so they can jump to and highlight unrendered turns; expanding or collapsing activity groups re-measures their height. Virtualization starts above a turn-count threshold, while short conversations keep the original full rendering.
- 后台命令输出改为实时推送：展开面板时立即显示并按 100 ms / 8 KB 合并增量，不再每秒轮询；收起或窗口隐藏时停止接收。窗口隐藏期间渲染层的耗时、相对时间与重试倒计时也会暂停，恢复可见后立即刷新。
  Background command output is now pushed in real time: expanding the panel shows output immediately and merges increments at 100 ms / 8 KB instead of polling every second; collapsing the panel or hiding the window stops the stream. Timer-driven labels (elapsed time, relative times, retry countdowns) also pause while the window is hidden and refresh immediately when it becomes visible.
- 左侧对话导航条改为 Codex 式紧凑刻度：垂直间距随轮次数自动压缩以留在视口内，悬停刻度列有水平鱼眼放大，预览只显示该轮用户消息；轨道在悬停与聚焦时保持透明，不再铺底色块。
  The conversation turn rail is now a Codex-style compact track: vertical pitch scales with turn count to stay in the viewport, the gutter gets horizontal fisheye magnification on hover, and previews show only each turn's user message; the track stays transparent on hover and focus instead of showing a sunk background.
- 输入框上下文用量浮层重新排版：顶部突出模型上报的上下文与容量条，调用前各组成部分改为估算明细且不再叠双层进度条；已注入记忆默认收起为简短可滚动列表（不显示 UUID），各块占比排序并统一格式化极小占比。
  The composer context-usage popover is redesigned with a model-reported hero and capacity bar on top, pre-call composition as estimate rows without a stacked bar, injected memory collapsed by default in a short scrollable list (no UUIDs), sorted share breakdown, and consistent formatting for tiny percentages.
- 设置 → 技能（已安装）改为分组面板：下划线标签切换来源分组，独立 token 列与缩短的分区说明。
  Settings → Skills (installed) uses a grouped panel with underline tabs for source groups, a dedicated token column, and shorter section copy.
- 最终回复只有思考、没有工具调用时，思考过程按时间顺序显示在正文上方，不再折进正文后的活动组；正文后仍有工具调用时保持正文在上、活动组在下；轮次操作、本轮变更与计划卡仍在正文之后。
  When the final reply has reasoning but no tool calls, reasoning now renders in chronological order above the body instead of in a trailing activity group; when tool calls still follow the body, the body stays on top with the activity group beneath. Turn actions, turn diffs, and plan cards remain after the body.

### Fixed

- 修复待办进度卡在模型只批量上报 `done`、没有 `in_progress` 时看起来从「未开始」直接跳到「已完成」的问题：宿主在开始执行工作类工具时，若当前列表没有进行中项，自动把第一个未开始项标为进行中并发出真实的 `tasklist.item.updated` 事件（持久化、可回放），后续继续工作时自动推进到下一项；同一张列表最多一项进行中。
  Fixed task progress jumping straight from "not started" to "done" when the model batches `done` updates without reporting `in_progress`: when a work tool starts and the current list has no in-progress item, the host now marks the first pending item in progress with a real `tasklist.item.updated` event (persisted and replayable), and advances to the next item when work continues. Each list keeps at most one item in progress.
- 修复宿主崩溃、停止运行或子运行被中断后，委派卡片与后台任务仍永久显示「运行中」的问题：会话投影在运行中止、中断、失败或释放时，为仍未收尾的委派补齐对应结局；迟到的完成事件仍以真实结果为准。
  Fixed delegation cards and background tasks staying on "running" forever after the host crashes, a run is stopped, or a child run is interrupted: session projection now settles still-open delegations with the matching outcome on abort, interrupt, failure, or release; a late completion event still wins when it arrives.
- 修复会话已空闲、中断或中止后，对话里待办进度卡仍显示执行中的问题：进度卡与当前 Agent 运行绑定，轮次结束或运行停止后自动隐藏；根轮中止或失败时，进行中的待办项会回退为未开始。
  Fixed the in-chat task progress card still showing as active after the session is idle, interrupted, or aborted: the card binds to the active agent run and hides when the turn or run ends; in-progress items roll back to pending when the root turn aborts or fails.
- 输入框上方目标条的已运行时长改为只显示小时与分钟，不再使用带秒数的 `m:ss` 格式；目标面板与结果卡仍保持原有时长格式。
  The goal bar above the composer now shows elapsed time as hours and minutes only instead of `m:ss` with seconds; the goal panel and result cards keep the previous duration format.
- 修复模型陷入重复输出循环时仍把重复正文写入会话、或当作可重试 502 的问题：检测到代理上报或本地明显的重复循环后停止本轮，不持久化未完成的循环垃圾文本；若循环片段里夹杂工具调用会先做清理，界面显示通用的模型错误提示。
  Fixed model repetition loops still persisting repeated text or being treated as retryable 502s: once a proxy-reported or locally obvious loop is detected, the turn stops without saving incomplete loop dumps; looping text mixed with tool calls is sanitized, and the UI shows a generic model error message.
- 修复同一批工具调用里混有必须串行与可并行工具时，可并行工具被整批拖成串行的问题：串行工具仍作屏障，相邻的可并行工具恢复并发执行。
  Fixed parallel tools in one batch being forced to run one-by-one whenever any tool had to be sequential: sequential tools still act as barriers, and adjacent parallel tools run concurrently again.

## [0.1.18] - 2026-12-09

### Added

- 对话里可以直接管理 Agent：编程助手新增 `list_agents`、`get_agent`、`create_agent`、`update_agent`、`delete_agent` 五个工具，AI 可以查看列表与完整定义、创建后立即发布、按补丁编辑并发布新版本、删除未被运行引用过的自定义 Agent；新增内置技能 `agent-management` 说明流程与安全默认值。内置 Agent 仍然只读，AI 只能查看，不能编辑或删除。
  Agents can now be managed from chat: the coder gets `list_agents`, `get_agent`, `create_agent`, `update_agent`, and `delete_agent` tools, so the AI can list and inspect definitions, create and publish immediately, apply edits as a new version, and delete unused custom agents. A new built-in `agent-management` skill documents the workflow and safe defaults. Built-in agents remain read-only: the AI can view them but cannot edit or delete them.
- Agent 编辑器「更多操作」新增删除：自定义 / 导入的 Agent 二次确认后可以彻底删除，成功返回列表；内置 Agent 不显示删除入口，已被运行引用过的 Agent 会保留并提示改用归档。
  The agent editor's More actions menu can now permanently delete custom or imported agents after confirmation and return to the list. Built-in agents have no delete entry, and agents referenced by a run are kept with a prompt to archive instead.
- 内嵌终端增强：支持终端内搜索（`⌘F` / `Ctrl+F`）、选中输出一键作为代码块发送到当前对话输入框，以及点击工作区相对文件路径（含 `:行号`）直接在右侧打开文件预览标签。
  Embedded terminal enhancements: in-terminal search (`⌘F` / `Ctrl+F`), one-click "Send selection to chat" as a fenced code block, and clickable workspace file paths (with `:line`) that open directly in a preview tab.
- 会话侧栏「记忆」面板补齐：按待确认 / 已钉选 / 重要度优先级排序，支持一键全部确认提议、在侧栏就地新建本会话 / 本项目 / 全局记忆（可选立即钉选），并在轮次结束或提议变化时自动静默刷新。
  The session Memory side panel now sorts by pending proposals, pins, and importance, supports one-click "Remember all", inline creation of session/project/global memories (with optional pinning), and silent auto-refresh after turns and proposal updates.

### Fixed

- 修复左侧对话导航条（`TurnRail`）悬停时出现横向与纵向滚动条、预览卡片被滚动容器裁剪的问题：将预览浮层移出 `<ol>` 并支持视口边界防裁切与无缝悬停热区，新增当前阅读轮次滚动跟随高亮与 `↑` / `↓` / `Home` / `End` / `Esc` 键盘导航，同时修复 Chromium 下 `scrollbar-width` 覆盖自定义胶囊滚动条的问题。滚动高亮按帧合并，流式输出时不再反复扫描消息列表；键盘打开的预览不因鼠标移出而关闭，滚轮浏览时先收起旧预览；轮次跳转限定在当前对话容器内，窄窗口下焦点环与刻度不再被裁剪。
  Fixed the conversation `TurnRail` showing horizontal and vertical scrollbars and clipping its hover preview card: moved the preview popover outside `<ol>` with viewport clamping and a seamless hover bridge, added live scroll-spy highlighting for the active turn plus `↑`/`↓`/`Home`/`End`/`Esc` keyboard navigation, and kept `scrollbar-width` from overriding custom WebKit pill scrollbars in Chromium. Scroll-spy updates are frame-throttled so streaming output no longer rescans the message list, keyboard-opened previews survive pointer leave and close when wheel-browsing, turn jumps stay scoped to the conversation scroller, and the focus ring and ticks are no longer clipped in narrow windows.
- 修复 Windows 与 Linux 下内嵌终端 `Ctrl+Shift+V` 无法粘贴剪贴板文本的问题。
  Fixed `Ctrl+Shift+V` paste in the embedded terminal on Windows and Linux.
- 清理渲染层遗留的 1px 描边为 0.5px `border-hairline`，补齐 Prism 冷/暖主题的行高亮与暖调 diff hunk 令牌，并为设置页记忆概览指标卡增加选中态反馈。
  Unified remaining 1px borders across the renderer to 0.5px `border-hairline`, aligned Prism cool/warm theme line-highlight and diff-hunk tokens, and added active-filter feedback to Memory overview metric cards.

### Changed

- 定时任务会话改为普通会话：到点新建的会话与手动新建的会话一致，任务首轮仍以无人值守、任务权限运行，结束后可以直接继续追问；用户接管时主进程会重启为交互模式并使用全局权限。历史 `scheduled` 会话由迁移 `0035` 转为普通会话。
  Scheduled-task sessions are now normal conversations: the first run still starts unattended with the task's permission mode, but once finished the user can keep chatting in the same session; the main process restarts the host in interactive mode with global permissions on takeover. Migration `0035` converts historical scheduled sessions.

### Removed

- 移除定时任务会话的「只读」提示与「转为普通会话」按钮：不再需要手动转换。
  Removed the read-only notice and "Convert to normal session" action from scheduled-task sessions.

## [0.1.17] - 2026-12-08

### Added

- 右侧工作台新增内嵌 PTY 终端（ADR-0063）：可在工作台首页或「+」菜单打开交互式 Shell，支持真实 TTY 颜色、自适应尺寸、切换标签保持运行、切换会话重连回放，并持续标注「用户终端 · 未沙箱化」。
  Added an embedded PTY terminal in the right workbench (ADR-0063): open an interactive shell from the workbench home or the `+` menu with full TTY colors, auto-fit resizing, background persistence across tab/session switches, and a persistent "User terminal · Unsandboxed" badge.

### Changed

- 发布产物文件名带上操作系统：Windows 为 `Cairn-<version>-windows-x64-setup.exe`，macOS 为 `Cairn-<version>-mac-{arm64,x64}.{dmg,zip}`，Linux 为 `Cairn-<version>-linux-x64.{AppImage,deb}`，同一发布页里的三平台安装包可直接区分。
  Release artifact file names now include the operating system: `Cairn-<version>-windows-x64-setup.exe` on Windows, `Cairn-<version>-mac-{arm64,x64}.{dmg,zip}` on macOS, and `Cairn-<version>-linux-x64.{AppImage,deb}` on Linux, so the three platforms are distinguishable on one release page.
- 设置页「记忆」重新规划：顶部展示已生效、已钉选、待确认与覆盖项目指标及 6 KB 注入预算；记忆库与提取策略分为两个视图，并支持按范围、项目、状态与关键词筛选，以及按注入优先级、最近更新或命中次数排序。
  The Memory settings page is redesigned: the overview shows active, pinned, proposed, and covered-project metrics plus the 6 KB injection budget; the memory library and extraction policy are split into two views, with filtering by scope, project, status, and keyword and sorting by injection priority, recency, or hit count.

### Removed

- 移除「在外部终端中打开」：删除右侧工作台、文件树与工作空间菜单入口，以及设置页的外部终端选择与自定义命令；终端能力将由 ADR-0063 的内嵌终端替代。
  Removed "Open in external terminal": the workbench, file tree and workspace menu entries are gone, along with the external terminal picker and custom command in Settings. The embedded terminal from ADR-0063 will replace it.
- 自动修复功能整体移除：不再监视 PR/分支、不再自动创建修复会话或 worktree，也不再提供 `git_commit` / `git_push` 等自动推送能力；主进程移除 GitHub/GitLab 服务、活动中心与后台任务里的自动修复入口、相关协议与存储接口，并新增迁移删除 `pull_request_watches`、`auto_fix_jobs`、`auto_fix_state` 与 `auto_fix_dismissals`。历史 auto-fix 会话保留为不可见记录。
  Auto-fix has been removed: Cairn no longer watches pull requests or branches, creates repair sessions or worktrees, or exposes `git_commit` / `git_push` auto-push tools. The main process drops the GitHub/GitLab services, auto-fix entries in Activity and Background, related protocol/storage APIs, and adds a migration that drops `pull_request_watches`, `auto_fix_jobs`, `auto_fix_state`, and `auto_fix_dismissals`. Historical auto-fix sessions remain as hidden records.

### Fixed

- 隔离子运行的检查点重新排除 `node_modules/`、`.venv/` 与 `__pycache__/`：自定义排除项现在与默认项合并，不再整组替换默认值，链接进工作区的依赖目录不会再被写进检查点。
  Checkpoints for isolated sub-agent runs exclude `node_modules/`, `.venv/`, and `__pycache__/` again: custom excludes now merge with the defaults instead of replacing them, so dependency directories linked into the workspace no longer end up in checkpoints.

## [0.1.16] - 2026-12-07

### Added

- 输入框新增「添加附件」按钮：可以直接选择图片或文件，和拖入、粘贴一样挂到当前消息上。
  The composer now has an "Add attachments" button for picking images or files directly, alongside drag-and-drop and paste.
- 通用设置新增「硬件加速」开关：生产包默认启用 GPU 渲染，滚动与动画更流畅；CI 与无头环境自动关闭，更改后重启生效。
  General settings now include a hardware acceleration switch. Production builds render with the GPU by default for smoother scrolling and animation; CI and headless environments disable it automatically, and changes apply after restart.
- 新对话页在没有可用模型时显示提示与「去配置模型供应商」入口，不再静默禁用输入。
  The new-session page now explains when no model is available and links straight to model provider settings instead of silently disabling the composer.
- 对话里的长用户消息默认折叠为 8 行，可展开或收起；右侧子 Agent 面板里的长任务说明使用同一套折叠。
  Long user messages in the conversation now fold to 8 lines by default with a Show more / Show less toggle, and long task descriptions in the sub-agent panel use the same behavior.
- 对话中的委派与自动修复转交改为统一的紧凑型卡片（头像、状态、任务摘要、打开侧栏），子 Agent 的思考与工具步骤只出现在右侧「委派」面板。
  Delegation and auto-fix handoffs in the chat now use a unified compact card (avatar, status, task summary, open sidebar); sub-agent thinking and tool steps stay in the Delegation side panel only.

### Changed

- README 与出厂默认策略对齐：说明默认使用「完全访问」、写文件与执行命令不再逐条询问，并告知如何收紧为询问、自动或只读。
  README now matches the factory defaults: full access is the default and file edits or commands are not confirmed one by one, with pointers for switching to Ask, Auto, or Read only.
- 设置页信息架构收敛：Agent 自动记忆开关移到「记忆」页，命令沙箱移到「权限与审批」页；移除已下线的「插件」空占位分类。
  Settings information architecture: the automatic agent-memory switch now lives under Memory, the command sandbox under Permissions, and the empty Plugins placeholder category is gone.

### Fixed

- 迁移校验改用稳定的 v2 哈希（只摘要编号与名字），不再把打包器缩进/压缩后的 `up.toString()` 算进摘要；v1 的 64 位十六进制记录会被接受并保留原值，避免升级构建工具后老库被 `storage.migration_mismatch` 锁住，也不会阻断降级。
  Migration verification now uses a stable v2 hash over the migration id and name instead of the bundled `up.toString()` source text. Legacy v1 64-character hashes are accepted and left untouched, so upgrading the bundler can no longer lock existing databases with `storage.migration_mismatch` and downgrades remain readable.
- 上下文溢出现在会自动强制执行一次压缩并从失败处重试；重试不占用普通限流重试次数，仍失败才结束本轮。
  Context overflow now triggers one forced compaction and retries from the failed point instead of ending the turn immediately; the retry does not consume the normal rate-limit retry budget.
- 模型 429 会优先采用响应头中的 `Retry-After`（仍受最大退避限制）；400/404/422 会在事件与界面保留脱敏、截断后的上游说明，不再只剩通用错误码。
  Model 429 responses now honor `Retry-After` (capped by the maximum backoff), and 400/404/422 failures keep a redacted, truncated upstream detail in events and the UI instead of only a generic error code.
- MCP 工具调用不再被宿主 30 秒的默认 RPC 超时提前掐断：宿主等待上限提高到 65 秒；调用失败时会保留 `mcp.timeout` / `mcp.call_failed` 的具体原因，并在传输层失败时标记断开、自动重连。
  MCP tool calls are no longer cut off by the host's 30-second default RPC timeout: the host now waits up to 65 seconds, preserves the `mcp.timeout` / `mcp.call_failed` reason, and marks the connection disconnected for automatic reconnect after transport failures.
- 系统休眠唤醒后会主动重连断开或报错的 MCP 服务，不再保持失效的 `connected` 状态直到下一次调用失败。
  After system resume, disconnected or failed MCP servers are reconnected proactively instead of keeping a stale `connected` state until the next failed call.
- 自建 GitLab 的 API 路由与推送令牌改用同一套 host 判定，不再按 `gitlab` 子串猜令牌，避免 `GH_TOKEN` / `GITHUB_TOKEN` 被错误用于 GitLab 推送。
  Custom GitLab hosts now use the same host routing for API calls and push tokens; push credentials are no longer guessed from a `gitlab` substring, preventing `GH_TOKEN` / `GITHUB_TOKEN` from being sent to GitLab.
- 运行检查器的快照、运行树与权限规则接入已知凭据原文脱敏，和日志、活动中心使用同一份 `knownSecrets`。
  Inspector snapshots, run trees, and permission rules now redact known credential values with the same `knownSecrets` list used by logs and the activity center.
- 自动标题、会话要点与记忆提取改为只读取当前轮和少量会话级事件，不再每轮重放整场会话；重复图片在宿主恢复时按 `blobRef` 只读取、编码一次，新建运行时也不再传历史图片。
  Auto titles, session briefs, and memory extraction now read only the current turn plus a small set of session-level events instead of replaying the whole session each turn. Repeated images are read and encoded once per `blobRef` on host resume, and fresh runs no longer send historical images.
- 聊天区的自动修复交接卡与右侧面板共用同一套状态推导：暂停、停止和最近一次修复结果保持一致，卡片也会同时标出「监视已停止 / 已暂停」。
  Auto-fix handoff cards in the conversation and the side panel now share the same status derivation: pause, stop, and the latest repair result stay consistent, and cards also mark "Stopped" or "Paused".
- 自动修复侧栏的头部现在统一展示状态、尝试次数与触发原因，并标出全局暂停或监视已停止；长详情会截断并按界面语言显示。
  The auto-fix side panel header now shows the status, attempt count, and trigger consistently, marks global pause or a stopped watch, and localizes and truncates long details.
- 排队、失败、取消或已放弃的修复任务即使还没有会话，也会显示状态与原因，不再落到「未选择自动修复」；重新开启监视后会优先显示新一轮任务。
  Queued, failed, cancelled, or given-up repairs now show their status and reason even without a session instead of "No auto-fix selected", and re-enabling a watch shows the new cycle rather than the old attempt.
- 自动修复面板改为只读查看，隐藏编辑、删除、重新生成、撤销和「继续」；「本轮改动」与改动集入口现在打开修复会话自己的改动，并使用修复专用的加载与空会话文案。
  The auto-fix panel is now read-only, hiding edit, delete, regenerate, undo, and Continue; turn changes and change-set links open the repair session's own changes, and loading or empty repair sessions use auto-fix-specific copy.
- 自动修复侧栏打开尚无修复任务的新监视时，不再借用其他 PR 的最新任务：标题与对话内容始终对应同一个 PR，新监视会停在「监视中」。
  The auto-fix side panel no longer borrows another pull request's latest job when a new watch has no repair yet: the title and conversation always belong to the same PR, and a fresh watch stays in the watching state.
- 拖入或粘贴工作区外的文件（如桌面截图）时自动转为会话附件，不再提示「只能引用当前工作空间里的文件」。
  Files dropped or pasted from outside the workspace (such as desktop screenshots) now become session attachments instead of being rejected.
- `/plan <任务>`、`/skill <参数>`、`/goal` 会带上已挂载的附件；目标模式的第一轮通过新增的可选 `content` 传递附件。
  `/plan <task>`, `/skill <args>`, and `/goal` now include attached files; the first goal turn carries attachments through a new optional `content` field.
- 新对话页输入 `/help`、`/settings`、`/model` 等会话内指令时提示先创建会话，不再当普通文本发给模型。
  Session-only commands such as `/help`, `/settings`, and `/model` now prompt to create a session first instead of being sent to the model as plain text.
- Prism 冷调/暖调深色主题下 `dark:` 样式失效：Tailwind 的 dark 变体现已覆盖全部深色主题。
  `dark:` styles now work under the Prism cool and warm dark themes; the Tailwind dark variant covers every dark token set.
- 有待审批卡片时，在空搜索框或空消息输入框里输入 `1`/`2`/`3` 不再误触审批；等待回答时按 Esc 取消提问卡，而不是中止整轮。
  With an approval pending, the first `1`/`2`/`3` typed into an empty search or message box no longer triggers the approval; pressing Escape while answering cancels the question instead of aborting the turn.
- 收起的活动组不再留在 Tab 顺序里；⌘F 命中折叠内容时会自动展开，并对流式更新做防抖。
  Collapsed activity groups are no longer keyboard-focusable; ⌘F expands collapsed matches automatically and debounces streaming updates.
- Agent 编辑器可以选用带 `/` 的模型 ID（如 `deepseek-ai/DeepSeek-V3`），标签输入也不再吞掉逗号和空格。
  The agent editor now accepts model IDs containing `/` (such as `deepseek-ai/DeepSeek-V3`), and the tags field no longer swallows commas or spaces while typing.
- 输入框高亮层跟随侧栏开合与窗口缩放调整宽度，不再与换行和光标错位。
  The composer highlight layer now follows sidebar and window width changes instead of drifting from line wraps and the caret.
- 后台任务日志按 ANSI 解析，不再显示 `\x1b[32m` 等控制符；工作台首页的后台任务统计包含自动修复任务。
  Background task logs are parsed as ANSI instead of showing `\x1b[32m` control codes, and the workbench home counts auto-fix jobs in its background summary.
- 自动修复的暂停状态与用户移除的监视改为持久化：重启应用后保持暂停，删掉的 PR / 分支监视也不会被后台自动发现加回来。
  Auto-fix pause state and dismissed watches are now persisted: a restart keeps the service paused and does not re-add PR or branch watches the user removed.
- 移除项目时一并停止该项目的全部自动修复监视并清理工作区，不再在后台继续修复它的 PR。
  Removing a project now stops all of its auto-fix watches and cleans up their worktrees instead of continuing to repair its pull requests in the background.
- macOS / Linux 从 Finder、Dock 或桌面启动器打开时，启动早期合并登录 Shell 的 `PATH`，修复 Homebrew、nvm、fnm、mise、cargo、pyenv 下 `node`、`pnpm`、`npx`、`uvx`、`python` 等命令找不到的问题。
  On macOS and Linux, Cairn now merges the login shell `PATH` during early startup when launched from Finder, the Dock, or a desktop launcher, fixing missing `node`, `pnpm`, `npx`, `uvx`, `python`, and similar commands installed via Homebrew, nvm, fnm, mise, cargo, or pyenv.
- 自动修复：应用启动时回收已停用或已失去监视记录的工作区，并在删除监视时兜底清理目录，避免 worktree 长期累积占用磁盘。
  Auto-fix now reclaims worktrees of disabled or orphaned watches on startup and force-removes the directory when a watch is deleted, preventing worktrees from accumulating on disk.
- 自动修复合并 PR 或启用 GitHub 自动合并前，要求 head 的 exact SHA 全部检查通过且分支不落后基线；PR 合并后若 CI 在合并提交上失败仍会触发修复。
  Auto-fix merge and GitHub auto-merge run only when exact-head checks are green and the branch is up to date; after merge, CI failures on the merge commit still start repairs.
- 仅开两个会话时，活动与产物轮询不再把主进程与界面推到假死：活动通知合并防抖，产物目录监听只在产物面板显式请求时启用。
  With only two sessions open, coalesced activity notifications and scoped artifact watches prevent activity and artifact polling from freezing the desktop.
- 后台命令 stdout/stderr 分块不再每次触发全量列表刷新，输出面板仍通过增量事件与定时刷新更新，避免高频率输出把界面卡住。
  Background command output chunks no longer trigger a full command list refresh on every stdout/stderr piece; the panel still updates via delta events and periodic refresh so chatty output cannot freeze the UI.
- 记忆面板可以就地编辑正文；待确认的记忆在设置页和侧栏都能直接「记住」或「忽略」，不再只能去对话里处理。
  The memory panel now supports inline editing, and proposed memories can be accepted or ignored from Settings and the side panel instead of only in the conversation.
- 多条待确认记忆合并为输入框上方的一张确认卡，每条仍可单独「记住」或「忽略」，不再叠多张相同外壳的卡片。
  Multiple pending memory proposals now appear in one grouped confirmation card above the composer, each with its own Remember or Dismiss action, instead of stacking identical shells.
- 记忆来源显示本地化的 Agent 名称（例如「编程助手」），不再出现 `builtin.coder`。
  Memory origins now show localized agent names (for example "Coder") instead of raw IDs such as `builtin.coder`.
- 子 Agent 侧栏标题改为「委派」/ Delegation；面板只展示当前子运行的消息流，不再混入主会话的转交、审批或分隔线；可在多个子运行之间切换，内嵌列表可独立滚动，滚轮不再误带动整个聊天区。
  The sub-agent sidebar is titled 委派 / Delegation, scopes the stream to the selected child run without root-session handoffs or dividers, switches between delegated runs, scrolls nested lists independently, and no longer scrolls the whole chat on wheel.
- 子 Agent 与自动修复面板跟随新输出贴底滚动，消息里的文件链接也能在侧栏打开。
  Sub-agent and auto-fix panels stick to the bottom as output arrives, and file links in messages open in the side panel.
- 定时任务生成的会话新增「转为普通会话」入口，转换后可以继续追问；应用关闭期间错过的一次性任务会留下「已跳过」记录，不再悄无声息地停用。
  Sessions created by scheduled tasks now offer "Convert to normal session" so you can keep chatting; one-time tasks missed while the app was closed leave a "Skipped" run record instead of silently disappearing.
- 计划文档、子 Agent 结果、目标判定信息与提问卡的无障碍文案改为按界面语言生成；主进程的通知与关闭确认也走同一套文案。
  Plan documents, sub-agent results, goal judgments, and question-card accessibility labels are now generated in the UI language; main-process notifications and the close confirmation use the same translations.
- 首次欢迎与隐私说明不再写死 `%APPDATA%` 或使用 beta 法务草案：列出 Windows / macOS / Linux 的数据目录，并与默认「完全访问」策略保持一致。
  The welcome and privacy notice no longer hardcode `%APPDATA%` or read like a beta legal draft: they list the data folder on Windows, macOS, and Linux and match the default Full access policy.

## [0.1.15] - 2026-12-06

### Added

- 每轮对话结束后自动抽取可长期保留的项目记忆，并写入持久存储供后续回合使用。
  After each turn, Cairn extracts durable project memories and persists them for later turns.
- 记忆召回采用 FTS5 全文检索与分层注入：按相关度与优先级将全局记忆、项目记忆与近期条目组合进上下文。
  Memory recall uses FTS5 full-text search and layered injection, blending global notes, project memories, and recent entries into context by relevance and priority.
- 记忆合并与质量门禁：后台整合相近条目，并通过评测门槛与注入轨迹帮助观察记忆进入上下文的来源与取舍。
  Memory consolidation merges similar entries in the background, with eval gates and injection tracing to show how memories enter context.
- 可为项目 `AGENTS.md` 推荐待采纳的记忆条目，便于把运行中沉淀的约定写入仓库指引。
  Cairn can suggest project memories to add to `AGENTS.md`, helping capture conventions from runs into the repo guide.
- 对话流中展示 CI 自动修复转交卡片：提示后台修复任务已接手，点击可打开右侧「自动修复」侧栏查看进度。
  An in-chat auto-fix handoff card signals that a background repair job has taken over CI fixes; clicking it opens the Auto-fix sidebar for progress.

### Changed

- 记忆相关界面采用与页边批注一致的视觉语言，与对话中的 marginalia 风格统一。
  Memory UI now follows the marginalia visual language used elsewhere in the chat.
- CI 修复失败时交由后台自动修复流水线处理；监视结果为「无需推送」时不再记为失败。
  Failed CI repair hands off to the background auto-fix pipeline; a nothing-to-push watch outcome is no longer treated as a failure.
- 计划模式不再显示开场气泡，已完成计划会显示明确的完成状态。
  Plan mode hides the kickoff bubble and shows a clear completed status when the plan finishes.

### Fixed

- 活动中心在会话 live 更新时不再整页闪烁。
  The Activity page no longer flickers during live session updates.
- 「回到底部」按钮居中显示在输入框上方。
  The scroll-to-bottom control is centered above the composer.
- Diff 标题路径不再被「新文件」徽章遮挡。
  The new-file badge no longer overlaps the diff header path.
- 记忆召回搜索改为匹配任意关键词（OR），不再要求同时命中全部词（AND）。
  Recall search matches any query term (OR) instead of requiring all terms (AND).
- 运行中插入消息不再重复出现计划卡片；重新规划后右侧计划侧栏与当前计划保持同步。
  Inserting a message mid-run no longer duplicates plan cards, and the plan sidebar stays in sync after replan.

## [0.1.14] - 2026-12-06

### Changed

- 全局记忆支持纠正与优先级注入：Agent 可通过遗忘与更新工具用新条目取代错误记忆（被取代的条目不再注入上下文），注入时按置顶、重要度、使用次数与最近使用排序并在容量内取舍；设置页可手动创建与置顶记忆。
  Global memory now supports correction and ranked injection: agents can supersede incorrect entries via forget and update tools so retired notes stop entering context; injection ranks by pinned status, importance, use count, and recency within the budget; Settings adds manual create and pin controls.

### Fixed

- 活动中心同一监视或 PR 的多次自动修复尝试合并为一张卡片并嵌套展示各次尝试，与后台任务面板一致。
  Activity center groups multiple auto-fix attempts for the same watch or PR into one card with nested attempts, matching the background tasks panel.
- 短用户消息气泡随文字收窄宽度；每轮只保留一张「本轮变更」卡片；委派子运行不再闪烁「已切换到…」分隔提示；子 Agent 面板不再误显示父级运行的计划卡片。
  Short user message bubbles hug their text; only one “changes this turn” card renders per turn; delegated child runs no longer flicker agent-switch dividers; plan cards from the parent run no longer appear in the sub-agent panel.

## [0.1.13] - 2026-12-06

### Added

- 自动修复任务可在右侧工作台「自动修复」标签中查看：修复会话不再出现在会话侧栏，从活动中心或后台任务打开时停留在项目主会话，标签内显示修复进度与对话流，并按需订阅修复会话事件。
  Auto-fix jobs can be inspected in the workbench's "自动修复" tab: repair sessions stay out of the sidebar, opening one from Activity or background tasks keeps the project's main session in place, and the tab shows progress plus the repair conversation via on-demand session subscription.

### Changed

- 子 Agent 对话改版：主对话只保留根运行的消息，委派工具行显示目标 Agent 的头像与名称，右侧「子 Agent」面板以独立对话流展示子运行；协调者被鼓励把约一半可并行的独立工作委派出去。
  Redesigned delegated sub-agent conversations: the main chat keeps only root-run messages, delegate tool rows show the target agent's avatar and name, and the right-side sub-agent panel renders the child run as its own stream; coordinator prompts now target delegating roughly half of suitable independent work.
- 默认放开权限与沙箱：新会话默认使用「完全访问」权限、不启用操作系统命令沙箱并允许公网访问；仍保留显式的只读/工作区写入与网络策略。升级前未改过沙箱三项默认值的安装会迁移到新默认，显式设置过非默认组合的保持不变。
  Opened up the product defaults: new sessions start with full-access permissions, no OS command sandbox, and internet access, while explicit read-only/workspace-write and network policies remain available. Installs still on the legacy factory sandbox triple migrate to the new defaults; explicit non-default combinations are preserved.
- 回合中间的助手说明文字与思考过程折叠进默认收起的活动分组，主对话只保留本轮最终结论。
  Mid-turn assistant prose and reasoning now fold into the default-collapsed activity group, leaving only the turn's final conclusion in the main stream.

### Fixed

- 停止监视时，排队中、运行中与已推送的自动修复任务会一并结束，不再显示为进行中；服务启动时也会清理已禁用监视遗留的任务。
  Stopping a watch now settles queued, running, and pushed auto-fix jobs instead of leaving them marked as running; stale jobs for disabled watches are reconciled when the service starts.

## [0.1.12] - 2026-12-05

### Added

- 新增「在终端中打开」：可在右侧工作台首页、工作空间菜单和文件树菜单一键在系统外部终端打开项目根目录或目标目录，支持 macOS（Terminal / iTerm2 / Warp / Ghostty / kitty / Alacritty / WezTerm）、Windows（Windows Terminal / PowerShell / Command Prompt / Alacritty / WezTerm）、Linux 常见终端预设以及自定义命令模板（ADR-0058）。
  Added "Open in terminal" in the right workbench home, workspace menu, and file tree menu, with auto-detection and presets for macOS, Windows, and Linux terminals plus a custom command template in Settings (ADR-0058).
- 新增会话产物（Artifacts）与右侧工作台「产物」面板：每个会话拥有独立的 `@artifacts/…` 草稿目录（不污染 Git 工作区，支持免审批写入、子运行按 `runs/<runId>/` 归组与计划批准时自动导出 `plan.md` 快照），可在右侧「产物」面板与预览标签统一查看 Agent 产出的文档/图片及用户发送的会话附件，并支持另存到工作区（ADR-0059）。
  Added per-session `@artifacts/…` scratch directories and the right-workbench Artifacts panel: agents can write temporary docs and assets without polluting the Git workspace (including sub-agent `runs/<runId>/` grouping and automatic `plan.md` snapshots on plan approval), and users can preview Markdown/images/code, browse sent attachments, and save artifacts into the workspace (ADR-0059).

- 新增右侧工作台只读「Git 提交图」面板：提供分支轨道与合并曲线、分支/标签/远端徽章、工作区未提交改动概览、按分支与关键词筛选、单提交文件 Diff 展开、复制 SHA / 远端打开 / 引用到对话，以及与 Cairn 会话的自动关联徽章；作者头像默认使用本地着色首字母（零网络请求），可在设置中按需开启联网头像（ADR-0060）。
  Added the read-only Git commit graph panel in the right workbench: branch rails and merge curves, branch/tag/remote badges, Working Changes overview, branch/search filters, inline per-file diffs, copy SHA / open on remote / reference in chat actions, and Cairn session attribution badges, with local-first initials avatars and opt-in Gravatar support (ADR-0060).

### Changed

- 探索者、代码审查员与测试员恢复为内置 Agent（`builtin.explorer` / `builtin.reviewer` / `builtin.tester`）；编程助手默认委派给这三个 Agent，不再依赖 Agent 插件。已安装的旧官方插件文件与导入副本不再显示，用户自建的 Agent 不受影响。
  Made the explorer, reviewer and tester built-in agents (`builtin.explorer` / `builtin.reviewer` / `builtin.tester`); the coder delegates to them by default and no longer depends on agent plugins. Superseded official plugin files and imported copies are hidden; user-created agents are unaffected.
- 团队模板恢复为内置：代码审查小组、探索与实现、只读分析流水线三个模板随应用提供并引用内置 Agent，可在设置中查看、复制为用户模板，在会话里选用；用户模板的草稿、版本、发布与导出保留，输入框中的团队选择、审查循环与流水线一并恢复。
  Restored team templates as built-in: the code review pair, explore-and-build, and read-only analysis pipeline templates ship with the app and reference built-in agents; they can be inspected, duplicated into user templates, and selected in sessions. User-template drafts, versions, publishing and export remain, along with team selection in the composer, review loops and pipelines.
- 主题把旧主题插件里的 Prism 套装内置：冷调 / 暖调两套自适应主题随系统明暗切换，另有冷黑曜石、暖炭黑、冷雾白、暖宣纸四套固定主题；设置页同时提供跟随系统、浅色与深色。旧版本保存的配色名继续可用。
  Brought the Prism theme suite from the old theme plugin in as built-ins: cool and warm adaptive themes that follow the system, plus fixed Cool Obsidian, Warm Charcoal, Cool Crystal and Warm Alabaster themes, alongside System, Light and Dark in Settings. Legacy saved theme names keep working.

### Removed

- 移除插件功能：Agent / 供应商 / 主题插件与官方目录、市场入口、目录安装/更新/卸载与启动同步（ADR-0050 / 0057）；设置里保留一个占位入口，Agent、模型供应商与浅色/深色主题全部改为内置。
  Removed plugin functionality: Agent / provider / theme plugins and their official catalogs, marketplace entries, catalog install/update/uninstall and startup sync (ADR-0050 / 0057). A placeholder entry remains in Settings; agents, model providers, and light/dark themes are all built in now.

## [0.1.11] - 2026-12-02

### Added

- 新增 macOS 命令沙箱：基于系统内建 Seatbelt（`/usr/bin/sandbox-exec`），提供经 `realpath`
  规范化的 `read-only` / `workspace-write` 写入隔离（防软链越界），以及真实生效的 `无网络` /
  `本地网络`（回环与本机 mDNS 解析）/ `公网` 策略；环境不可用时失败关闭并如实标注（ADR-0055）。
  Added the macOS command sandbox powered by `/usr/bin/sandbox-exec` (Seatbelt), enforcing
  `realpath`-normalized `read-only` / `workspace-write` filesystem boundaries and real `none` /
  `private` (localhost + mDNSResponder) / `internet` network policies, failing closed with honest
  labeling when unavailable (ADR-0055).

- 新增 Linux 命令沙箱：随包 Landlock + seccomp 包装器（`cairn-linux-sandbox`，内核 5.19+），
  档位与 Windows/macOS 对齐（只读 / 工作区可写），`无网络` 策略真实阻断 IP 网络；
  本地网络策略在 Linux 上不可用并按“无网络”执行；内核不支持时失败关闭并如实标注
  （ADR-0054）。
  Added the Linux command sandbox: a bundled Landlock + seccomp wrapper (`cairn-linux-sandbox`,
  kernel 5.19+) with profiles aligned to Windows/macOS (read-only / workspace-write); the
  No-network policy truly blocks IP traffic, the local-network policy is unavailable on Linux and
  runs as No-network, and unsupported kernels fail closed with honest labeling (ADR-0054).

- 新增「定时任务」与对话内调度工具：可在设置页按常用预设、5 段 Cron 或一次性时间创建任务
  （支持可选指定 Agent 与模型、未来三次预览、运行一次、运行记录与完成/失败通知），也可在交互式
  对话中经审批调用 `schedule_*` 工具管理任务；到点由主进程自动新建无人值守会话，仅在应用运行时
  调度、关闭期间不补跑，默认只读，写入与命令需显式选择权限模式（ADR-0053）。
  Added scheduled tasks and interactive chat `schedule_*` tools: create and manage tasks via
  frequency presets, 5-field cron or one-time schedules in Settings (with optional agent/model
  selection, next-three-runs preview, run-now, history and notifications) or from chat with
  approval-gated writes. Runs unattended while the app is open, never catches up when closed, and
  defaults to read-only unless a write/command permission mode is chosen explicitly (ADR-0053).

### Changed

- 为事件表补充 `(session_id, type, seq)` 复合索引，并对对话消息流渲染做记忆化优化，降低长会话
  要点读取与流式更新时的重渲染开销。
  Added a composite `(session_id, type, seq)` SQLite index on events and memoized message stream
  rendering to reduce query and re-render overhead in long sessions.

### Fixed

- 统一将正文中的 `<thought>`、`<thinking>`、`<reasoning>` 标签折入 `reasoning` 折叠区，并忽略
  空内容、纯空白推理块与空 `thinkingSignature`，避免展示空白思考条。
  Folded `<thought>`, `<thinking>` and `<reasoning>` blocks into `reasoning` and ignored empty or
  whitespace-only reasoning blocks and empty `thinkingSignature` fields.

- 计划与待办列表强制至多保留一个 `in_progress` 步骤，乱序跳步时返回提示，并在轮次中止或失败时
  将进行中的步骤切换为暂停状态。
  Kept at most a single active (`in_progress`) plan step, returned warnings on out-of-order step
  updates, and paused active steps when a turn stops or fails.

- 修复应用退出或重置时未释放主进程侧会话状态订阅的问题。
  Disposed the session-store subscription cleanly on app shutdown.

## [0.1.10] - 2026-12-01

### Added

- 新增内置技能 `skill-authoring` 与 `add-mcp`（与 `grill-me` 同级打包内置），提供创建技能与接入
  MCP 服务器的标准引导流程，并扩展内置技能打包与解析测试。
  Added built-in `skill-authoring` and `add-mcp` skills alongside `grill-me`, providing guided
  workflows for authoring skills and adding MCP servers, along with packaging and parsing tests.

### Changed

- 聊天顶栏的本轮改动计数采用彩色增删数：文件数保持次要文字色，`+added` / `−removed` 使用差异
  色标；零变化的一侧在顶栏以淡色显示，列表页样式保持不变。
  Colored top-bar turn diff counts: the file-count label stays muted while `+added` / `−removed`
  use diff color tokens, and zero-change sides render faint in the top bar without affecting diff
  lists.

- 思考过程折叠条默认收起时限制为单行摘要显示，避免过长的推理摘要撑高消息流。
  Clamped collapsed reasoning summary triggers to a single line (`line-clamp-1`) to keep the
  message stream compact.

- 远程模型列表拉取（`provider.models`）支持解析各厂商与中转接口返回的 `context_length`、
  `max_model_len`、`max_input_tokens`、`top_provider`、`max_output_tokens` 等真实窗口与输出
  上限；Ollama 模板额外探测本地 `/api/show` 的 `num_ctx` / `context_length`；接口未返回时按
  模型 ID 回退内置目录，并在设置页启用模型时完整保留 `maxOutputTokens`。
  Remote model discovery (`provider.models`) now parses `context_length`, `max_model_len`,
  `max_input_tokens`, `top_provider` and `max_output_tokens` from OpenAI/Anthropic-compatible
  endpoints, probes Ollama's `/api/show` (`num_ctx` / `context_length`), falls back to the built-in
  catalog by model ID, and preserves `maxOutputTokens` when enabling models in Settings.

### Fixed

- 兼容剥离正文中的 `<think>...</think>` 与缺失开头标签的孤立 `</think>`（跳过围栏代码块与行内
  反引号），在流式增量、消息完成与中止保存时将推理归入 `reasoning` 折叠区。
  Stripped `<think>...</think>` and orphaned leading `</think>` tags (outside fenced code blocks and
  inline backticks) into `reasoning` during streaming, message completion, and partial-save on abort.

- 抢救因局部未转义引号或输出截断而解析失败的结构化信封 JSON，从残缺 JSON 中提取可读 `summary`
  与 `output` 展示为卡片与详情，避免对话流与委派结果退化成原始 JSON 墙。
  Salvaged malformed or truncated structured envelope JSON in `AssistantContent`, `DelegationCard`,
  and `parseDelegateReply`, rendering readable summaries and detail drawers instead of raw JSON
  walls.

- 修复上下文退化压缩中 `omitToolOutputs` 误删当前步刚刚返回、模型尚未读取的新工具结果的问题，并
  跳过比占位提示更短的输出，避免单轮长任务里模型彻底“失明”。
  Fixed `omitToolOutputs` deleting fresh unseen tool results after the latest assistant message
  during degraded compaction, and skipped outputs shorter than `OMITTED_TOOL_OUTPUT` so long runs do
  not blind the model.

## [0.1.9] - 2026-12-01

### Removed

- 设置中的诊断包导出（通用、关于页与错误横幅入口）、相关 IPC 与主进程服务。反馈问题时请使用
  脱敏后的日志与 GitHub Issues。
  Removed the diagnostic bundle export feature (General, About and error banner entry points), its
  IPC surface and main-process service. When reporting issues, use redacted logs and GitHub Issues.

### Added

- 设置 → 模型供应商改为整页目录：**已添加**列出全部已配置供应商；**可添加**按类别展示官方、
  中转与本机目录，支持搜索，点选后进入只需 API Key 的表单；页内可直接打开**自定义供应商**
  完整编辑器与**插件**安装管理，不再依赖单独的「添加供应商」大弹窗为主入口。
  Settings → Model providers is now a full-page catalog: **Added** lists every configured provider;
  **Add** shows official, relay and local tiles by category with search. Tiles open a key-only form;
  **Custom provider** and **Plugins** live on the page instead of a separate catalog dialog as the
  main path.

- 聚合中转支持多协议：同一服务（首批内置 OpenRouter）可按 OpenAI 与 Anthropic 等协议各保存
  一条供应商；已添加卡片显示协议标签，尚缺格式时可**添加其他协议**；密钥编辑里可切换接口格式，
  新增协议时会复用同服务的已存凭据。
  Multi-protocol relays: one service (OpenRouter first) can be saved once per protocol (OpenAI,
  Anthropic, and so on). Added cards show a protocol label and **Add another protocol** when more
  formats remain; the key editor switches interface format and reuses sibling credentials when adding
  another protocol.

- 设置 → 模型供应商的供应商卡片与模型列表改为卡片式编辑：模型以卡片展示，支持设为默认、
  启用/停用与批量操作；连接测试在表单有效且密钥满足要求时即可进行，尚无模型时会先拉取列表再测。
  Provider cards and model lists in Settings → Model providers use a card-based editor with default
  model, enable/disable and batch actions. Test connection is available when the form and key
  requirements are met; it fetches models first when none exist yet.

- 输入框的模型选择器支持搜索：可按名称筛选，展示最近使用与能力标签，分组头与按钮显示对应
  供应商或中转图标（含插件与自定义中转站点的异步解析与回退）。
  The composer's model picker is searchable, shows recents and capability chips, and displays
  provider or relay icons in group headers and the trigger (with async resolution for plugin and
  custom relay hosts).

- 自动修复改为后台静默服务：修复会话默认不出现在侧栏与搜索里，可在活动中心与后台任务面板查看；
  打开 PR 监视时无需逐项征得同意；在独立 worktree 中自动运行并把修复推回分支，活动中心卡片以
  `repo:branch` 标示，支持暂停、继续与重试。
  Auto-fix runs as a silent background service: fix sessions stay out of the sidebar and search unless
  requested, with full visibility in Activity Center and Background Tasks. Watching a PR no longer
  needs per-step approval; fixes run in an isolated worktree and push back to the branch. Cards show
  `repo:branch` and support pause, resume and retry.

- 自动修复以纯 Git 为基线：可用 `watch_branch` 监视远程分支，可选配置本地 `verifyCommand`；
  无 GitHub / GitLab 令牌时仍可发现已推送分支、检测合并冲突并在 worktree 里跑校验；配置 forge
  凭据后可升级为 PR/MR 监视与 CI 增强；推送优先本机 Git，不进行 force-push。
  Auto-fix is git-first: `watch_branch` watches remote branches with an optional local `verifyCommand`.
  Without GitHub or GitLab tokens it can still discover pushed branches, detect merge conflicts and run
  checks in a worktree; forge credentials upgrade to PR/MR watch and CI integration. Push prefers
  native Git and never force-pushes.

- 团队会话的对话区改为群聊式消息流：各成员回复在正文中带头像与名称交错显示，思考与工具调用
  仍折叠为活动组；审查循环与流水线等结构化结果在对话中保持简洁，详情在右侧工作台展开。
  Team sessions use a group-chat message stream: member replies interleave in the transcript with
  avatars and names; thinking and tools stay in collapsed activity groups. Structured review and
  pipeline output stays concise in the chat with details in the right workbench.

- 设置 → 通用与外观 → 对话行为新增「目标判定模型」。目标模式每轮结束后的独立判定可以用一个
  单独的模型，便于用便宜 / 快速的模型做判定，或用强模型检查弱模型的执行结果；不选时跟随会话
  模型。设置只影响判定，执行轮仍用会话模型，正在运行的目标从下一次判定开始生效。
  Settings → General → Conversation behavior gains "Goal evaluation model". Goal mode can use a
  separate model for the independent check after each turn, so a cheap or fast model can judge
  while a stronger one executes, or vice versa. When unset, the session model is used. The
  setting only affects evaluation; runs still use the session model, and active goals pick it
  up at their next evaluation.

- macOS 与 Linux 现在也会检查新版本：发现后左栏出现入口，点击在浏览器打开 GitHub Releases
  页面手动下载安装；不会在本机下载或重启安装，也不需要发布者签名。Windows 的原地更新行为不变。
  macOS and Linux now check for new versions too: when one is found, the sidebar shows an entry
  that opens the GitHub Releases page in your browser for a manual download. Nothing is
  downloaded or installed in place, and no publisher signature is required. Windows in-place
  updates are unchanged.

- 目标面板显示本次目标累计使用的 token，包含执行轮与独立判定；结束后仍保留在目标摘要里，
  方便判断一次目标循环的成本。结束事件记下结束时的用量，回退清掉轮次用量后结果卡仍显示真实
  花费。输入框上方的目标条直接显示已运行时长，暂停后停表。
  The goal panel now shows the total tokens used by the goal, including runs and independent
  evaluations. The total stays in the goal summary after it ends, so the cost of a goal loop is
  easy to see; the ending event records the usage, so the result card still shows the real cost
  after a rewind clears turn usage. The goal bar above the composer now shows the elapsed time,
  which stops while the goal is paused.

- 目标模式支持 token 预算：设置 → 通用与外观 → 对话行为可选「目标 token 预算」，之后新建的
  目标累计输入 + 输出（含判定与委派子运行）达到上限时按预算结束；已有目标保留创建时的设置。
  目标面板（含历史目标行）与对话里的目标结果卡都显示「已用 / 上限」，结束说明会指出是 token
  预算用完。
  Goal mode now supports a token budget: Settings → General → Conversation behavior offers a
  "Goal token budget" for goals created afterwards. A goal ends as budget-exhausted when its
  cumulative input + output tokens (including judgments and delegated child runs) reach the
  limit; existing goals keep the budget they were created with. The goal panel (including past
  goals in history) and the goal result card in the chat both show used / limit, and the end
  reason names the token budget.

- 输入框的模式菜单在「计划模式」下方新增「目标模式」：选中后，下一条消息会直接开始目标循环，
  与该消息写 `/goal` 等效；两种模式互斥，都只对下一次发送生效。会话已有进行中的目标时，消息
  照常发进当前目标，不新建。新对话页也支持 `/goal`。提问、问候或过短的消息不会启动目标，
  而是按普通消息发送并给出提示。
  The composer mode menu gains Goal Mode below Plan Mode: the next message starts a goal loop,
  equivalent to writing `/goal` in that message. The two modes are mutually exclusive and apply
  to the next send only. When the session already has an open goal, the message joins that goal
  instead of starting a new one. The new-chat page accepts `/goal` too. Questions, greetings and
  very short messages do not start a goal; they send as a normal message with a notice.

### Changed

- README 与设置 → 关于更新为当前产品定位与能力说明；关于页仅保留版本号，移除构建信息卡片。
  The README and Settings → About now describe the product and current capabilities; About keeps only
  the version number and drops the build-info card.

- 模型供应商设置页进一步整理：已添加区顶部突出自定义与插件；卡片展示来源（第三方中转 / 本机
  运行）、协议、默认模型与行内连接测试及延迟；可添加目录增加类别筛选与区域接入点；编辑弹窗内可
  切换官方/中转、筛选启用模型并批量启用或停用（保护默认模型）。
  Provider settings polish: custom and plugins move to the top of Added; cards show source, protocol,
  default model and inline connection test with latency; the catalog gains category filters and regional
  endpoints; the editor toggles official vs relay, filters enabled models and supports batch
  enable/disable while keeping the default.

- 输入框模式菜单去掉权限下拉里重复的「· 计划 / · 目标」标签，保留右侧可关闭标签；模型与模式
  选择器的图标按实际供应商、中转与协议解析显示。
  The mode menu drops duplicate plan/goal labels inside the permission trigger and keeps closable tags
  on the right; model and mode pickers resolve icons for the actual provider, relay and protocol.

- 侧栏与各列表的空状态、搜索高亮、活动中心层级、首页与工作台卡片等界面细节已与设置页风格对齐并收紧。
  Empty states, search highlighting in lists, Activity Center hierarchy, and home/workbench cards are
  tightened and aligned with settings styling.

- 目标面板的历史目标可以展开，查看当时的结束原因、判定理由与证据；改条件时新增取消按钮，
  输入法组字中的 Enter 不再误保存。
  Past goals in the goal panel expand to show their end reason, judgments and evidence. Editing a
  condition now has a cancel button, and Enter during IME composition no longer saves.

- 「完全访问」在权限模式菜单和设置页里改用危险色标示，与其它权限模式区分。
  Full access now uses the danger color in the permission mode menu and settings, setting it
  apart from the other permission modes.

### Fixed

- 团队模式下结构化审查与流水线 JSON 在对话中的展示更干净，侧栏详情与合并审查面板宽度调整；
  委派与工作区路径标签等团队协作界面问题一并修复。
  Structured review and pipeline JSON in team mode render more cleanly in the chat; side-panel details
  and merge-review panel width are adjusted, along with delegation and worktree path labels.

- 对话流与 Agent 委派的展示与操作体验优化（含输入框浮动卡片对齐与共享开关样式）。
  Chat transcript and agent-delegation UX polish, including composer float-card alignment and shared
  Switch styling.

- 供应商标签、记忆芯片、「记住这条」收纳与思考过程换行等界面细节修复。
  Fixes for provider labels, memory chips, Remember-this placement and thought-text wrapping.

- 宽窗口里从侧栏打开搜索、或在搜索结果里选中会话后，侧栏不再被收起；收起侧栏后进设置再返回
  也保持收起。窄窗口仍用抽屉。抽屉与浮层工作台背后恢复了压暗遮罩（主题去掉了 Tailwind 自带
  的调色板，原来的黑色遮罩类没有生成样式）。
  On wide windows the sidebar no longer collapses when search is opened from it or a result is
  chosen, and visiting settings keeps a collapsed sidebar collapsed when you return. Narrow
  windows still use the drawer. The drawer and floating workbench have their dimming scrim back
  (the theme drops Tailwind's built-in palette, so the old black overlay class generated no CSS).

- 移除工作空间时会先暂停该工作空间下未结束的目标，并停止运行中的会话；目标不会在侧栏里
  消失后继续自动续轮。重新打开工作空间后目标仍保持暂停，可以按需恢复。
  Removing a workspace now pauses its unfinished goals and stops its running sessions first, so a
  goal no longer keeps continuing after the workspace disappears from the sidebar. Reopening the
  workspace leaves the goals paused and resumable.

- 目标运行中发送计划模式的消息时，先中断当前轮再开始计划轮，目标按「进入计划模式」暂停；
  此前这条消息会被并进当前目标轮，计划不会真正执行。
  Sending a plan-mode message while a goal is running now interrupts the current turn and starts
  a real plan turn, pausing the goal with "entered plan mode"; previously the message was
  steered into the goal's current turn and no plan ran.

- 一轮进行中不再短暂显示「空闲」：会话状态与会话列表从轮次开始到结束保持「运行中」，编辑、
  重新生成等操作只在轮次真正结束后可用。
  A running turn no longer flashes "idle": the session status and list now stay on "running"
  from turn start to turn end, and edit/regenerate only become available once the turn is
  actually finished.

## [0.1.8] - 2026-11-28

### Removed

- 移除 Agent 与团队模板的「试运行」：不再提供隐藏试运行会话、编辑器试运行入口，以及
  `trial.*` / `team.trial.*` IPC。验证草稿请先发布，再在普通会话中选用。
  Removed Agent and team-template trial runs: no more hidden trial sessions, editor trial entry
  points, or `trial.*` / `team.trial.*` IPC. Publish a draft, then use it in a normal session.

### Added

- 团队模板列表自带三个内置模板：「代码审查小组」（审查循环）、「探索与实现」（主控分派）与
  「实现流水线」（探索 → 实现 → 测试），第一次打开就有可用的范例。内置模板只读，可点
  「复制为副本」得到可编辑、可发布的用户模板，原模板与版本历史不受影响；列表里带「内置」标记。
  The team template list ships with three built-in templates: "Code review pair" (review loop),
  "Explore and build" (delegation), and "Build pipeline" (explore → build → test), so the list
  is useful from the first launch. Built-ins are read-only: use "Duplicate" to get an editable,
  publishable user template while the original stays untouched. The list marks them as "Built-in".

- 侧栏的会话列表会在标题旁用团队图标标出正在使用团队模板的会话，悬停显示团队名称，读屏
  也会读出；模板改名后按列表里的最新名称显示，普通 Agent 会话不受影响。
  Sessions that use a team template now show a team icon next to their title in the sidebar,
  with the team name on hover and for screen readers. Renamed templates show their latest name,
  and plain agent sessions are unchanged.

- Agent 选择器底部新增「管理团队」入口，与「管理 Agents」并排，直接跳到设置 → 团队模板。
  会话绑定的团队归档或不再可用时，菜单保留一行「已归档或不可用」，不能再选；换选一个单个
  Agent 即离开团队。
  The agent picker gains a "Manage teams" footer entry next to "Manage agents", opening
  Settings → Team templates. A bound team that was archived or became unavailable stays
  visible as an "Archived or unavailable" row that cannot be selected; choosing a single agent
  leaves it.

- 会话里可以直接使用团队模板：输入框的 Agent 选择器把已发布、未归档的模板排在单个 Agent
  前面，选中后以主控 Agent 为根运行，之后每一轮都并入模板的委派覆盖与协作说明，发布的新
  版本从下一轮起生效。运行中不能切换；草稿、未发布或主控不可用的模板会明确提示。改选单个
  Agent 即离开团队，新对话页会按工作空间记住上次选的团队。
  Team templates can be used directly in conversations: the composer's picker lists published,
  unarchived templates above single agents. Choosing one runs the template's coordinator as the
  root and merges the template's delegation overrides and collaboration brief into every later
  turn; newly published versions take effect from the next turn. Switching is unavailable while
  running, and drafts, unpublished templates or unavailable coordinators are rejected with a
  clear message. Picking a single agent leaves the team, and the new-session page remembers the
  last team per workspace.

- 团队模板支持「复制为副本」：编辑器「⋯」菜单会用当前内容另存为新模板，名称追加「副本」，
  字段全部保留，原模板与版本历史不受影响。
  Duplicate a team template from the editor's "⋯" menu: the current content is saved as a new
  template with "copy" appended to the name, keeping every field and leaving the original and
  its version history untouched.

- 团队模板可以归档：归档后从默认列表隐藏，草稿与已发布版本都保留；在「已归档」
  筛选里可以找到并取消归档。归档期间模板只读，不再提供保存、发布与恢复旧版本。
  Team templates can be archived: an archived template leaves the default list but keeps its
  drafts and published versions, appears under the "Archived" filter, and can be unarchived.
  While archived the template is read-only: saving, publishing and restoring an old version are
  unavailable.

- 团队模板版本历史：编辑器下方列出每次发布的版本（时间、协作模式与成员数），可以与当前草稿
  逐字段对比；确认后把旧版本恢复为草稿，继续编辑并发布后成为新版本，不会改写历史。
  Team template version history: the editor lists every published version with its time,
  collaboration pattern and member count. Any version can be compared field by field with the
  current draft, then restored as the draft after confirmation; publishing it creates a new
  version without rewriting history.

- 团队模板：设置里新增「团队模板」页，可新建、搜索并按状态筛选；编辑器配置中英文名称与描述、
  主控与成员，以及协作模式（自由委派 / 审查循环 / 流水线）。流水线阶段只能依赖排在它前面的
  阶段，审查循环会自动保证 maker / checker 在成员里；保存草稿与发布前实时校验，问题直接标在
  对应的分区。
  Team templates get a Settings page with search and status filters, plus an editor for
  bilingual names and descriptions, coordinator and members, and collaboration patterns
  (delegate, review loop, pipeline). Pipeline stages can only depend on earlier stages, and
  review loops keep maker and checker inside the team. Validation runs while editing and
  before publishing, with issues attached to their section.

- 输入框支持从操作系统（Finder / 资源管理器）拖入或粘贴文件与文件夹：会转成工作空间内的 `@` 引用，
  一次可多个；工作空间外的文件会提示并忽略，未选择工作空间时先提示。拖动时输入框显示“松开以引用文件”。
  The composer accepts files and folders dragged from Finder or Explorer, or pasted after copying:
  they become workspace-relative `@` references (multiple at once). Files outside the workspace are
  ignored with a hint, and a hint appears when no workspace is selected. A "release to reference
  files" overlay shows while dragging.

- 输入框支持粘贴截图与文件附件：剪贴板截图显示为缩略图，粘贴或拖入的 PDF、Excel、Word、PowerPoint
  与文本文件显示为附件卡片，可单独删除；发送时截图作为图片给模型看，文档抽取文字附给模型。每条
  输入最多 5 个附件，图片不超过 10 MB、其它文件不超过 20 MB；附件保存在本机，并随草稿一起恢复。
  The composer accepts pasted screenshots and file attachments: clipboard screenshots appear as
  thumbnails, and pasted or dropped PDFs, Excel, Word, PowerPoint and text files appear as removable
  chips. On send, screenshots reach the model as images and documents as extracted text. Up to 5
  attachments per message, 10 MB per image and 20 MB per other file; attachments stay on this
  machine and are restored with the draft.

- 搜索对话（⌘K）现在也会搜索消息正文：标题或项目名不匹配的会话，只要消息里出现输入的词，
  也会带着命中附近的片段出现在结果里；输入停顿后才查询，切换输入不会显示上一次的片段。
  Search conversations (⌘K) now searches message text too: a session whose title or project does
  not match still appears when the words occur in its messages, with a snippet around the hit.
  Queries run after a short pause, and stale snippets never appear for a new query.

- 会话导出：会话操作菜单可以把整段对话复制为 Markdown，或导出为 `.md` 文件（系统另存对话框）。
  导出包含用户与助手的正文、图片占位与工具调用名称，不包含推理与工具输出。
  Export a chat as Markdown from the session menu: copy the whole conversation or save a `.md`
  file through the system save dialog. The export includes user and assistant text, image
  placeholders and tool call names, but not reasoning or tool output.

- 会话内查找：⌘F（Windows / Linux 为 Ctrl+F）在对话正文里查找，显示当前第几处与总数，
  Enter / Shift+Enter 或按钮跳到下一处 / 上一处，Esc 关闭；高亮覆盖 Markdown、代码与工具输出。
  Find in conversation: ⌘F (Ctrl+F on Windows and Linux) searches the rendered chat, shows the
  current match and total, steps with Enter / Shift+Enter or the arrow buttons, and closes with
  Escape. Highlights cover Markdown, code and tool output.

- 新增一组桌面快捷键：⌘L 聚焦输入框、⌘B 收起或展开侧栏、⌘J 收起或展开工作台、⌘⇧[ / ⌘⇧]
  切换上一个或下一个会话，以及 ⌘+ / ⌘- / ⌘0 缩放界面；Windows / Linux 使用 Ctrl。帮助面板同步列出。
  Adds desktop shortcuts: ⌘L focuses the composer, ⌘B toggles the sidebar, ⌘J toggles the
  workbench, ⌘⇧[ / ⌘⇧] switch to the previous or next session, and ⌘+ / ⌘- / ⌘0 zoom the
  interface, with Ctrl on Windows and Linux. The help panel lists them too.

- 窗口会记住大小、位置、最大化状态与缩放比例，下次启动时恢复；显示器变化后不会恢复到屏幕外。
  The window remembers its size, position, maximized state and zoom level across launches, and
  never reopens fully off-screen after displays change.

- 会话可以置顶：在会话操作菜单里选择「置顶」，置顶的会话排在列表最前，且不会因为置顶改变最近
  更新时间；归档的会话不显示置顶操作。
  Sessions can be pinned from the session menu and sort to the top without changing their updated
  time; archived sessions do not offer pinning.

- 在 Windows / Linux 上，有会话正在运行时关闭窗口会先确认，避免误关中断回复。
  On Windows and Linux, closing the window while chats are running asks for confirmation first.

- 新对话页可以选择 Agent：输入框左下新增 Agent 选择器，选中的 Agent 在创建会话时生效，并按工作
  空间记住上次的选择；菜单底部「管理 Agents」直达设置。
  The new-chat composer gains an agent picker: the chosen agent applies when the session is created
  and is remembered per workspace. "Manage agents" at the bottom opens Settings.

### Changed

- 输入框卡片下方的项目 / 分支那一行改为卡片上方的一行上下文条：左边是工作空间（新对话页
  可以切换或选择文件夹），右边是当前分支；分支菜单的「切换分支」标题右侧是远端平台图标
  （GitHub / Gitee / 其它私有 Git）和新建分支、拉取（只接受快进）、推送三个纯图标操作（悬停
  与读屏有文字说明），操作结果与 Git 的报错都显示在这一行。对话页的项目在顶栏面包屑里，只
  显示分支；不是 Git 仓库时整条不出现。
  The project/branch row below the composer is now a slim context strip above the card:
  the workspace on the left (switchable on the new-session page) and the current branch on
  the right. The branch menu shows the remote platform logo (GitHub / Gitee / private Git)
  beside the "Switch branch" header and offers new-branch, pull (fast-forward only) and push
  as three icon-only actions (with text on hover and for screen readers), with results and Git
  errors shown on the strip. Conversations show only the branch (the project is in the top-bar
  breadcrumb), and the strip disappears outside Git repositories.

- 目标条收成输入框上方的单行细条：短状态、暂停/继续、改条件、删除（确认后清除）；不再显示
  轮次与活动时长。可用 `goal.updateCondition` 更新未结束目标的完成条件，当前轮不中断。
  The goal bar is now a single-row strip above the composer with a short status, pause/resume,
  edit condition, and delete (clear after confirm). Turn count and elapsed time stay in the
  side panel. Open goals can update their condition via `goal.updateCondition` without aborting
  the current turn.

- macOS 的红绿灯与 48px 标题行里的图标对齐；侧栏和设置导航的标题区只显示应用标志，
  不再显示「Cairn」名称。
  On macOS the traffic lights now line up with the icons in the 48px title row, and the
  sidebar and settings navigation title areas show only the app mark, without the "Cairn"
  wordmark.

- 所有下拉框改用应用内绘制的箭头：位置固定、与输入框内边距对齐，不再随系统字体的原生
  箭头漂移；箭头颜色跟随亮色 / 暗色主题。
  All dropdowns now use an in-app chevron: it sits at a fixed position aligned with the input
  padding instead of drifting with the platform's native arrow, and follows the light and dark
  themes.

- 从文件树点开文件后，焦点落到新打开的文件标签上，不再随被藏起的文件树一起失焦。
  Opening a file from the file tree now moves focus to the newly opened file tab instead of
  losing it together with the hidden tree.

- 从搜索、快捷键或新建会话切换过去时，侧栏会把当前会话行滚进可见区域。
  When switching sessions from search, keyboard shortcuts, or a newly created session, the
  sidebar scrolls the active session row into view.

- 从工作台首页卡片打开文件树或后台任务后，焦点落到刚打开的标签上。
  Opening the file tree or background tasks from a workbench home card now moves focus to the
  newly opened tab.

- 浮层模式的会话信息栏支持 Esc 收起，焦点回到打开它的按钮；正在输入或内层菜单处理 Esc
  时不受影响。
  The floating session info panel can be dismissed with Escape, returning focus to the button
  that opened it; typing and inner menus keep their own Escape handling.

- 侧栏工作空间的会话列表点「展开剩余」或「收起」后，焦点同样落在新出现的那个按钮上。
  After expanding or collapsing a workspace's session list in the sidebar, focus likewise moves
  to the button that replaces the one you pressed.

- 会话信息栏的标签支持鼠标中键关闭，和桌面浏览器的标签一致；中键不会先切换到该标签，
  也不会触发自动滚动。
  Tabs in the session info panel can be closed with the middle mouse button, matching desktop
  browsers; the middle click neither switches to the tab nor starts autoscroll.

- 侧栏会话分组点「展开剩余」或「收起」后，焦点落在新出现的那个按钮上，不再掉到页面。
  After expanding or collapsing a session group in the sidebar, focus moves to the button that
  replaces the one you pressed.

- 设置 → 模型供应商的「接口格式」分段控件支持 ← / → 与 Home / End 切换，只有当前格式
  留在 Tab 顺序里。
  The provider-format tabs in Settings → Model providers now switch with ← / → and Home / End,
  and only the current format stays in the Tab order.

- 权限 / 计划模式菜单打开时聚焦当前权限模式，直接按 Enter 不会换成列表第一项；选择当前项
  不再重复写入设置。
  The permission and plan menu focuses the current permission mode when opened, so pressing
  Enter no longer switches to the first mode; choosing the current mode no longer writes the
  setting again.

- 输入框的模型选择器打开时聚焦当前模型，直接按 Enter 不会换成列表第一项。
  The composer's model picker focuses the current model when opened, so pressing Enter no
  longer switches to the first model in the list.

- 会话操作菜单执行置顶、复制、导出等操作后，焦点回到「会话操作」按钮；重命名按 Enter / Esc
  结束后焦点回到会话行，点到别处保存时不抢焦点。
  After pinning, copying, exporting, or other actions in the session menu, focus returns to the
  actions button; finishing a rename with Enter or Esc returns focus to the session row, while
  clicking elsewhere saves without moving focus back.

- 运行时间线的步骤结束原因改为可读说明（正常结束 / 继续调用工具 / 达到长度上限等），
  不再直接显示 `stop`、`tool_calls` 这类原始枚举值。
  Step finish reasons in the run timeline are now explained in plain language instead of
  showing raw enum values such as `stop` or `tool_calls`.

- 目标判定记录、运行时间线和 Agents 列表里的模型改为显示设置中配置的供应商与模型名称，
  配置缺失时退回原始 id，不再直接露出 `providerId · modelId`。
  Models in goal evaluations, the run timeline, and the agents list now show the provider and
  model names configured in Settings, falling back to raw ids when the configuration is missing.

- 会话信息栏的标签支持 ← / → 与 Home / End 切换并直接选中；非当前标签和它的关闭按钮不再占
  Tab 顺序，关闭标签后焦点落到新选中的标签，关掉最后一个回到首页。
  Side panel tabs now switch and activate with ← / → and Home / End; only the current tab and
  its close button stay in the Tab order, and closing a tab moves focus to the newly selected
  tab (Home when the last tab closes).

- 会话要点的编辑框打开后自动聚焦并把光标放到末尾，`⌘Enter` / `Ctrl+Enter` 保存、Esc 取消，
  结束后焦点回到「编辑」按钮。
  The session brief editor now focuses automatically with the caret at the end, saves with
  ⌘Enter / Ctrl+Enter, cancels with Escape, and returns focus to the Edit button.

- Agent 选择器打开时高亮当前使用的 Agent 或团队，直接按 Enter 不会换成列表第一项。
  The agent picker highlights the current agent or team when opened, so pressing Enter no
  longer switches to the first item by accident.

- 关闭工作空间菜单、分支菜单、新建分支对话框、对话内查找，或暂停 / 继续目标之后，焦点回到
  输入框；点外面关闭时不抢焦点。
  Closing the workspace or branch menu, the new-branch dialog, in-conversation find, or
  pausing/resuming a goal returns focus to the composer; dismissing by clicking elsewhere
  leaves focus alone.

- 关闭输入框上方的上下文用量浮层后，焦点回到输入框；Agent 选择器用键盘上下移动时，高亮项
  会自动滚入可视范围，点外面关闭后下次打开回到完整列表，不再沿用上次的搜索词。
  Closing the context usage popover returns focus to the composer. The agent picker keeps the
  highlighted row in view when navigating with the keyboard, and reopening it after an
  outside click starts from the full list instead of the last search.

- 关闭输入框工具栏的 Agent、权限 / 计划与模型菜单后，焦点回到输入框，可以接着打字；点菜单
  外面关闭时不抢焦点。`/` 指令或 `@` 候选打开时，⌘⇧P / Ctrl+Shift+P 仍可切换计划模式。
  Closing the agent, permission/plan or model menu in the composer toolbar now returns focus to
  the input so typing can continue; dismissing a menu by clicking elsewhere leaves focus alone.
  The plan-mode shortcut (⌘⇧P / Ctrl+Shift+P) also works while the `/` command or `@` mention
  list is open.

- 会话操作菜单里的「删除」改为「归档」：确认框说明会话可以在设置 → 已归档的对话里恢复，
  不再使用危险操作的红色样式，避免把可恢复的归档当成永久删除。侧栏、搜索结果与已归档列表里
  被截断的会话标题，悬停可以看到完整标题。
  The session menu now says "Archive" instead of "Delete": the confirmation explains that the
  session can be restored in Settings → Archived conversations and no longer uses the red
  danger styling, so a reversible archive is not mistaken for permanent deletion. Truncated
  session titles in the sidebar, search results and the archived list show their full text on
  hover.

- 用鼠标点发送或停止后，焦点会回到输入框，接着打字不用再点一下；用键盘浏览 `/` 指令、`@` 候选
  与搜索会话的结果时，当前项会自动滚入可视范围。
  After clicking send or stop, focus returns to the composer so typing can continue immediately.
  When browsing `/` commands, `@` mentions or session search results with the keyboard, the
  active item now scrolls into view.

- 输入框的权限模式与计划模式合成一个下拉：触发按钮显示当前权限，计划模式开启时追加「· 计划」；
  点开后上半部分选权限，下半部分切换计划模式。工具栏从三个控件减为两个，`/plan`、快捷键和
  `/permissions` 的行为不变。
  The composer's permission and plan controls now share one dropdown: the trigger shows the
  current permission mode and appends "· Plan" while plan mode is on; the menu selects a
  permission mode above and toggles plan mode below. This reduces the toolbar from three
  controls to two, while `/plan`, its shortcut and `/permissions` behave as before.

- `/` 指令面板里的技能说明只显示一行，放不下时截断，悬停可看完整说明。
  Skill descriptions in the `/` command panel now occupy a single line and truncate when too
  long, with the full text on hover.

- 团队选择器每项注明主控 Agent，并改用模板的最新名称；模板改名后触发按钮不再停留在旧名称。
  The team picker lists each template's coordinator and uses its latest name, so the trigger no
  longer keeps an old name after a rename.

- 新对话页的 `@Agent` 候选跟随所选团队主控或 Agent 的委派名单，不再固定用默认 Agent；
  选团队时模板的委派覆盖一并生效。
  The new-session page now suggests @agent targets from the selected team's coordinator or the
  selected agent instead of always using the default agent; team delegation overrides apply.

- 团队模板归档前会确认，草稿有未保存修改时明确提示会丢失；当所有模板都已归档时，列表会引导
  切换到「已归档」而不是显示“没有匹配”。
  Archiving a team template now asks for confirmation and warns when the draft has unsaved
  changes. When every template is archived, the list points to the "Archived" filter instead
  of showing "no matches".

- 会话输入框的 Agent 选择器按内置在前、自定义在后排列，每项显示一行描述并支持搜索；当前 Agent
  归档后仍显示名称并在菜单中标记「已归档」，运行中禁用时提示「运行结束后可切换」。
  The session composer's agent picker lists built-in agents before custom ones, shows a description
  for each, and supports search. An archived current agent keeps its name and is marked "Archived";
  while running, the picker says you can switch after the run ends.

- 归档的团队模板也可以「复制为副本」：不必先取消归档，就能用当前内容另存为新的可编辑模板。
  Archived team templates can now be duplicated as-is, without unarchiving first.

### Fixed

- 输入框打磨：目标条改条件时，输入法组字中的 Enter 不再提前保存，失焦保存也不再抢回焦点；
  指令执行结果移到工具栏中间的空位，出现和消失不再顶动目标条与消息区；目标条错误行改用
  工具栏的字号。
  Composer polish: Enter used to confirm an IME composition no longer saves the goal
  condition early, and saving on blur no longer steals focus back. Command results moved into
  the toolbar's spare space so they no longer shift the goal bar or messages, and the goal
  bar's error line now uses the toolbar's type scale.

- 目标模式打磨：结束卡「查看目标」真正打开面板并展示最近一次目标的判定记录；活动时长超过
  1 小时改为 `Nh MMm`，不再与「1 分钟」的 `1:00` 混淆；暂停 / 结束的机器 detail 码改成可读
  文案；目标条在等待审批或提问时不再假装还在跑轮次，失败时给出提示；清除目标需确认；面板
  说明判定证据只来自应用内改动，`/goal status` 在只有历史目标时也能打开面板。
  Goal mode polish: the ended-card "View goal" button opens the panel with the latest goal's
  judgments; active time past one hour uses `Nh MMm` so it no longer looks like one minute;
  machine pause/end detail codes are localized; the goal bar distinguishes waiting for
  approval or answers from a running turn and surfaces action failures; clearing a goal asks
  for confirmation; the panel notes that evidence is in-app only; and `/goal status` opens
  the panel when only past goals remain.

- 中键关闭会话信息栏的后台标签时，不再把焦点从对话里抢到标签栏；只有关闭动作发生在面板
  内部时，焦点才跟随新选中的标签。
  Middle-clicking a background tab in the session info panel no longer pulls focus away from
  the conversation; focus only follows the newly selected tab when the close came from inside
  the panel.

- 输入法组字时的方向键、Enter 和 Esc 不再被输入框工具栏或查找条抢走：`/` 指令与 `@` 引用
  候选不会移动，查找不会跳转或关闭，试验面板不会发送。
  While an input method is composing, arrow keys, Enter, and Esc are no longer taken by the
  composer's command / mention panels or the find bar: candidates stay put, find does not jump
  or close, and the trial panel does not send.

- 用输入法打字时，按 Enter 确认候选词不再误触发提交：会话重命名、搜索对话、文件树的新建 /
  重命名、工作空间重命名和会话要点的 Esc / Ctrl+Enter 都会等组字结束再响应。
  Confirming an input-method candidate with Enter no longer triggers the surrounding action:
  session rename, conversation search, file-tree create/rename, workspace rename, and the brief
  editor's Esc / Ctrl+Enter all wait until composition ends.

- 对话里切换团队现在显示「已切换到团队 名称 v版本」的分隔提示，不再只显示主控 Agent 或
  完全看不出切换；开场时绑定的团队不算切换，离开团队仍由随后换 Agent 的提示说明。
  Switching teams in a conversation now shows a "Switched to team name vN" divider instead of
  only naming the coordinator agent or showing nothing. The team bound when the session starts
  is not treated as a switch, and leaving a team is still announced by the next agent divider.

- 新对话页记住的团队模板如果已被归档或删除，模板列表读回来后会自动清掉这个选择并回到默认
  Agent，不再在发送时静默失败。
  If a remembered team template on the new-session page has been archived or deleted, the page
  clears the selection once the template list loads and falls back to the default agent instead
  of failing silently when sending.

- 打开已归档的 Agent 时，编辑器顶部现在标出「已归档」，只读提示改为「取消归档后可以继续
  编辑与发布」，不再误显示「已发布」和内置 Agent 的只读说明。
  Opening an archived agent now marks it as "Archived" in the editor header, and the read-only
  note explains that unarchiving restores editing and publishing instead of showing "Published"
  and the built-in agent's read-only hint.

- 团队模板引用的成员 Agent 被归档后，编辑器仍然列出这一成员并标出「已归档或不可用」，可以
  取消勾选后保存，不再出现成员人数与勾选项对不上、也没法移除的情况。
  When a member agent referenced by a team template is archived, the editor still lists it with
  an "Archived or unavailable" badge, so it can be unchecked and saved. Previously the member
  count could exceed the visible checkboxes with no way to remove the archived member.

- 内置或已归档 Agent 的「版本历史」不再显示「恢复为草稿」按钮，与团队模板一致；旧版本仍可
  查看与对比。
  The "Restore as draft" action is now hidden in the version history of built-in or archived
  agents, matching team templates; old versions remain available for viewing and comparison.

- 从「⋯」菜单归档 Agent 前会先确认；有未保存的修改时明确提示会丢失，不再误点后直接归档。
  Archiving an agent from the "⋯" menu now asks for confirmation first and warns that unsaved
  changes will be lost, matching team templates.

## [0.1.7] - 2026-11-27

### Fixed

- macOS 下载包不再提示「已损坏」：默认对应用做 ad-hoc 签名（`CAIRN_MAC_SIGN_MODE=adhoc`），
  完整封存打包后的 Resources、helper 与嵌套 framework。此前只跳过签名，Electron 自带的
  linker 签名与打包内容不一致，Gatekeeper 直接判定损坏、用户无法放行。Developer ID 签名
  与公证仍是 stable 的前提（ADR-0049）。
  macOS builds no longer report "is damaged" after download: the app is ad-hoc signed by
  default (`CAIRN_MAC_SIGN_MODE=adhoc`), sealing packaged Resources, helpers and nested
  frameworks. Previously signing was skipped, leaving Electron's linker signature inconsistent
  with the packaged bundle, so Gatekeeper rejected it as damaged. Developer ID signing and
  notarization remain required for stable (ADR-0049).

### Changed

- 安装与发布说明如实标注 macOS beta 为「ad-hoc 签名（未公证）」，首次启动需在「系统设置 →
  隐私与安全性」中点「仍要打开」；发布流水线在两种签名模式下都校验 `codesign --verify`，
  beta 的 Developer ID 失败降级为 ad-hoc 而不是 unsigned。
  Install and release notes now describe the macOS beta as ad-hoc signed (not notarized),
  requiring approval in System Settings → Privacy & Security on first launch. The release
  pipeline verifies `codesign --verify` in both modes and falls back from Developer ID to
  ad-hoc (not unsigned) for beta.

## [0.1.6] - 2026-11-26

### Added

- 权限模式新增“完全访问”：不再询问，危险命令、敏感文件与沙箱不可用时的拦截也会跳过；计划模式仍然
  只读，沙箱档位与你手动添加的拒绝规则仍然生效。输入框、设置页与 Agent 权限都可以选择（ADR-0048）。
  Adds a Full access permission mode that never asks, including for dangerous commands, sensitive
  files and sandbox-unavailable cases. Plan mode stays read-only, the sandbox profile and your own
  deny rules still apply. Available from the composer, settings and agent permissions.

- 新增目标模式：`/goal <条件>` 创建目标，每轮结束后由独立判定者检查，未达成自动续轮，直到达成、
  判定不可能、预算耗尽或用户停止。输入框上方显示目标条，工作台新增目标面板，自动续轮显示为目标
  继续条，目标结束时显示结果卡（ADR-0047）。
  Adds goal mode: `/goal <condition>` starts a goal that an independent judge checks after each
  turn, auto-continuing until met, impossible, budget exhausted or stopped. A goal bar appears
  above the composer, a goal panel joins the workspace, auto-continuations render as a goal
  continuation row, and a result card marks the end (ADR-0047).

### Changed

- 内置技能由示例 `example` 换成 `grill-me`：逐个问题地追问，在写代码前把计划、设计或决策的风险
  问清楚；旧版对 `example` 的启用与固定偏好会被忽略。
  The built-in `example` skill is replaced by `grill-me`, which interviews the user one question
  at a time to stress-test a plan, design or decision before any code is written. Preferences
  saved for `example` are ignored.

## [0.1.5] - 2026-11-20

Beta 版本。Windows x64、macOS arm64/x64 与 Linux x64 的发布产物由发布流水线构建；未配置签名时 Windows/macOS 包标注为 unsigned。

### Added

- 右侧工作台新增后台任务面板：汇总当前会话的委派子 Agent、自动修复与后台命令，显示运行耗时；
  命令可展开输出并停止。工作台首页增加后台任务概览入口，随时间自动刷新。
- 安装并重启后弹窗展示本次版本的更新内容。

### Changed

- 启动明显加快：首屏只加载侧栏与新对话页，对话页、设置、活动、Agents、搜索与弹窗改为按需加载；
  首帧不再等设置读取，主进程的会话恢复挪到窗口创建之后并行执行，首屏重复请求合并，活动角标、
  技能与分支信息改到空闲时加载。暖启动窗口可见中位数 1435 ms → 750 ms，可输入 1280 ms → 887 ms。
- 首屏包体减小：语言包只加载当前语言、文件图标映射懒加载、首包去掉 zod 与协议 schema，
  生产主包 3.89 MB → 1.15 MB。
- 更新入口移到左栏 Cairn 标题行的图标：发现新版本显示下载图标，下载中显示进度环，完成后变成
  刷新图标，点击确认重启安装；设置的「更新」分类、关于页的更新信息与对话区的更新横幅移除。
- 工具活动组头只说最新一步在做什么并一律默认折叠，状态变化不再自动展开；待办进度开始一项才标
  进行中、完成立即标完成；`edit_file` 完成后显示增删行数；「本轮变更」超过 8 个文件时默认折叠。

### Fixed

- 失败提示、审批卡片这类整块内容出现时，对话区不再整块跳一下，改为逐帧缓动跟随到底部。
- 重试提示按秒倒数，不再一直停在「N 秒后重试」。
- 输入框在打开设置、活动中心等页面再回到对话时保留未发送的草稿与计划模式；新对话页按工作
  空间记住上次选的模型，并回到上次使用的工作空间。
- 摇树策略只作用于渲染进程，避免共享分块把宿主入口拉进主进程导致启动崩溃。

## [0.1.4] - 2026-11-19

Beta 版本。Windows x64、macOS arm64/x64 与 Linux x64 的发布产物由发布流水线构建；未配置签名时 Windows/macOS 包标注为 unsigned。

### Added

- 消息编辑重发与重新生成：编辑轮次开头的用户消息会从这条消息开始回退并用新内容重发；
  助手回复的轮次操作里可以重新生成这一轮。有后续轮次时先确认，工作区文件不会自动撤销
  （需要恢复文件仍用“撤销本轮”）。回退记为新事件 `conversation.rewound`，原始事件保留，
  模型历史与界面投影都跳过被丢弃的区间（ADR-0046）。
- 助手消息里的文件引用都可以点开右侧工作台：工具步骤里的路径、「本轮变更」的每一行，以及
  正文与行内代码里的文件名（裸文件名、`path:12`、常见扩展名都认）。带目录的按真实路径确认，
  只有文件名的在项目文件列表里取层级最浅的同名文件；有改动的文件直接显示 diff。
- 图片预览：png / jpg / gif / webp / avif / bmp / ico / svg 在右侧直接显示预览图；其他格式
  继续按文本高亮或二进制提示。
- 在会话里开启 PR 监视：创建 PR 后模型可以调用 `watch_pull_request`，征得同意后建立自动修复
  监视；活动中心可以逐条停止。
- 安装并重启后弹窗展示本次版本的更新内容：构建时从 `CHANGELOG.md` 抽取当前版本段落写入
  `build-info.json`，更新服务在安装前记录目标版本，启动后与当前版本一致时展示。

### Changed

- 执行过程改为状态图标与一句话组头：多步骤工具调用默认折叠，组头说明这一组做过什么与总耗时，
  运行中也保持折叠；失败、取消、等待审批时自动展开。文件路径带项目文件图标。
- 自动修复的设置入口与 `github.*` 渲染进程接口移除，令牌按 `GH_TOKEN` / `GITHUB_TOKEN` →
  旧版保存的凭据 → `gh auth token` 自动解析。
- 设置页的更新区域不再区分稳定版与 Beta，也不再显示通道选择；有更新时只保留一个「更新」按钮，
  点击后在后台下载，下载完成按钮变为「安装」。顶部更新提示条与安装前的重启确认保留。
- 回到底部按钮移到输入框正上方居中，提问、计划、记忆提案与任务进度等悬浮卡片出现时让位。

### Fixed

- 内容不足一屏时滚轮向上不再误解除贴底；内容缩回一屏以内时自动恢复贴底。
- 组头的失败 / 取消 / 等待审批语义修正；非零退出码只在它是这一组最后一步时才算失败。
- 工具步骤四栏对齐，技能这类没有动作词的步骤不再错位。

## [0.1.3] - 2026-11-19

Beta 版本。Windows x64、macOS arm64/x64 与 Linux x64 的发布产物由发布流水线构建；未配置签名时 Windows/macOS 包标注为 unsigned。

### Added

- 更新源支持公开仓库的 GitHub Releases：`CAIRN_UPDATE_URL` 写成
  `https://github.com/<owner>/<repo>` 时，客户端直接读取 release 资产，不需要额外存储、
  CDN 或令牌；beta 通道能检测到后续版本并显示更新按钮。

### Changed

- beta 版本也创建为正式 GitHub Release，Releases 页面与仓库侧栏直接显示可下载版本，
  不再因为预发布标记而看起来没有发布。

## [0.1.2] - 2026-11-18

Beta 版本。Windows x64、macOS arm64/x64 与 Linux x64 的发布产物需通过发布流水线验证；未配置签名时 Windows/macOS 包将标注为 unsigned。

### Added

- 自动修复（M8-01～M8-05）：设置页新增「自动修复」，可保存 GitHub 令牌、按仓库与 PR 编号
  查看 CI 检查状态与失败日志；令牌只保存在本机凭据存储，读取失败按 `github.*` 错误码提示
  （`docs/plan/auto-fix.md`）。
- 监视 PR：CI 失败、合并冲突或出现新的行内评审意见时，在独立的 worktree 里自动开启无人值守
  的修复会话；同一提交只修一次，冲突时先合并 base 分支，评审意见按评论 id 判断新旧。
- 受控提交与推送：修复会话用 `git_commit` / `git_push` 提交并推送到 PR 的 head 分支，只推该
  分支，拒绝强制推送、改写历史与 fork 分支；推送后回检，检查通过时标记并通知，次数用尽则停止
  监视（ADR-0045）。可选的在 PR 上回复评论（`pr_comment`）暂未接入。
- 活动中心新增「自动修复」分区：列出排队、修复中、已推送、检查通过或放弃的任务，并可跳到对应
  会话；「暂停全部」会立即停止排队中的任务并中止正在运行的修复，恢复后同一份失败可以重新尝试。

## [0.1.1] - 2026-11-18

Beta 版本。Windows x64、macOS arm64/x64 与 Linux x64 的发布产物需通过发布流水线验证；未配置签名时 Windows/macOS 包将标注为 unsigned。

### Added

- 工具步骤归组显示：一条助手消息中的工具调用自动归组，减少长回复视觉噪音；
  支持自动开合（执行中/异常时展开，正常结束后收起）并支持用户手动控制偏好。
- 用户提问：模型需要你在方案中选择或补充信息时，调用 `ask_user` 在输入框上方浮出选项卡片，
  多个问题逐题显示、可返回上一题、可随时取消，支持多选、自定义回答，并标出推荐项；回答后
  这一轮继续执行（ADR-0044）。
- Agents 管理页：从侧栏进入，列表可搜索与筛选，支持从空白创建或复制编程助手、
  编辑并保存草稿、查看版本与对比、恢复旧版本、预览生效配置；分区导航标出未保存、
  警告与错误。委派分区可以选择可委派的 Agent 与深度、并发、预算、工作区方式。
- Agent 试运行：用未发布的草稿开一次隐藏会话，默认只读，可切换到 Agent 自身的权限
  （会重启）；面板里能发送输入、停止、处理审批、查看与清除试运行历史。
- 输入框支持 `/` 指令面板、`/技能名` 与 `@Agent`、`@` 文件引用与拖入文件；
  指令、网址与代码片段高亮，消息里的路径可点击定位（#149、#155、#156、#158、#163）。
- 补全内置 `/` 指令：`/help` 查看全部指令与快捷键，`/agent`、`/permissions`、`/context`、
  `/status`、`/stop`、`/clear`、`/rename`、`/search`、`/memory`、`/delegation`、`/mcp`、
  `/skills`、`/providers` 直接完成对应操作。
- 文件树使用 Material 图标，文件标签可以直接预览（#159、#160）。
- 重做「添加供应商」弹窗，按接口格式选择服务（#162）。
- 运行中也能继续发送：消息直接出现在对话里，作为引导注入当前轮、在下次模型调用前生效，
  不打断正在执行的工具，也不会另起一轮；停止按钮保留。
- M5 发布硬化：应用身份、单实例、构建信息与关于页（M5-01）。
- 代码签名与发布流水线：PFX/Azure 签名、RFC 3161 时间戳、`signtool` 与
  Authenticode 双重校验、`latest.yml`/`beta.yml`、`SHA256SUMS`、依赖清单、
  构建来源证明与公开下载复验（M5-08）。
- 发布运行手册：证书轮换、更新源配置、dry-run、紧急撤包与恢复步骤
  （`docs/dev/release.md`）。
- 首次运行欢迎说明、专有 beta 许可、隐私说明与安装/故障排查文档；关于页补齐隐私、
  GPL 源码获取方式、诊断包与第三方许可入口（M5-09）。
- 发布验收：已打包应用全流程 e2e（首次运行、沙箱命令、无 Git 检查点、更新检查、许可、
  诊断包与重启恢复），以及真实 NSIS 安装/卸载/重装恢复与中文长路径验收
  （`pnpm e2e:packaged`、`pnpm acceptance:installed`），验收记录见
  `docs/plan/m5-report.md`（M5-10）。
- 跨平台支持：macOS arm64/x64 的 DMG 与 ZIP 打包、Developer ID 签名/公证校验与菜单适配；
  Linux 的 AppImage/deb、桌面项与校验和；无密钥环时明确拒绝保存凭据并说明原因；非 Windows
  平台在界面与事件里标注“未沙箱化”（ADR-0034、ADR-0040～0042）。
- 三平台 CI 与发布流水线：Windows/Ubuntu/macOS 的构建、打包校验与冒烟，DCO 校验，
  `prepare → build-* → assemble → publish` 与按平台的 `latest*.yml`、校验和、发布说明
  （ADR-0043）。
- 开源材料：MIT 许可证、CONTRIBUTING（DCO）、CODE_OF_CONDUCT、SECURITY、Issue/PR 模板与
  英文 README（M6-06）。
- 会话内 Agent 选择器：在输入框左下切换已发布 Agent，运行中禁用，支持搜索与快捷键
  （M6-08）。
- 记忆：Agent 可以跨会话记住项目约定与偏好，条目按本会话 / 本项目 / 所有项目严格隔离，
  只有确认过的内容会注入之后的对话；Agent 通过 `remember` 工具提议，浮出卡片由你确认或忽略，
  设置里可以允许自动记忆（默认关闭，M7-01～M7-03）。
- 记忆管理：设置页新增“记忆”分类，按范围分组、可搜索、就地编辑与删除，并显示状态与来源；
  会话信息面板新增“记忆”标签，只显示本会话、本项目与全局的条目，删除前确认（M7-04）。
- 记忆的隐私与删除：诊断包不含记忆正文（即使开启“包含会话正文”也只记录长度）；删除会话或
  项目时一并删除其记忆；隐私说明补充记忆条目（M7-05）。
- 审查循环：Agent 可以用 `review_loop` 让只读的 maker 起草、checker 审查，未通过时把意见
  带回 maker 再来一轮（最多 10 轮）；会话里显示每轮判定与最终结局（通过、轮次用尽、失败、
  已停止、触及限额），子运行仍只读并沿用委派限额（M7-07）。
- 流水线：Agent 可以用 `run_pipeline` 按依赖关系执行固定阶段，无依赖的阶段并发；某阶段失败
  后停止后续阶段并汇总原因，已完成阶段的结果保留；对话里显示阶段进度与跳过项（M7-08）。
- 团队模板：把常用的协作方式保存成模板（`delegate` / `review-loop` / `pipeline`），模板与 Agent
  一样有草稿、版本与发布，发布前先校验主控能否委派、成员与阶段引用是否完整（M7-06、M7-09）。
- 团队模板试运行：用模板草稿开一次隐藏会话，以主控 Agent 的草稿运行，模板的委派覆盖与协作
  说明并入这一轮；默认只读，可切换到主控自身的权限。试运行不出现在会话列表与用量统计里，
  发布后历史仍保留、可整体清理；模板改过草稿后，旧试运行记录的草稿哈希不再与新的一轮相同
  （M7-09）。

### Changed

- 模型供应商设置改为单栏：拉取的模型列表持久保存，与已配置模型合并显示并逐项启用；连接测试只测试已启用模型，低频设置按需展开（#201）。
- 三栏布局重构：去掉图标栏，左栏可拖宽、可收起，会话详情收进右侧工作台，侧栏入口精简
  （#150、#153、#154）。
- 输入框不再常驻「计划」开关，改为 `/plan` 指令与快捷键（#157）。
- 主题精简为跟随系统 / 浅色 / 深色（#153）。
- 待批准计划的操作（批准执行、重新规划、取消）改为浮在输入框上方的操作条，和提问卡片同一位置；
  取消只关闭这份计划，不执行也不开启新一轮，计划卡片标记为“已取消”。
- 聊天区状态显示优化：发送后不再留白，改为在消息末尾显示旋转的品牌图形与当前阶段（运行中 /
  思考中 / 正在调用工具 / 正在停止 / 等待审批），一旦开始输出或进入工具时间线就消失；工具调用
  步骤状态改用品牌图形（执行中旋转 / 成功绿色 / 失败红色），移除 ✓/✕ 与竖线，参数摘要不再显示
  原始 JSON，技能加载只显示技能名；计划进度的进行中与完成节点也改用品牌图形；去掉轮次之间的检查点分隔线。

### Fixed

- 修复提权宿主下沙箱子进程无法启动（`0xC0000142`）（#152）。
- 打包产物补齐 `electron-updater` 所需的 `resources/app-update.yml`，修复安装版下载更新时
  `ENOENT` 失败；`package:verify` 会校验该文件为 generic + HTTPS（M5-10）。

## [0.1.0] - 2026-11-10

首个公开 beta。Windows x64，按用户安装。

### Added

- 本地优先的桌面 Agent：会话、项目、文件改动、检查点与撤销。
- 模型供应商配置、凭据加密保存、权限规则与审批。
- 技能、MCP 服务、自定义 Agent、委派与隔离工作区。
- 活动中心、后台命令、运行检查器与脱敏诊断包。
- 中英文界面、四套内置主题与跟随系统。

### Changed

- 应用版本统一由根 `package.json` 提供，构建时写入版本、通道与提交信息。

### Security

- 单实例锁在打开数据库之前获取，避免两个实例同时写入。
- 诊断包导出前统一脱敏用户目录、API Key 与令牌。

[Unreleased]: https://github.com/960602906/Cairn/compare/v0.2.9...HEAD
[0.2.9]: https://github.com/960602906/Cairn/releases/tag/v0.2.9
[0.2.8]: https://github.com/960602906/Cairn/releases/tag/v0.2.8
[0.2.7]: https://github.com/960602906/Cairn/releases/tag/v0.2.7
[0.2.6]: https://github.com/960602906/Cairn/releases/tag/v0.2.6
[0.2.5]: https://github.com/960602906/Cairn/releases/tag/v0.2.5
[0.2.4]: https://github.com/960602906/Cairn/releases/tag/v0.2.4
[0.2.3]: https://github.com/960602906/Cairn/releases/tag/v0.2.3
[0.2.2]: https://github.com/960602906/Cairn/releases/tag/v0.2.2
[0.2.1]: https://github.com/960602906/Cairn/releases/tag/v0.2.1
[0.2.0]: https://github.com/960602906/Cairn/releases/tag/v0.2.0
[0.1.18]: https://github.com/960602906/Cairn/releases/tag/v0.1.18
[0.1.17]: https://github.com/960602906/Cairn/releases/tag/v0.1.17
[0.1.16]: https://github.com/960602906/Cairn/releases/tag/v0.1.16
[0.1.15]: https://github.com/960602906/Cairn/releases/tag/v0.1.15
[0.1.14]: https://github.com/960602906/Cairn/releases/tag/v0.1.14
[0.1.13]: https://github.com/960602906/Cairn/releases/tag/v0.1.13
[0.1.12]: https://github.com/960602906/Cairn/releases/tag/v0.1.12
[0.1.11]: https://github.com/960602906/Cairn/releases/tag/v0.1.11
[0.1.10]: https://github.com/960602906/Cairn/releases/tag/v0.1.10
[0.1.9]: https://github.com/960602906/Cairn/releases/tag/v0.1.9
[0.1.8]: https://github.com/960602906/Cairn/releases/tag/v0.1.8
[0.1.7]: https://github.com/960602906/Cairn/releases/tag/v0.1.7
[0.1.6]: https://github.com/960602906/Cairn/releases/tag/v0.1.6
[0.1.2]: https://github.com/960602906/Cairn/releases/tag/v0.1.2
[0.1.1]: https://github.com/960602906/Cairn/releases/tag/v0.1.1
[0.1.0]: https://github.com/960602906/Cairn/releases/tag/v0.1.0
