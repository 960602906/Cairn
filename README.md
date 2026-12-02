# Cairn

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
    <img src="docs/images/home-light.png" alt="Cairn 桌面应用首页" width="100%">
  </picture>
</p>

<p align="center">
  本地优先的编程桌面 Agent<br>
  自研 Agent 平台 + 可插拔 Agent 引擎
</p>

<p align="center">
  A local-first desktop coding agent: <strong>our own agent platform + a pluggable agent engine</strong> (pi preferred).
</p>

<p align="center">
  中文 · <a href="README.en.md">English</a>
</p>

## 这是什么 / What it is

Cairn 是一个**本地优先**的编程桌面 Agent。选择本地项目目录，用自然语言描述任务，Agent 会自主读代码、改代码、执行命令。整个过程、工具调用和文件改动都在界面中可见；敏感操作需要审批，所有改动都可以回退。

技术上，Cairn = **自研 Agent 平台** + **可插拔 Agent 引擎**：

- **平台层（自研）**：运行编排、上下文、工具注册表与工具流水线、权限与审批、检查点、事件日志、存储、凭据、界面和多 Agent 协作。
- **引擎层（可替换）**：只负责 Agent 循环（调用模型 → 解析工具调用 → 回填结果）与模型通信，经 `AgentRuntime` 接口接入；首选 pi。工具执行仍由平台完成，更换引擎不影响权限、审计和存储。

> **状态**：0.1.x beta，MIT 许可证。项目在积极开发中；细节见 [更新日志](CHANGELOG.md)。

## 主要特点 / Highlights

- **本地优先**：会话、项目、文件改动和检查点存于本地 SQLite；API Key 保存在本机应用数据（优先系统 safeStorage，否则本机文件），不需要云端账号。
- **可控**：工具调用实时可见；写文件和执行命令默认需要审批；支持项目级权限规则与沙箱执行。
- **可审阅**：按文件和代码块展示 diff，可接受、撤销单个文件或单块改动，也可回到任意检查点。
- **多模型**：支持 Anthropic、OpenAI、Gemini 三种协议格式，可配置自定义 `baseUrl`；DeepSeek 等兼容服务走 OpenAI 格式。
- **可扩展**：内置工具、Skills、MCP 服务、自定义 Agent、委派与隔离工作区进入同一套工具注册表。
- **记得住**：Agent 能跨会话记住项目约定与偏好，条目按本会话 / 本项目 / 所有项目严格隔离，默认由你确认后才写入，可随时编辑或删除。
- **可协作**：常用的多 Agent 协作可以存成团队模板，支持 maker/checker 审查循环与固定阶段流水线，模板和 Agent 一样有版本与发布状态。
- **可观测**：活动中心、后台命令、运行检查器与上下文用量，便于理解 Agent 在做什么、花了多少上下文。
- **能自愈**：监视 PR 的 CI、合并冲突与新评审意见，自动开修复会话，在独立 worktree 里改代码、验证并推送到 PR 分支；不合并、不强制推送，次数用尽后停止并通知。
- **可定时**：按 Cron 或一次性时间在应用内自动发起无人值守会话，也可在对话中经审批创建和管理任务；默认只读，应用关闭期间不补跑。
- **顺手**：输入框里以 `/` 唤起 20 多条内置指令，用 `/help` 查看全部指令与快捷键，切换 Agent、权限模式、查看上下文与运行状态都不用离开对话。

## 界面 / Screenshots

| 对话与工具时间线 | 改动审阅 |
| --- | --- |
| <img src="docs/images/chat-light.png" alt="对话与工具时间线" width="100%"> | <img src="docs/images/changes-light.png" alt="按文件查看改动与 diff" width="100%"> |
| **内置指令** | **指令与快捷键** |
| <img src="docs/images/commands-light.png" alt="输入框里的内置 / 指令面板" width="100%"> | <img src="docs/images/help-light.png" alt="用 /help 查看全部指令与快捷键" width="100%"> |
| **模型供应商** | **深色主题** |
| <img src="docs/images/settings-providers-light.png" alt="单栏的供应商与模型列表" width="100%"> | <img src="docs/images/chat-dark.png" alt="深色主题下的对话" width="100%"> |
| **团队模板** | **团队对话** |
| <img src="docs/images/team-picker.png" alt="选择团队模板" width="100%"> | <img src="docs/images/team-chat.png" alt="团队模式下的对话，成员带头像与名字" width="100%"> |

> 对话截图由 DeepSeek 模型实际生成，仅用于展示界面；实际内容取决于你配置的模型。

## 架构 / Architecture

```mermaid
flowchart LR
  UI["渲染进程<br/>React · 对话 · 工作台 · 设置"] --> Main["主进程<br/>窗口 · IPC · 会话调度<br/>SQLite 唯一写入方 · 凭据 · 更新"]
  Main --> Host["Agent 宿主<br/>每个运行中会话一个 utilityProcess"]
  Host --> Engine["AgentRuntime<br/>首选 pi 适配器"]
  Host --> Cap["工具流水线<br/>Tools · Skills · MCP · Shell"]
  Host --> Guard["权限与审批<br/>检查点 · 上下文"]
  Engine --> LLM["Anthropic · OpenAI · Gemini"]
```

三条关键边界：

- **界面 ↔ 主进程**：界面没有 Node 能力，只能调用预加载脚本暴露的类型化 API。
- **主进程 ↔ Agent 宿主**：每个会话一个独立进程，崩溃或卡死不影响窗口和其他会话。
- **业务代码 ↔ 引擎**：只有 `packages/runtime-pi` 允许引用 pi，其他代码通过 `AgentRuntime` 接口使用。

详细设计见[架构设计](docs/architecture.md)与[架构决策记录（ADR）](docs/adr/README.md)。

## 快速开始 / Quick start

需要 Node 24.11+（与 Electron 45 内置的 Node 主版本一致）与 pnpm 10（可通过 `corepack enable` 启用）。

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dev     # 启动桌面应用（开发模式，数据放在独立的 Cairn-dev 目录）
pnpm build   # 构建桌面应用
pnpm smoke   # 用构建产物做启动冒烟测试
pnpm e2e     # 用构建产物跑端到端测试（Playwright；Linux 无显示器时用 xvfb-run -a pnpm e2e）
```

打包与各平台安装说明见[发布手册](docs/dev/release.md)、[安装文档](docs/dev/install.md)与[故障排查](docs/dev/troubleshooting.md)。

## 文档 / Docs

- [架构设计 / Architecture](docs/architecture.md)
- [架构决策记录 / ADRs](docs/adr/README.md)
- [安装、升级与卸载 / Install, upgrade and uninstall](docs/dev/install.md)
- [凭据存储 / Credential storage](docs/dev/credentials.md)
- [故障排查 / Troubleshooting](docs/dev/troubleshooting.md)
- [更新日志 / Changelog](CHANGELOG.md)
- [隐私说明 / Privacy notice](PRIVACY.md)
- [参与贡献 / Contributing](CONTRIBUTING.md)
- [行为准则 / Code of conduct](CODE_OF_CONDUCT.md)
- [安全策略 / Security policy](SECURITY.md)
- [MIT 许可证 / MIT license](LICENSE)

作者 / Author：960602906