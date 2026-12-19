# M12 分发、签名与真机验收报告

> 状态：**工程侧已就绪；真机 / 干净 VM 安装矩阵与 Apple Developer ID 签名待所有者环境执行。**
> 关联：[M12 计划](m12.md) §4 M12-04 ～ M12-06、[发布手册](../dev/release.md)、[安装说明](../dev/install.md)。

## 1. 自动更新与诊断（M12-04）

- **已验证（单测 + CI）**：
  - 诊断包新增 `update.json`（含 `currentVersion`、`channel`、`phase`、`enabled`、`autoCheck`、`installable`、`signatureVerified`、`requiresRestart`、`lastCheckedAt`、`availableVersion`、`disabledReason`、`blockedReason`、`backupPath` 与脱敏 `error`），由 [diagnostics-service.test.ts](../../apps/desktop/src/main/services/diagnostics-service.test.ts) 验证主目录与密钥脱敏。
  - 安装说明 [install.md](../dev/install.md) 与排障文档 [troubleshooting.md](../dev/troubleshooting.md) 已同步移除过期入口描述并补齐更新失败回滚 runbook。
- **未验证（待真实环境）**：
  - Windows 干净 VM 安装 `0.2.2 → 0.3.0` 真实下载、安装、重启与数据保留验收。
  - Linux AppImage 原地更新真机验收或显式手动下载决策。

## 2. macOS 签名与公证（M12-05）

- **状态**：**未验证（待所有者决策与凭据）**。
- **说明**：当前仓库已接入 `CAIRN_MAC_SIGN_MODE=developer-id`、`CAIRN_MAC_IDENTITY` 与公证脚本，但需所有者提供 Apple Developer Program 账号、Developer ID Application 证书与公证凭据；若暂不提供，0.3.0 需由所有者确认继续以 ad-hoc 方式发布并在 Release 说明中注明 Gatekeeper 提示。

## 3. 干净 VM 安装矩阵（M12-06）

| 平台 | 环境 | 场景 | 当前状态 |
|---|---|---|---|
| Windows 11 x64 | 标准用户、无管理员、中文路径 | 安装、启动、升级、卸载、重装 | 未验证（待 VM 执行） |
| Windows 10 22H2 | 标准用户 | 安装、启动、SmartScreen 记录 | 未验证（待 VM 执行） |
| macOS arm64 | 干净系统、标准用户 | 安装、首次打开、Gatekeeper、升级、卸载 | 未验证（待真机执行） |
| macOS x64 / Rosetta | 干净系统 | 安装、启动、升级 | 未验证（待真机执行） |
| Ubuntu 24.04 LTS | AppImage + deb、标准用户 | 安装、启动、更新、卸载、重装 | 未验证（待 VM 执行） |
