# ADR-0054 Linux 命令沙箱：Landlock + seccomp

- 状态：已接受（实施）
- 日期：2026-12-02
- 相关决策：ADR-0034（Windows 命令沙箱与跨平台语义）、ADR-0042（Linux 打包）、ADR-0043（跨平台 CI）、ADR-0055（macOS 命令沙箱）
- 相关代码：`packages/shell/src/sandbox/landlock.ts`、`packages/shell/native/linux-sandbox/`

## 背景

ADR-0034 建立命令沙箱时只有 Windows 实现；M6-05 的跨平台补记明确 Linux “尚未提供”，命令
按权限规则在沙箱外运行并如实标注“未沙箱化”。macOS 已在后续补记中接入 Seatbelt。Linux 的
AppImage 与 deb 用户（ADR-0042）目前得到的隔离承诺与 Windows/macOS 不一致。

ADR-0034 的 Linux 评估已列出可行方向：Landlock（内核 5.13+，文件系统访问控制）+
seccomp-bpf（系统调用过滤）+ user/mount/pid namespace。难点是发行版内核差异、AppImage 的
挂载路径、工具链缓存目录与 Chromium 自身的 `--no-sandbox` 叠加。

## 决定

- **机制是 Landlock + seccomp-bpf，不引入 namespace。** Landlock 管文件系统写入面；
  seccomp 管网络（Landlock ABI 4 只覆盖 TCP bind/connect，UDP/DNS 由拒绝 INET socket 的
  seccomp 规则实现）与少量逃逸面（ptrace、process_vm_*、io_uring、bpf、perf_event_open、
  userfaultfd、open_by_handle_at、pidfd_getfd）。user/mount/pid namespace 依赖非特权
  userns，Ubuntu 23.10+ 的 AppArmor 限制使其在发行版间行为不一，第一版不使用；如果未来
  需要 `private` 网络的纯回环实现，再单独评估。
- **随包一个原生包装器 `cairn-linux-sandbox`。** Landlock 只能在 `execve` 前对自身生效，
  Node 进程没有 pre-exec 钩子；Electron fuses 关闭 `runAsNode`，也不能用 Electron 当
  Node 起包装脚本。包装器是约 50 KB 的 x86_64 静态二进制（musl），位于 `out/bin/`
  （`app.asar.unpacked`），由 `packages/shell/native/linux-sandbox/build.sh` 构建，
  CI 的 Linux 任务在桌面构建前编译。
- **最低 ABI 是 Landlock ABI 2（Linux 5.19）。** ABI 1 无法阻止 rename/link 越界，视为
  不可用并失败关闭；ABI 2 上额外用 seccomp 拒绝 `truncate` 系列，弥补 TRUNCATE 权限
  （ABI 3，内核 6.2+）缺失的截断逃逸。能力探测运行 `--probe` 并返回 ABI 与 seccomp 可用性。
- **档位语义与 macOS/Windows 对齐。** 读取不受限（不接管 EXECUTE/READ 权限位）；
  `read-only` 只允许写专用临时目录与 `/dev/null`、`/dev/zero`、`/dev/full`、`/dev/tty`；
  `workspace-write` 再加 realpath 规范化后的工作区。临时目录注入 `TMPDIR`。
- **网络：只有“全部阻断”与“全部放行”。** `none` 阻断全部 IP 网络（Landlock ABI ≥ 4 处理
  TCP bind/connect，seccomp 拒绝 `AF_INET`/`AF_INET6`/`AF_PACKET` 的 `socket()`，放行
  `AF_UNIX` 与 `AF_NETLINK`）；`internet` 不施加网络限制；**`private` 在 Linux 上不可用**，
  参数层直接拒绝（`sandbox.network_private_unavailable`），TS 侧把 `private` 映射为 `none`
  执行。Landlock 只按端口不看地址，无特权手段无法区分 localhost 与公网。
- **`networkIsolated` 指 IP 网络，Unix domain socket 不在范围内。** 同用户的 Docker
  socket、D-Bus、X11 仍可访问；这与 Seatbelt 的 `mach-lookup` 属同类已声明边界。界面文案、
  ADR 与诊断不得把该机制描述成“网络安全边界”。
- **失败关闭语义不变。** 包装器任何准备失败（规则集创建、规则添加、`PR_SET_NO_NEW_PRIVS`、
  `landlock_restrict_self`、seccomp 安装、execve）都不回退到无沙箱执行：包装器以 125
  （准备失败）、126（不可执行）、127（找不到命令）退出，并把 JSON 错误行写入 fd 3；
  TS 执行器把这些退出码与错误内容转换为 `SandboxError` 抛给调用方，按既有
  `sandboxUnavailable` 设置（默认 `deny`）处理。探测失败同样失败关闭，原因区分
  `sandbox.helper_unavailable`（包装器缺失/无法运行）、`sandbox.landlock_abi_too_old`
  与 `sandbox.seccomp_unavailable`。
- **平台层报告“支持”。** `sandboxPlatformSupport('linux')` 返回支持；内核环境缺口由能力
  探测给出 `available: false` 与原因。设置页在 Linux 上展示 Landlock 与 seccomp 两项检查。
- **进程树管理与超时取消复用现有机制。** 包装器以独立进程组启动，结束、超时或取消时向
  整个进程组发送 `SIGKILL`（`process-tree`）；fd 3 在 `execve` 前关闭，不泄漏给被沙箱化的
  命令及其子进程。
- **污染边界不变。** 沙箱只覆盖 `run_command` / `start_command` 的进程树；MCP 服务、Agent
  宿主与主进程不在命令沙箱内（ADR-0034）。

## 备选方案

- **bubblewrap / user+mount+net namespace**：隔离更强（可遮蔽宿主路径、netns 做纯回环），
  但依赖非特权 userns 的发行版行为（AppArmor unprivileged_userns）、AppImage 挂载与
  `/proc` 可见性都要逐发行版验证，第一版否决；`private` 网络的后续候选。
- **Firejail / AppArmor / SELinux**：需要 root 装载策略，与“按用户安装、无需管理员”冲突，否决。
- **容器 / 虚拟机**：ADR-0034 已否决（体积、启动成本、工作区映射）。
- **seccomp 只做网络**：依赖 Landlock ABI 4（内核 6.7+）覆盖 TCP，UDP/DNS 仍需 seccomp；
  直接用 seccomp 拒 INET socket 在 ABI 2 上即可生效，兼容面更大。

## 后果

- Ubuntu 22.04（内核 5.15，Landlock ABI 1）与未编译 Landlock 的定制内核上，Linux 沙箱
  不可用：能力探测失败关闭，命令按既有“不可用行为”设置拒绝或逐次审批；Debian 12
  （6.1，ABI 2/3）、Ubuntu 24.04（6.8，ABI 4/5）与 Fedora 39+（6.5+）完整可用。
- `private` 网络在 Linux 的设置页如实说明“按无网络执行”；已保存的 `private` 配置不报错。
- 读取不受限与“同用户 Unix socket 可达”是明确的、可见的边界：该机制防的是写入越界、
  IP 网络与同用户进程间攻击（ptrace / 内存读取），不是“无懈可击”的沙箱。
- seccomp 清单是逃逸面的保守子集，不误伤正常工具链（pnpm、Git、Node、Go、Rust 的常见
  系统调用不在清单内）；后续需要收紧时按真实命令矩阵逐步添加。
- AppImage 与 deb 的发布校验（`verify-package`）要求 Linux 产物包含可运行的包装器；
  包装器是第一方代码（MIT），不需要第三方许可声明。
