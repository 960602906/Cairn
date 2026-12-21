# ADR-0071：沙箱网络域名白名单（Local Proxy Allowlist）

- **状态**：已接受（实施）
- **日期**：2026-12-21
- **关联任务**：M15-07（`docs/plan/m15.md`）
- **前置参考**：ADR-0034（命令沙箱与诚实能力声明）、ADR-0054（Linux Landlock + seccomp）、ADR-0055（macOS Seatbelt）

## 1. 背景

现有沙箱网络策略仅提供粗粒度的 `none` / `internet` / `private` 三档：
- 选 `none` 会阻断 `pnpm install`、`pip install`、`git fetch` 等日常开发依赖；
- 选 `internet` 允许任意公网出站，一旦命令受到提示注入，可能将工作区源码或凭据外发到攻击者域名。

本 ADR 引入 **`allowlist`（域名白名单）** 网络策略：在主进程按需启动仅绑定 `127.0.0.1:0` 的轻量本地 HTTP/CONNECT 代理，仅放行白名单域名出站，并在支持的 OS 沙箱平台上通过回环端口规则强制所有出站流量必须经过该代理。

## 2. 域名匹配与安全规则

- **模式语法**（`packages/core/src/sandbox-domains.ts`）：
  - 仅接受精确域名（如 `github.com`）与单级前缀通配（如 `*.npmjs.org`）；
  - 严格拒绝全通配 `*` / `*.*`、IP 字面量（IPv4/IPv6）、带协议/路径/端口的字符串与非法主机名；
  - 严格防止后缀欺骗：`evil-npmjs.org` 绝不匹配 `*.npmjs.org`；`npmjs.org` 亦不匹配 `*.npmjs.org`。
- **内置预设组**：`npm`、`pypi`、`github`、`crates`、`golang`。
- **本地代理安全边界**（`apps/desktop/src/main/services/sandbox-network-proxy.ts`）：
  1. 仅监听 `127.0.0.1:0`，每次启动生成高熵随机 `Proxy-Authorization` 令牌（无令牌或错令牌返回 `407`）；
  2. 仅允许目标端口 `80` 与 `443`；
  3. 建连前先做 DNS 解析并校验全部解析 IP，拒绝私网、回环、链路本地与云元数据地址（如 `169.254.169.254`、`127.0.0.1`、`10.0.0.0/8`、`::1`），防范借代理探测内网 SSRF；
  4. 被拦截请求返回 `403 Forbidden` 并触发 `sandbox.network.blocked` 审计事件。

## 3. 三平台强制级别与诚实声明（延续 ADR-0034）

`SandboxExecution` 新增 `networkEnforcement?: 'os-blocked' | 'os-proxy-enforced' | 'proxy-env-only' | 'none'`：
- **macOS（Seatbelt）**：`network: 'allowlist'` 且提供 `proxyPort` 时，Seatbelt 仅放行 `(remote ip "localhost:<proxyPort>")` 并阻断其他全部外部网络出站 → `networkIsolated: true, networkEnforcement: 'os-proxy-enforced'`；
- **Linux（Landlock + seccomp）**：当前内核过滤无法按单端口放行回环同时阻断外部 `AF_INET`，因此如实上报 `networkIsolated: false, networkEnforcement: 'proxy-env-only'`（依赖 `HTTP_PROXY` / `HTTPS_PROXY`）；
- **Windows（受限令牌）**：沿用 ADR-0034 诚实原则，上报 `networkIsolated: false, networkEnforcement: 'proxy-env-only'`，绝不向用户虚报 OS 级网络隔离。
