# 内嵌终端预研（node-pty + Electron 45）

本目录不进入根 pnpm workspace，只用于 ADR-0063 的可复现预研。结论见
[`docs/plan/embedded-terminal-spike.md`](../../docs/plan/embedded-terminal-spike.md)。

## 准备

```sh
cd spikes/terminal
npm ci
```

`postinstall` 会修正 node-pty macOS 预编译包的 `spawn-helper` 执行位（见下方已知问题）。

## 脚本

| 脚本 | 内容 |
|---|---|
| `npm run node` | 当前 Node 运行时下启动 Node REPL 与登录 Shell 两个 PTY，验证 TTY、resize、退出码 |
| `npm run electron` | 在 Electron 45 下跑同一组场景 |
| `npm run all` | 依次执行上面两项 |

结果写到 `result-*.json`（已忽略，不提交）。每个场景都检查：

- PTY 能否加载（`posix_spawnp failed` 会直接暴露执行位问题）；
- `process.stdout.isTTY === true`；
- 初始尺寸 `80x24`，`resize(100, 40)` 后变为 `100x40`；
- `exit 7` 的退出码准确传回。

Windows 上登录 Shell 场景使用 `powershell.exe`，可用 `CAIRN_SPIKE_SHELL` 覆盖；Linux 上没有
node-pty 预编译包，`npm ci` 会走 node-gyp 构建，需要 `python3`、`make`、`g++`。

## 已知问题

`node-pty@1.1.0` 的 npm tarball 把 macOS 的 `prebuilds/*/spawn-helper` 打成 `0644`。直接
`pty.spawn` 会报：

```text
Error: posix_spawnp failed.
```

`src/fix-permissions.mjs` 在安装后补 `0755`，场景即可通过。正式接入时必须在打包流程中做同样
的修正，并让 `verify-package` 检查执行位；不能依赖用户手动 chmod。
