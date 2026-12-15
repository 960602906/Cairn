# 故障排查

> 反馈问题时请从日志与截图中**删除 API Key、令牌、个人路径与私有代码**。主进程日志位于
> `%APPDATA%\Cairn\logs`（开发版为 `Cairn-dev`）。

## 1. 应用无法启动或窗口空白

- 确认从安装目录启动的是 `Cairn.exe`，而不是残留的旧快捷方式。
- 检查任务管理器：如果已有 `Cairn.exe` 在运行，Cairn 会复用单实例，不会打开第二个窗口。
- 查看 `%APPDATA%\Cairn\logs` 中最新的主进程日志。
- 删除 `%APPDATA%\Cairn\session`（Chromium 缓存）后重启；不要先删除 `data`。
- 如果最近安装过更新，检查 `backups` 中是否有更新前备份。

## 2. SmartScreen 或“未知发布者”

未签名 beta 没有可验证的发布者签名，Windows 可能显示警告。确认下载来源和 SHA-256 后再
继续；不要为了让警告消失而关闭 Defender。配置签名后，更新页与安装包会显示发布者签名
状态；签名不匹配时更新会被拒绝。

### macOS：无法验证开发者或提示“已损坏”

- beta 使用 ad-hoc 签名（未公证），首次启动时 Gatekeeper 会提示无法验证开发者。确认
  来源与 SHA-256 后，在“系统设置 → 隐私与安全性”中点“仍要打开”（macOS 14 及更早也可
  右键应用选择“打开”）。覆盖安装新版本后可能需要再次放行。
- 如果提示“已损坏，无法打开”，说明下载或 bundle 签名异常，而不是正常的未公证提示：
  先校验 SHA-256 并重新下载。仍失败时请通过 GitHub Issues 反馈，不要用 `xattr` 盲目绕过 Gatekeeper。

## 3. 没有可用的模型

1. 打开“设置 → 模型供应商”，添加官方 API 或自定义中转。
2. 填写 Base URL、API Key 和至少一个模型。
3. 使用“测试连接”确认网络与 Key；失败时检查地址是否包含正确的版本路径。
4. 回到新建对话页，选择项目目录与默认模型。

API Key 保存在本机应用数据目录（优先系统加密，否则本机文件回退，见[凭据存储](credentials.md)）。
不要求安装或解锁系统密钥环。

### 聊天提示「还没有保存 API Key」

供应商配置了凭据引用，但本地 `credentials.json` 里没有对应条目。打开「设置 → 模型供应商」，
重新粘贴 Key 并保存。这与「模型服务拒绝了 Key」不同：后者表示 Key 已发出但提供方返回了
401/403。

## 4. 网络与代理

- 模型请求、技能市场与 MCP 连接使用系统代理设置。
- 更新检查只访问公开只读的静态 HTTPS 源；代理拦截或证书替换会导致校验失败。
- 断网时应用仍可浏览本地会话；更新与市场会显示失败状态，可以重试。
- 企业代理需要额外的根证书时，应由系统管理员配置；Cairn 不提供绕过证书校验的开关。

## 5. 更新失败

- 确认更新源可匿名访问，且 `latest.yml`/`beta.yml` 指向当前通道。
- 哈希或签名不匹配时不会安装；删除下载缓存后重试。
- 磁盘空间不足会中止下载或安装；清理空间后重试。
- 有任务运行、待审批或检查点恢复时，重启安装会被阻止；完成或停止任务后再试。
- 更新安装前会备份数据库、设置与凭据元数据到 `backups`；不要手动删除该目录。

## 6. 命令被拒绝或沙箱不可用

- 默认档位是“工作区可写”、网络策略为“无网络”，工作区外不可写；读取与命令仍需经过权限规则和审批。
- 平台机制：Windows 默认使用受限令牌（网络无法隔离，界面明确标注；AppContainer 仅作实验/诊断）；
  macOS 使用系统 Seatbelt（`sandbox-exec`）；Linux 使用随包 `cairn-linux-sandbox`（Landlock +
  seccomp，要求内核 5.19+，本地网络策略按无网络执行）。
- 沙箱不可用时默认失败关闭；可以在设置中改为“每次询问”，但每次仍需要显式批准。
- 沙箱不是虚拟机，不能防御同一用户权限下的所有攻击；不要把不可信项目当作完全隔离环境。
- 需要脱离沙箱时，必须逐次审批；不会生成跨会话的永久放行规则。
- 无法读取沙箱能力时，查看「设置 → 通用与外观」中的能力探测结果，或重启应用重试。

## 7. Git 与检查点

- 优先使用本机 Git ≥ 2.32；没有时使用随包 MinGit；两者都不可用时检查点降级。
- 检查点降级后，写文件类改动仍可通过改动记录撤销。
- 如果项目目录位于网络盘、权限受限目录或超长路径，Git 可能失败；先尝试本地磁盘路径。
- 不要手动修改 `checkpoints` 中的影子仓库；恢复失败时查看日志并在 Issue 中说明步骤。

## 8. 设置或数据异常

- 设置文件损坏时应用会按默认值启动，并保留未知字段；重新保存设置即可修复。
- 不要同时运行两个应用实例写同一个数据目录；单实例锁会阻止第二个实例。
- 需要重置界面设置时，先退出应用，把 `settings.json` 备份为 `settings.json.bak`，再删除
  原文件；重新启动后语言、主题与模型设置会回到默认值。
