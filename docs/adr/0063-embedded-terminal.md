# ADR-0063 内嵌终端：右侧工作台的 PTY 终端

- 状态：已接受（协议、主进程、渲染面板、打包校验与 macOS 验证已完成；Windows/Linux CI 验证待完成）
- 日期：2026-12-08
- 相关文档：[内嵌终端预研结果](../plan/embedded-terminal-spike.md)
- 相关决策：[ADR-0058](0058-open-in-external-terminal.md)（外部终端；已被本 ADR 取代并移除）、
  [ADR-0012](0012-windows-command-execution.md)（Agent Shell 选择，与本终端独立）、
  [ADR-0034](0034-windows-command-sandbox.md) / [ADR-0054](0054-linux-command-sandbox.md) /
  [ADR-0055](0055-macos-command-sandbox.md)（命令沙箱边界，不适用于本终端）、
  [ADR-0024](0024-conversation-first-visual-style.md)（视觉风格）
- 实现：`packages/protocol/src/embedded-terminal.ts`、
  `apps/desktop/src/main/services/terminal-service.ts`、
  `apps/desktop/src/main/services/renderer-gateway.ts`、`apps/desktop/src/main/startup.ts`、
  `apps/desktop/src/renderer/TerminalPanel.tsx`、`apps/desktop/src/renderer/SessionPanels.tsx`、
  `apps/desktop/src/renderer/SessionHome.tsx`、`apps/desktop/electron-builder.yml`、
  `apps/desktop/scripts/verify-package.mjs`

## 背景

ADR-0058 先提供了「在外部终端中打开」，作为零原生依赖的过渡方案；该入口、设置与启动器已随本
ADR 移除。在会话进行中，用户需要运行的检查命令、开发服务器与 Git 操作都在工作区里；跳到系统
终端会丢失上下文，也无法和会话、文件树、改动审阅并排查看。

仓库目前没有 PTY 或终端模拟器依赖，只有用于展示 Agent 命令输出的只读 `TerminalCard`。本 ADR
定义一个真正的内嵌交互终端：用户自己输入命令，不是 Agent 工具，也不是会话事件的一部分。

## 决定

### 1. 形态与入口

- 右侧工作台新增 `terminal` 标签，和文件、产物、Git、后台任务一样出现在「+」菜单里。
  首页的「终端」卡片改为打开这个内嵌标签。ADR-0058 的外部终端首页入口、文件树/工作空间菜单与
  设置页终端选择全部移除，不再保留外部终端启动器。
- 每个窗口内每个会话最多一个终端（第一期）。标签切换、侧栏收起、切换会话都不结束进程；只有关闭标签、
  显式「结束终端」、窗口销毁或应用退出才结束。
- 切换回会话或重新打开面板时，通过 `terminal.open` 重连已有 PTY，并回放最近 256 KiB 输出。
  应用重启不恢复终端，也不持久化滚动缓冲。
- 多终端标签、分屏和终端标题留待后续扩展；协议从一开始就按 `terminalId` 设计，避免以后改接口。

### 2. 权限与安全边界

- **用户自有终端。** 主进程以当前用户身份启动登录 Shell。不经过命令沙箱、不产生会话事件、
  不进入模型上下文、不触发审批，也不受 Agent 权限模式影响。
- 初始工作目录只能是当前会话的项目根目录，经 `FileService.resolveTarget` 校验；之后用户
  `cd` 到任何位置都属于用户自己的操作。
- 界面持续显示「用户终端 · 未沙箱化」，不得暗示它受命令沙箱保护。
- 环境变量继承应用进程，但剥离 Electron 与 Cairn 内部变量（`ELECTRON_*`、`CAIRN_*`、
  `NODE_OPTIONS`），补充 `TERM=xterm-256color`、`COLORTERM=truecolor`、
  `TERM_PROGRAM=Cairn`。`PATH` 使用启动时登录 Shell 合并后的结果
  （`apps/desktop/src/main/login-shell-path.ts`）。
