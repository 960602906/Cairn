# Cairn Privacy Notice / Cairn 隐私说明

Version 2026-11-17 · Applies to Cairn 0.1.0 beta
版本 2026-11-17 · 适用于 Cairn 0.1.0 beta

Cairn is a local-first application. It has no accounts, no cloud sync and no telemetry.
This notice explains what stays on your computer, what is sent to services you configure,
and what happens when you install, update or uninstall Cairn.

Cairn 是本地优先的应用，没有账号、云同步或遥测。本说明解释哪些内容留在本机、哪些内容
会发送给你配置的服务，以及安装、更新和卸载时会发生什么。

## 1. Accounts and telemetry / 账号与遥测

Cairn does not require registration or sign-in. It does not collect usage statistics,
crash reports, device identifiers or advertising identifiers, and does not upload content
automatically in the background.

Cairn 不要求注册或登录，不收集使用统计、崩溃报告、设备标识或广告标识，也不会在后台
自动上传内容。

## 2. Data stored locally / 本机数据

Cairn stores project records, sessions, settings, checkpoints, logs, installed skills,
memory entries the agent proposes or saves, and local caches in the application data folder. On Windows the default is `%APPDATA%\Cairn`
(`Cairn-dev` for development builds). Project files remain in the folders you choose.

Cairn 在应用数据目录保存项目记录、会话、设置、检查点、日志、已安装技能、Agent 提议或
保存的记忆条目与本地缓存。
Windows 默认位置是 `%APPDATA%\Cairn`（开发版为 `Cairn-dev`）。项目文件仍留在你选择的
目录中。

Uninstalling Cairn does not delete the application data folder. To remove all local data,
quit Cairn and delete that folder manually. Export or back up anything you want to keep
first.

卸载 Cairn 不会删除应用数据目录。要删除全部本地数据，请先退出 Cairn，再手动删除该
目录；删除前请先导出或备份需要保留的内容。

## 3. Model requests / 模型请求

When you send a message or run a task, the context selected for that turn is sent to the
model provider you configured. The provider processes that content under its own privacy
policy and terms. Cairn does not proxy model traffic through a Cairn-operated service and
cannot control what a third-party provider retains.

当你发送消息或运行任务时，该轮选定的上下文会发送给你配置的模型提供方。提供方按其自身
隐私政策与条款处理这些内容。Cairn 不通过自营服务代理模型流量，也无法控制第三方提供方
保留哪些内容。

## 4. API keys and credentials / API Key 与凭据

API keys, MCP tokens and similar secrets are stored in local app data. When OS credential
protection (`safeStorage`) is available they use it; otherwise they stay in the app data
folder with ordinary local file permissions (ADR-0051). They are not written to project
files, logs or update metadata, and are never uploaded to Cairn.

API Key、MCP 令牌等凭据保存在本机应用数据目录：有系统凭据保护（`safeStorage`）时会使用它，
否则只靠本机文件权限（ADR-0051）。不写入项目文件、日志或更新元数据，也不会上传给 Cairn。

## 5. Update checks / 更新检查

Update checks contact a public, read-only static update source over HTTPS. Requests ask for
version manifests and installers and do not include project content, sessions, settings or
credentials. The update source may see standard network metadata such as your IP address.

更新检查通过 HTTPS 访问公开只读的静态更新源，请求版本清单与安装包，不包含项目内容、
会话、设置或凭据。更新源可能看到 IP 地址等常规网络元数据。

## 6. Skills and MCP / 技能与 MCP

Skill marketplace searches and MCP connections contact the services you choose. Those
requests are governed by the relevant service's privacy policy. Installed skills, MCP
configuration and credentials remain on your computer unless you remove them.

技能市场搜索和 MCP 连接会访问你选择的服务，相关请求受对应服务的隐私政策约束。已安装
技能、MCP 配置与凭据保存在本机，除非你主动删除。

Git commit author avatars default to local colored initials with no network requests. If you
explicitly turn on network avatars in Settings, Cairn requests avatar images from Gravatar
over HTTPS using the MD5 hash of the commit author's email address (ADR-0060).

Git 提交图中的作者头像默认使用本地着色的首字母，不发起任何联网请求。仅当你在设置中显式开启
联网头像时，Cairn 才会按提交作者邮箱的 MD5 哈希通过 HTTPS 向 Gravatar 请求头像图片（ADR-0060）。

## 7. Retention and deletion / 保留与删除

Local data remains until you delete it; deleting a session or project also deletes the
memory entries stored for it. Update installation creates a backup of the database, settings
and credential metadata before replacing files. Backups are kept
locally and follow the same deletion rules as other application data.

本地数据会一直保留，直到你主动删除；删除会话或项目时，为它保存的记忆条目一并删除。
安装更新前会备份数据库、设置与凭据元数据；备份
保存在本机，并适用与其他应用数据相同的删除规则。

## 8. Diagnostics bundle / 诊断包

Settings → About → “Export diagnostics…” creates a zip locally. It contains app and build
versions, sandbox capability checks, a redacted settings summary (providers keep only id,
kind and model names), MCP server names/transports/status without commands or environment
variables, the last 2 MB of main and host logs, one runtime sample, and storage counts. It
does not include conversation content, memory text, API keys, project files or file paths
with your user name; home directories are replaced with `~` and known secrets are redacted.
The bundle is never uploaded by Cairn. You decide whether to attach it to a GitHub issue.
Local crash dumps (`crashDumps`) are stored strictly on your device (`uploadToServer: false`);
diagnostics only list dump filenames, timestamps, and sizes—never raw memory dumps.

设置 → 关于 →「导出诊断信息…」会在本机生成 zip，包含应用与构建版本、沙箱能力检查、
脱敏后的设置摘要（供应商只保留 id、类型与模型名）、MCP 服务器名称 / 传输方式 / 状态
（不含命令与环境变量）、最近 2 MB 主进程与宿主日志、一次运行时采样、存储校验与更新摘要。不包含
会话内容、记忆正文、API Key、项目文件或带用户名的文件路径；主目录替换为 `~`，已知
密钥会脱敏。Cairn 不会上传诊断包，是否附到 GitHub issue 完全由你决定。本地崩溃转储仅落盘
不上传，诊断包只列出转储文件名、时间与大小，不含原始转储内容。

## 9. Changes and contact / 变更与联系

This notice is an engineering draft for the beta and must be reviewed by the project owner
and legal counsel before a stable release. Material changes will ship with a new version.
For privacy questions, use the distribution channel through which you received Cairn.

本说明是 beta 阶段的工程草案，正式发布前仍需项目负责人与法务确认。重要变更会随新版本
发布。隐私相关问题请通过你获取 Cairn 的分发渠道联系发布者。
