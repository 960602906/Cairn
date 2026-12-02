# ADR-0058 在外部终端中打开

- 状态：已接受（实施）
- 日期：2026-12-02
- 相关决策：ADR-0012（命令执行 Shell 选择）、ADR-0034（命令沙箱边界）
- 实现：`packages/protocol/src/terminal.ts`、`apps/desktop/src/main/services/terminal-launcher.ts`、
  `apps/desktop/src/main/services/file-service.ts`、`apps/desktop/src/main/services/settings-service.ts`、
  `apps/desktop/src/renderer/settings/GeneralSettings.tsx`、`apps/desktop/src/renderer/SessionHome.tsx`、
  `apps/desktop/src/renderer/WorkspaceList.tsx`、`apps/desktop/src/renderer/FileTreeBrowser.tsx`

## 背景

用户在会话进行中经常需要在工作区或某个子目录里运行交互式命令、检查 Git 状态或启动本地脚本。
此前 Cairn 只有用于展示 Agent 命令输出的只读卡片，没有拉起系统终端的入口；作为终端能力的第一步
（内嵌终端前的零原生依赖方案），需要先提供跨平台的「在外部终端中打开」。

## 决定

- **与 Agent Shell 偏好解耦。** `Settings.shell`（ADR-0012）只控制 Agent 后台执行命令时的 shell；
  外部终端配置独立保存在 `Settings.externalTerminal`（默认 `auto`，保存时省略）与
  `Settings.externalTerminalCommand`（仅在 `custom` 预设时生效）。
- **按平台提供预设并探测可用性。** 主进程 `settings.terminal` 返回 `auto` 的探测结果及当前平台的预设列表：
  - macOS：Terminal、iTerm2、Warp、Ghostty、kitty、Alacritty、WezTerm（通过 `/usr/bin/open -a` 拉起并校验退出码）；
  - Windows：Windows Terminal（优先）、PowerShell（pwsh / powershell）、Command Prompt、Alacritty、WezTerm；
  - Linux：GNOME Terminal、Konsole、kitty、Alacritty、WezTerm、Ghostty、Warp、xterm。
- **自定义命令不经由 shell 解析。** `custom` 预设将命令模板按引号拆分为 `[executable, ...args]` 直接
  `spawn`，支持 `{dir}` 占位符，且始终将目标目录作为 `cwd`，避免目录名包含空格或特殊字符时的命令注入。
- **复用文件服务的路径边界。** 通过 `fs.openTerminal` 复用 `FileService.resolveTarget` 的项目与软链校验；
  传入文件路径时自动取其所在父目录。
- **边界与隐私。** 外部终端完全归用户所有：不经过命令沙箱，不记入会话事件，不联网探测。
- **入口。** 右侧工作台首页（当前会话所属项目）、工作空间菜单、文件树条目菜单均提供「在终端中打开」；设置页「通用与外观」提供终端选择与自定义命令。