- 不要直接编辑 `credentials.json`；删除它会导致已保存的 Key 与令牌不可用。

## 9. 内存或线程数看起来偏高

活动监视器里 Cairn 主进程启动后显示 45 个左右的线程、几百个 port，是 Electron 的常见基线，
不是泄漏。线程数一行只统计主进程：同版本空 Electron 窗口约 35-39 个线程，Cairn 的常驻服务
（存储、MCP、计划任务、渲染网关）会再加 8-12 个。port 数是 macOS 的 Mach port，不是文件句柄；
主进程实际打开的文件通常只有一百多个。

需要确认时，开启启动 trace 后采样：

```sh
CAIRN_STARTUP_TRACE=1 pnpm --filter @cairn/desktop start
# 另开终端，按需采样（macOS/Linux）
kill -USR2 <主进程 PID>
```

输出形如 `[runtime] window_shown threads=47 fds=150 rss=153.8MB total=401.8MB | ...`，包含主进程
线程数、打开的文件数与各 Electron 进程的内存。Windows 没有 `SIGUSR2`，只能看启动时的输出。
参考区间（Electron 45，macOS）：

| 状态 | 主进程线程数 |
| --- | --- |
| 同版本空 Electron 窗口 | 35-39 |
| Cairn 刚启动 | 45-49 |
| 空转 1-2 分钟后 | 45-46 |
| 打开终端、多个会话后 | 50-53 |

线程数会随首次使用某条代码路径短暂上升，但重复开关终端、连接/移除 MCP 不会持续累积，空闲后
会回落。只有持续单调增长、空闲也不回落，或明显超过上述区间时才需要附采样记录反馈。

## 10. 卸载后仍有数据

这是预期行为。卸载保留 `%APPDATA%\Cairn`，以便重装后恢复项目、会话与设置。需要彻底清理
时，退出应用后手动删除该目录；删除前先备份需要保留的内容。

## 11. 提交问题

在 GitHub Issues 中附上（经脱敏后）：

- Cairn 版本、更新通道、操作系统版本与架构；
- 复现步骤与预期/实际结果；
- 是否使用代理、是否有 Git、是否中文用户名或长路径；
- 相关日志片段或截图（不要直接粘贴 API Key、令牌或未脱敏路径）。

---

## 7. 运维恢复 Runbook（M12）

### 7.1 安全模式与崩溃循环

- **触发条件**：10 分钟内连续 3 次异常启动会自动进入安全模式；也可通过 `--safe-mode` 启动参数或 `CAIRN_SAFE_MODE=1` 环境变量手动进入。
- **行为**：禁用 GPU 加速、MCP 自动连接、自动更新检查、记忆空闲维护与自动提取、定时任务；保留会话浏览、检查点、诊断导出与手动检查更新。
- **恢复步骤**：
  1. 在顶部安全模式横幅点击「导出诊断信息」保存现场；
  2. 若怀疑是特定 MCP 或硬件加速引起，先在设置中关闭对应选项；
  3. 点击横幅「退出安全模式并重启」（或删除 `<userData>/crash-state.json`）恢复完整模式；正常稳定运行 10 分钟后计数也会自动清零。

### 7.2 数据库损坏 / 升级失败

- **现象**：启动时弹出原生“数据库无法打开”恢复对话框（`quick_check` 失败、`SQLITE_NOTADB`、schema 过新或迁移失败）。原库已隔离为 `cairn.db.corrupt-<时间戳>` 或 `.failed-<时间戳>`，不会被删除。
- **恢复步骤**：
  1. 优先在恢复对话框选择「从最新有效备份恢复」或「选择备份文件…」；
  2. 如需手动恢复：先完全退出 Cairn → 备份整个 `<userData>/data/` 目录 → 校验备份库（`sqlite3 <backup> "PRAGMA quick_check;"` 返回 `ok`）→ 覆盖 `cairn.db` 并删除残留的 `cairn.db-wal` / `cairn.db-shm` → 重新启动验证；
  3. 若无可用备份且确认重来，可在二次确认后选择「新建空库」，原隔离文件仍保留在原目录供后续排查。

### 7.3 更新失败与回滚

- **现象**：安装更新失败或升级后无法启动。
- **恢复步骤**：
  1. 检查 `<userData>/backups/update-*` 中更新前自动创建的备份（包含数据库与设置快照）；
  2. 导出诊断包中的 `update.json` 查看 `phase` 与 `error.code`；
  3. 若新版本无法启动，退出应用后卸载新版本并重新安装上一稳定版本，必要时按 7.2 步骤从 `backups/update-*` 恢复 `cairn.db` 与 `settings.json`。

## English summary

Remove API keys, tokens and home paths from logs and screenshots before reporting. For a blank
window, check for an existing `Cairn.exe` instance and review `%APPDATA%\Cairn\logs`. For
model failures, verify Base URL, key and connection test. Update failures usually mean
network/proxy, hash/signature mismatch, low disk space or a running task. Sandbox denials
are expected outside the workspace; sandboxing is not a virtual machine. Uninstall keeps
`%APPDATA%\Cairn` by design; remove it manually after backing up anything you need.

Around 45 threads and a few hundred Mach ports for the main process at startup is normal Electron
overhead, not a leak. Set `CAIRN_STARTUP_TRACE=1`, then send `SIGUSR2` to the main process to log
threads, open files and per-process memory. Report only sustained growth that does not settle when
idle.
