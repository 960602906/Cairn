# ADR-0055 macOS 命令沙箱：Seatbelt

- 状态：已接受（实施）
- 日期：2026-12-01
- 相关决策：ADR-0034（Windows 命令沙箱与跨平台语义）、ADR-0041（macOS 打包、签名与公证）、
  ADR-0049（macOS 默认 ad-hoc 签名）、ADR-0054（Linux 命令沙箱）
- 相关代码：`packages/shell/src/sandbox/seatbelt.ts`、`packages/shell/src/sandbox/probe.ts`、
  `packages/shell/src/sandbox/restricted.ts`

## 背景

ADR-0034 建立命令沙箱时只有 Windows 实现；M6-05 的跨平台语义把 macOS 标为“尚未提供”，命令按权限规则在沙箱外运行并标注“未沙箱化”。随着 macOS DMG/ZIP 分发（ADR-0041、ADR-0049）进入日常使用，macOS 用户执行 `run_command` / `start_command` 时缺少与 Windows 对等的写入与网络隔离边界。

macOS 上按用户安装、无需管理员权限、兼容 ad-hoc 签名 beta 与 Developer ID 签名的可选机制主要是系统内建 `/usr/bin/sandbox-exec`（Seatbelt SBPL）。App Sandbox 面向整个应用且要求签名 entitlements，会把宿主、Git 与外部开发工具链（Homebrew、nvm、rustup、Xcode Command Line Tools）一起锁死，不适合桌面编程 Agent 的命令级隔离。

## 决定

- **默认机制是系统内建 `/usr/bin/sandbox-exec`（`seatbelt`）。** 不引入额外原生二进制或内核扩展，直接为每条命令动态生成 SBPL（`(version 1)` + `(deny default)`）策略并以 `-p <profile>` 启动目标 shell。
- **文件系统：读取不限，写入按档位白名单放行。**
  - 允许读取（`(allow file-read*)`），保证系统框架、Xcode 工具链、Homebrew 与用户目录下的 Node/pnpm/Python/Rust 可正常加载。
  - `read-only`：只允许写入当次命令专属的临时目录与标准设备字面量（`/dev/null`、`/dev/zero`、`/dev/dtracehelper`、`/dev/tty`），工作区不可写。
  - `workspace-write`：在 `read-only` 基础上允许写入工作区子路径。
  - **路径经 `fs.realpath` 规范化并转义。** macOS 的 `/tmp`、`/var` 实际指向 `/private/tmp`、`/private/var`，Seatbelt 内核层按真实路径匹配；启动前对工作区与临时目录执行 `realpath`，既保证临时目录可写，也防止工作区内指向外部的目录软链绕过边界。路径含空字节时直接按 `sandbox.setup_failed` 拒绝。专用临时目录注入 `TMPDIR`，命令结束后清理。
- **网络策略真实生效（`networkIsolated = true`）。**
  - `none`：`(deny network*)`，阻断外连、监听与套接字网络访问。
  - `private`：允许 `system-socket`，仅放行 `localhost:*` 的入站、出站与绑定，以及 `/private/var/run/mDNSResponder` Unix 套接字以支持本机域名解析。
  - `internet`：允许 `system-socket` 与 `network*`。
- **同沙箱进程与系统 IPC 边界明确声明。** 策略放行 `(allow process*)`、`(allow signal (target same-sandbox))`、`(allow sysctl-read)`、`(allow mach-lookup)` 与 `(allow ipc-posix-shm)`，使常见开发工具与编译链正常运行；同用户的 Mach 服务不在隔离范围内（与 ADR-0054 中 Linux Unix domain socket 属同类边界），文档与界面不得将命令沙箱宣传为虚拟机级安全边界。
- **能力探测与失败关闭语义不变。** `probeSeatbelt` 在启动后试跑 `/usr/bin/sandbox-exec -p "(version 1)(allow default)" /bin/sh -c "exit 0"`：
  - 探测成功时 `sandboxPlatformSupport('darwin')` 与 `probeCapability` 返回 `available: true, mechanism: 'seatbelt', networkIsolated: true`；设置页展示 Seatbelt 检查项与网络策略说明。
  - `sandbox-exec` 缺失、被企业管控禁用或退出码非 0 时返回 `available: false`（`sandbox.seatbelt_unavailable`）。
  - 执行期的路径解析、策略构造或子进程启动失败一律抛出 `SandboxError`，不静默回退到无沙箱执行，按 `sandboxUnavailable`（默认 `deny`）拒绝或逐次审批（`overridable: false`）并在卡片标注“未沙箱化”。
- **进程树管理与污染边界不变。** 命令以 `process-tree` 独立进程组（`detached`）运行，主进程退出、超时或取消时向整个进程组发送 `SIGKILL`；沙箱只覆盖 `run_command` 与 `start_command` 的进程树，MCP 服务、Agent 宿主与主进程不在命令沙箱内（ADR-0034）。

## 备选方案

- **App Sandbox entitlements**：需要签名固定权限且作用于应用级子进程继承，无法按单条命令切换 `read-only` / `workspace-write` 与不同工作区路径，也会破坏未公证 ad-hoc 构建与外部 SDK 访问，否决。
- **Endpoint Security / Network Extension**：需要系统扩展、特殊 Apple 开发者权限与管理员授权，不符合按用户免管理员安装，否决。
- **容器 / 虚拟机**：体积、启动延迟与工作区文件挂载成本过高（ADR-0034 已否决）。
- **继续标为“未沙箱化”**：无法在 macOS 上阻止越界写入与意外联网，否决。

## 后果

- macOS 13+（arm64 与 x64）开箱即获命令级写入与网络隔离，无需额外安装组件，也不依赖 Developer ID 公证（ad-hoc 签名同样可用）。
- Apple 已将 `sandbox-exec` 标记为 deprecated（不适用于上架 Mac App Store 的应用，独立 DMG/ZIP 分发仍长期广泛使用）。若未来 macOS 版本移除或收紧 `sandbox-exec`，能力探测会自动失败关闭并如实提示用户，不会产生“假隔离”。
- 读取不受限与 `mach-lookup` 可达是已声明的工程取舍：该机制防的是命令写入越界、按策略阻断网络访问，而非防御同用户下的全部本地 IPC 通道。