- Shell 选择：Unix 用 `$SHELL`（必须是存在的绝对路径），否则依次回退 `/bin/zsh`、
  `/bin/bash`、`/bin/sh`；Windows 依次尝试 `pwsh.exe`、`powershell.exe`、`cmd.exe`。
  以交互模式启动，不额外追加 `-l`（登录 PATH 已在应用启动时补齐）。第一期不新增设置项，
  与 `Settings.shell` 保持独立。

### 3. PTY 与依赖

- 采用 `node-pty@1.1.0`（MIT，Node-API）与 `@xterm/xterm@6`（MIT）、
  `@xterm/addon-fit`（MIT）。
- 可行性依据：`node-pty@1.1.0` 自带 `darwin-arm64`、`darwin-x64`、`win32-x64`、
  `win32-arm64` 预编译；Linux 没有预编译，需要在 Linux CI 上用 node-gyp 构建
  （`build-essential`、`python3`）。Node-API 预编译跨 Electron ABI，但仍须三平台冒烟验证。
- **macOS 预研结论（2026-12-08）**：Node 22 / Node 24 / Electron 45.2.1 均加载 darwin-arm64
  预编译，TTY、resize 与退出码通过。但 npm tarball 把 `prebuilds/*/spawn-helper` 打成 `0644`，
  不补执行位会报 `posix_spawnp failed.`；安装或打包阶段必须 chmod `0755`，并由
  `verify-package` 检查。详见[预研结果](../plan/embedded-terminal-spike.md)。
- 如果 Electron 45 下预编译不可用，允许改用按平台拆包预编译的 MIT 替代实现
  （如 `@lydell/node-pty`），或在打包阶段用 `@electron/rebuild` 重建；不得引入 GPL/未知
  许可证的依赖。任何平台无法在发布包中加载 PTY 时，功能必须显示为不可用并给出原因，
  不得静默降级成管道或假终端。
- 打包要求：`electron-builder.yml` 的 `asarUnpack` 增加 `node_modules/node-pty/**/*`；
  `pnpm-workspace.yaml` 的 `onlyBuiltDependencies` 增加 `node-pty`；打包 staging 的
  `npm ci` 保留安装脚本，并在安装后补 `spawn-helper` 执行位；`verify-package.mjs` 检查
  `.node`、`spawn-helper` 及其执行位；`check-licenses` 与第三方声明自动覆盖新依赖。

### 4. 协议与主进程

新增 `packages/protocol/src/embedded-terminal.ts`，并在 `renderer-main` 合约中注册请求与事件：

- `terminal.info` → `{ available, reason?, shell? }`：PTY 加载失败时 `available=false`。
- `terminal.open { sessionId, cols, rows }` →
  `{ terminalId, shell, cwd, reattached, snapshot }`。
- `terminal.write { terminalId, data }`：单次不超过 64 KiB。
- `terminal.resize { terminalId, cols, rows }`：`cols`/`rows` 限制在 2～500。
- `terminal.close { terminalId }`。
- 事件 `terminal.data { terminalId, data }`、`terminal.exit { terminalId, exitCode, signal? }`。

这些事件只走 renderer-main RPC，不写入会话事件日志，也不进入 `packages/protocol/src/events.ts`
的持久化事件表。渲染端不从事件重建会话视图。调用方应先订阅 `terminal.data` / `terminal.exit`，
再调用 `terminal.open`；主进程延迟约一帧推送首批输出，避免响应与事件顺序倒置。

主进程 `terminal-service.ts` 负责：

- `Map<terminalId, PTY>` 与每个终端的 256 KiB 环形回放缓冲；
- 相邻输出按约 16 ms / 64 KiB 合并推送；未发送数据超过约 1 MiB 时暂停 PTY，回落后恢复；
- 退出时广播 `terminal.exit` 并保留快照，直到显式关闭或应用退出；
- 所有权绑定：`terminalId` 只允许创建它的 gateway 连接读写；其他窗口不可写、不可关闭；
  连接销毁（窗口刷新或崩溃）时结束其 PTY；
- 全应用最多 8 个终端；`before-quit` 统一结束，接入 `startup.ts` 现有 shutdown 顺序；
  会话删除或项目移除时释放对应终端。

### 5. 渲染进程

