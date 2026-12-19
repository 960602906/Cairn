# 内嵌终端预研结果（ADR-0063）

- 日期：2026-12-08
- 脚本：[`spikes/terminal`](../../spikes/terminal/README.md)
- 目标：验证 `node-pty@1.1.0` 能否在 Electron 45 下加载、提供真实 TTY、处理 resize 与退出码，
  并确认三平台打包路径。

## 环境

| 运行时 | 版本 | Node-API | ABI |
|---|---|---|---|
| Node | 22.16.0 | 10 | 127 |
| Node | 24.22.3 | 10 | 137 |
| Electron | 45.2.1（内置 Node 24.22.1） | 10 | 150 |

平台：macOS arm64。依赖：`node-pty@1.1.0`（MIT，`node-addon-api`）。

## 结果

三个运行时全部通过：

| 运行时 | 加载预编译 | TTY | 80x24 → 100x40 | 退出码 7 |
|---|---|---|---|---|
| Node 22.16.0 | 是 | 是 | 是 | 是 |
| Node 24.22.3 | 是 | 是 | 是 | 是 |
| Electron 45.2.1 | 是 | 是 | 是 | 是 |

场景包含两部分：

1. **Node REPL PTY**：用 `ELECTRON_RUN_AS_NODE=1` 启动 `process.execPath -i`，Node 与 Electron
   下测同一段代码。确认 `process.stdout.isTTY === true`、resize 后尺寸更新、退出码准确。
2. **登录 Shell PTY**：macOS 用 `/bin/zsh`，`stty size` 确认 `80x24` 与 resize 后的 `100x40`。

结论：node-pty 的 Node-API 预编译在 Electron 45 的 ABI 下可以直接加载，不需要
`@electron/rebuild`，也不需要 Xcode 命令行工具（macOS 预编译路径）。

## 阻塞问题：macOS spawn-helper 没有执行位

`node-pty@1.1.0` 的 npm tarball 中：

```text
-rw-r--r--  package/prebuilds/darwin-arm64/spawn-helper
-rw-r--r--  package/prebuilds/darwin-x64/spawn-helper
```

npm 解包后仍是 `0644`，`pty.spawn()` 报 `Error: posix_spawnp failed.`。补 `chmod 0755` 后
立即通过。问题不在 Electron 或 Node-API，而在 node-pty 的发布产物。

正式接入必须在安装/打包阶段修正，并让 `verify-package` 检查 Unix 平台的执行位；不能要求用户
手动 chmod。候选做法：

- 打包脚本在 `npm ci --omit=dev` 后对 `node_modules/node-pty/prebuilds/*/spawn-helper` 补 0755；
- 或对 node-pty 做受控 patch，把 chmod 放进它的安装脚本；
- 或在 macOS 上强制从源码构建（需要 Xcode 命令行工具，不推荐）。

## 跨平台状态

- **macOS arm64**：已验证（Node 与 Electron）。
- **Windows x64**：tarball 带 `prebuilds/win32-x64`，Node-API 预期可加载；ConPTY 的 resize 与
  PowerShell 场景需要在 Windows CI/VM 上运行 `npm run electron` 验证。
- **Linux x64**：tarball **没有** Linux 预编译，`npm ci` 会执行 `node-gyp rebuild`。Ubuntu CI
  需要 `python3`、`make`、`g++`；构建出的 `.node` 走 Node-API，预期可在 Electron 45 加载，
  但仍需在 Linux CI 上跑同一脚本。
- **macOS x64**：tarball 带预编译，未在本机验证。

## 对 ADR-0063 的影响

- PTY 依赖路线可行，继续使用 `node-pty@1.1.0`。
- 打包清单新增：`asarUnpack` 包含 `node_modules/node-pty/**`；`verify-package` 检查
  `pty.node`、`spawn-helper` 及其执行位；Linux 打包机需要编译工具链。
- 预研第 1 步在 macOS 完成；Windows/Linux 仍需 CI 验证后才能把功能标为「已实施」。