- `TerminalPanel.tsx` 懒加载 xterm，主题复用 `--term-*` 深色令牌与 JetBrains Mono，
  `scrollback: 5000`。
- 首次激活时 `terminal.open`；标签切换保持组件挂载（隐藏容器），不重建 PTY；重新挂载时
  用 `snapshot` 回放。
- `FitAddon` 监听容器尺寸，约 100 ms 防抖后发送 `terminal.resize`；`onData` 直接发送
  `terminal.write`。
- 键盘：macOS 用 Cmd+C / Cmd+V 复制粘贴，Ctrl+C 发送 SIGINT；Windows/Linux 用
  Ctrl+Shift+C / Ctrl+Shift+V 复制粘贴，Ctrl+C 发送 SIGINT。
- 面板头显示 Shell 名、工作目录、「用户终端 · 未沙箱化」、重启、清屏和关闭。
- 无障碍：面板有明确名称；终端内容不放进 live region（避免逐字播报），只在退出时用
  `role="status"` 提示退出码。

### 6. 失败与降级

- PTY 不可用：`terminal.info.available=false`，右侧入口显示原因，不显示空终端。
- 写入或调整大小失败：关闭该终端并提示，不自动重启，避免用户误以为命令仍在运行。
- 渲染进程重载：按所有权规则结束终端；应用重启不恢复。

## 备选方案

- **只用 `child_process` 管道**：没有 TTY，颜色、进度条、全屏程序、Ctrl+C 与交互提示都不可靠，
  不满足「终端」的基本预期。
- **保留外部终端作为补充**：零原生依赖，但会话内检查命令要跳出应用，流程割裂；本 ADR 选择
  移除该入口，所有终端操作集中到内嵌面板。
- **VS Code 式底部抽屉**：与 Cairn 现有的右侧工作台信息架构冲突，且窄窗口下挤压对话。
- **终端内容持久化到 SQLite**：滚动缓冲可能包含敏感命令与输出，第一期不做；重启不恢复。
- **自研 PTY 层**：跨平台 ConPTY / forkpty 维护成本高，直接采用成熟的 MIT 实现。

## 后果

- 新增原生依赖，三平台打包、签名、许可证与冒烟成本上升；Linux CI 需要编译工具链。
- 主进程新增一条高吞吐 RPC 通道，需要限流、背压与所有权校验，避免输出风暴拖垮窗口。
- 右侧工作台新增一个可添加标签；`SessionHome` 的「终端」入口行为改变，文案与 CHANGELOG
  需要同步更新。
- 安全边界必须持续保持：终端不进入会话事件、不进入模型上下文、不受 Agent 权限影响；
  README 与设置页不得暗示终端受沙箱保护。

## 实施

1. 预研 spike：Electron 45 + `node-pty@1.1.0` 在 macOS（arm64/x64）、Windows x64、Linux x64
   验证加载、echo、resize、ConPTY 与退出，确认预编译或重建路径。macOS arm64 已完成
   （Node 22 / Node 24 / Electron 45）；Windows 与 Linux 待 CI 运行
   [`spikes/terminal`](../../spikes/terminal/README.md)。
2. 协议与主进程服务：`embedded-terminal.ts`、`terminal-service.ts`、gateway 请求/事件、
   startup 注入与 shutdown，补齐生命周期、所有权、背压、环境清理单测。
3. 渲染进程：`TerminalPanel.tsx`、面板注册、首页入口切换、键盘与无障碍。
4. 打包：`asarUnpack`、`onlyBuiltDependencies`、`verify-package`、`check-licenses`，三平台
   packaged smoke。
5. e2e 与文档：打开 → 执行命令 → 切标签 → 重连 → 关闭；更新 CHANGELOG 与入口文案。

## 验收

- 三平台打包应用能打开内嵌终端、执行交互命令、调整大小、切标签保持运行、关闭后结束进程。
- 窗口销毁或应用退出后没有残留 Shell 子进程。
- 终端输出不出现在会话事件、模型上下文或数据库中。
- 其他窗口无法读写或关闭不属于自己的终端。
- PTY 不可用时入口显示明确原因，不出现假终端或静默管道降级。
