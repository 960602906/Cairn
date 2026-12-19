# Cairn 架构设计

> 状态：设计定稿（v1.0），下一步进入 M0 基础阶段。实际使用中根据反馈持续调整。
> 作者：960602906
> 关键决策的背景、备选方案和取舍理由记录在 [`docs/adr/`](adr/README.md)，本文档描述整体架构，引用处标注为「ADR-xxxx」。

## 目录

1. [项目概述](#1-项目概述)
2. [设计原则](#2-设计原则)
3. [总体架构](#3-总体架构)
4. [进程模型](#4-进程模型)
5. [模块划分](#5-模块划分)
6. [Agent 运行时抽象](#6-agent-运行时抽象)
7. [事件模型](#7-事件模型)
8. [核心流程](#8-核心流程)
9. [工具系统](#9-工具系统)
10. [权限与审批](#10-权限与审批)
11. [检查点与撤销](#11-检查点与撤销)
12. [模型接入](#12-模型接入)
13. [上下文管理](#13-上下文管理)
14. [数据存储](#14-数据存储)
15. [进程间通信协议](#15-进程间通信协议)
16. [配置与凭据](#16-配置与凭据)
17. [安全设计](#17-安全设计)
18. [平台策略](#18-平台策略)
19. [国际化](#19-国际化)
20. [可观测性与诊断](#20-可观测性与诊断)
21. [错误处理与恢复](#21-错误处理与恢复)
22. [性能](#22-性能)
23. [测试策略](#23-测试策略)
24. [构建、发布与更新](#24-构建发布与更新)
25. [仓库结构](#25-仓库结构)
26. [里程碑](#26-里程碑)
27. [风险与待验证事项](#27-风险与待验证事项)

---

## 1. 项目概述

### 1.1 定位

Cairn 是一个类似 Codex 的**编程类桌面 agent 应用**。用户选择本地项目目录，用自然语言描述任务，agent 自主读代码、改代码、执行命令；每一步过程和文件改动都可视化展示，敏感操作需要用户审批，所有改动都可以回退。

技术上，Cairn = **自研 Agent 平台** + **可插拔的 Agent 引擎**（首选 pi，ADR-0023）：

- **平台层**（自研）：运行编排与上下文、工具注册表与工具流水线、权限与审批、检查点与改动记录、事件日志与存储、凭据、界面、多 Agent 协作。
- **引擎层**（可替换）：只负责 agent 循环（调用模型 → 解析工具调用 → 回填结果）与模型通信，经 `AgentRuntime` 接口接入；工具执行经钩子交回平台。更换引擎不影响权限、审计与存储。

### 1.2 产品定位策略

**编程优先，架构可扩展。** 第一版只做编程场景，把它做深；但能力层（Tools、Skills、MCP）、运行模式（交互与无人值守）、记忆范围等底层设计不局限于编程，以后可以扩展为更通用的个人 AI 工作平台，而不需要重构。

### 1.3 核心诉求

- **多模型**：可接入各种格式的 LLM，用户自带 key 和 baseUrl。
- **可控**：agent 的每个操作都看得见，写文件和执行命令前可以拦截确认。
- **可审阅**：所有文件改动以 diff 展示，可接受或撤销。
- **可回退**：任意时刻可以把项目恢复到某一步之前的状态。

### 1.4 已确认决策

| 事项 | 结论 |
|---|---|
| 项目名称 | Cairn |
| 首发平台 | Windows、macOS 与 Linux；首发 Windows x64，按用户安装 |
| 首批模型 | Anthropic、OpenAI、Gemini 三种协议格式；DeepSeek 等兼容服务走 OpenAI 格式（ADR-0021） |
| 命令执行 | 第一版即开放，默认每条命令需审批 |
| Windows 默认 Shell | PowerShell 5.1；检测到 PowerShell 7 时优先使用 |
| 界面语言 | 中英双语 |
| API Key | 第一版仅支持用户自带 key，凭据层按可扩展接口设计 |
| 会话存储 | SQLite，自定义数据结构，带版本迁移，不绑定 pi 的格式 |
| diff | 数据按块（hunk）存储；界面可以按文件或按块接受、撤销 |
| 开源 | MIT 许可证公开，贡献采用 DCO；依赖只用宽松许可证（ADR-0039） |
| 产品定位 | 编程优先，架构可扩展为通用平台 |
| 技术定位 | 自研 Agent 平台 + 可插拔 Agent 引擎，首选 pi（ADR-0023） |
| 能力层 | Tools、Skills、MCP 统一进入工具注册表（ADR-0017） |
| 运行模式 | 区分交互与无人值守；两种都已开放，定时任务使用无人值守运行（ADR-0018） |
| 记忆 | 会话、项目、全局三级范围已实现，条目可见、可改、可删（M7-01～M7-05，ADR-0019） |
| 定时任务 | 仅在应用运行时由主进程调度；Cron（5 段）或一次性时间到点新建会话并发预设 Prompt，以无人值守方式运行（ADR-0053） |

### 1.5 非目标（第一版不做）

- 云端运行、多人协作、账号体系、计费。
- 通用办公类任务，只聚焦编程（架构上不限制以后扩展）。
- 插件市场（但保留 Skills、MCP 和工具注册的扩展点）。
- 通用工作流与 DAG 编排：定时 Agent 运行已支持（ADR-0053）；自动修复功能已于 0.1.17 移除。
  不做多步依赖、失败重试编排与系统级后台调度。
- 向量检索与重排（RAG）；代码搜索先使用 ripgrep。
- 交互式命令（需要用户在终端里输入的命令）。

---

## 2. 设计原则

1. **难改的部分一开始就设计好，容易改的部分保持简单。**
   难改：数据格式、进程模型、模块接口、权限模型、事件协议。容易改：界面样式、组件选型、交互细节。
2. **依赖倒置，隔离第三方。** 业务代码只依赖自己定义的接口，pi、SQLite 引擎、Shell 等都是可替换的实现（ADR-0004）。
3. **单一事实来源。** 会话状态以追加式事件日志为准，界面状态是日志的投影（ADR-0005）。
4. **按多会话设计，先实现单会话。** 数据和进程模型从第一天起支持并行，功能上逐步开放。
5. **默认安全。** 默认需要审批、默认不外泄密钥、默认可回退。
6. **一切持久化格式都有版本号。** 数据库、配置、IPC 协议都可迁移、可协商。
7. **跨平台从第一行代码开始。** 首发 Windows，但不写只能在 Windows 上跑的抽象。

---

## 3. 总体架构

```
┌───────────────────────────────────────────────────────────────┐
│ 渲染进程（React）                                               │
│  对话 │ 改动/Diff │ 终端输出 │ 设置 │ 视图状态（Zustand，事件投影）│
└──────────────────────────────┬────────────────────────────────┘
                               │ 预加载脚本（contextBridge，类型化 API）
┌──────────────────────────────▼────────────────────────────────┐
│ 主进程（Electron Main）—— 调度与网关，不跑 agent 逻辑            │
│  窗口与菜单 │ IPC 网关 │ 会话管理器 │ 存储服务（SQLite，唯一写入方）│
│  配置服务 │ 凭据服务（safeStorage）│ 日志 │ 更新                   │
└───────┬─────────────────────────────────────────┬─────────────┘
        │ MessagePort（类型化协议）                 │
┌───────▼──────────────────┐        ┌─────────────▼────────────┐
│ Agent 宿主进程（会话 A）    │  ...   │ Agent 宿主进程（会话 B）   │
│  AgentRuntime（pi 适配器） │        │  （utilityProcess）        │
│  工具执行 │ 权限引擎        │        │                          │
│  检查点 │ 上下文管理        │        │                          │
└───┬──────────┬─────────┬──┘        └──────────────────────────┘
    │          │         │
 模型提供方   项目/工作区   Shell 子进程
 （pi-ai）   （路径白名单） （PowerShell / cmd）
```

三条关键边界：

- **界面 ↔ 主进程**：界面没有任何 Node 能力，只能调用预加载脚本暴露的类型化 API。
- **主进程 ↔ Agent 宿主**：每个会话一个独立进程，崩溃或卡死不影响窗口和其他会话（ADR-0003）。
- **业务代码 ↔ pi**：只有 `runtime-pi` 包允许引用 pi，其他代码通过 `AgentRuntime` 接口使用（ADR-0004）。

---

## 4. 进程模型

详见 ADR-0003。

| 进程 | 数量 | 职责 | 不做什么 |
|---|---|---|---|
| 主进程 | 1 | 窗口、菜单、IPC 网关、会话调度、存储写入、配置、凭据、日志、更新 | 不运行 agent 循环、不执行工具 |
| 渲染进程 | 1（每窗口） | 界面展示与交互 | 不访问文件系统、网络、密钥 |
| Agent 宿主 | 每个运行中会话 1 个 | agent 循环、工具执行、权限判断、检查点、上下文管理 | 不直接写数据库、不持有其他会话的数据 |
| Shell 子进程 | 按需 | 执行命令 | 不继承敏感环境变量 |

### 4.1 生命周期

- 会话开始运行时，会话管理器用 `utilityProcess.fork()` 创建 Agent 宿主，通过 MessagePort 建立通道，完成协议版本握手。
- 会话空闲超过一段时间（可配置）后回收进程；再次运行时重新创建，并从事件日志恢复上下文。
- 宿主崩溃时，主进程记录 `session.crashed` 事件，界面提示用户，可从最后一个完整事件处恢复。
- 设置并发上限（默认 3 个运行中的会话），超出时排队。

### 4.2 为什么存储放在主进程

数据库只有主进程一个写入方，避免多进程并发写入带来的锁竞争和一致性问题。Agent 宿主产生的事件发给主进程，由主进程按顺序落库后再转发给界面。主进程中的写入均为小批量追加，并开启 WAL 模式；耗时的查询（如全文搜索）后续放到专门的工作进程。

---

## 5. 模块划分

采用 pnpm workspace 的 monorepo（ADR-0015），依赖方向自上而下，禁止反向引用：

```
apps/desktop            Electron 应用（main / preload / renderer / agent-host 入口）
  │
  ├─ packages/ui         界面组件、设计令牌
  ├─ packages/i18n       文案资源与工具函数
  │
  ├─ packages/runtime-pi pi 适配器（唯一可引用 pi 的包）
  ├─ packages/tools      内置工具实现
  ├─ packages/skills     Skill 解析、索引与按需加载
  ├─ packages/mcp        MCP 客户端、连接管理与工具适配
  ├─ packages/shell      Shell 适配器（PowerShell / cmd / bash / zsh）
  ├─ packages/checkpoint 检查点实现
  ├─ packages/storage    存储接口与 SQLite 实现、迁移脚本
  │
  ├─ packages/core       领域类型、AgentRuntime 接口、权限引擎、路径校验
  └─ packages/protocol   IPC 协议与事件定义（zod schema + TS 类型）
```

- `protocol` 和 `core` 不依赖任何 Electron、Node 特有 API 以外的第三方运行时，可以独立做单元测试。
- 用 ESLint 的依赖边界规则在 CI 中强制约束，例如禁止 `packages/tools` 引用 `@earendil-works/*`。

### 5.1 与逻辑分层的对应

以下六层是逻辑视图，用于理解职责划分，不按层拆分包：

| 逻辑层 | 职责 | 对应的包 / 模块 |
|---|---|---|
| 应用交互层 | 界面、可视化 | `apps/desktop/renderer`、`packages/ui`、`packages/i18n` |
| 任务编排层 | 多 Agent 委派、以后的工作流与调度 | `packages/core`（RunSupervisor、委派原语） |
| Agent 运行层 | Agent 循环、上下文、状态、工具流水线 | `packages/core`（RunEngine 等）、`packages/runtime-pi` |
| 能力层 | Tools、Skills、MCP | `packages/tools`、`packages/skills`、`packages/mcp`、`packages/shell` |
| 模型层 | 模型接入、能力描述、备用与辅助模型 | `packages/runtime-pi`（经 pi-ai）、`packages/core`（ModelProfile） |
| 基础设施层 | 存储、检查点、日志、IPC | `packages/storage`、`packages/checkpoint`、`packages/protocol`、主进程服务 |

权限、安全、可观测性、配置是横切关注点，分别由 `core` 的权限引擎、主进程的凭据与日志服务、`protocol` 中的事件与 trace 字段承担。

界面层的会话详情统一由右侧工作台承载：对话只保留摘要，文件改动、子 Agent、计划、检查器、活动等内容点击后在右侧标签中展开；新增面板通过 `apps/desktop/src/renderer/SessionPanels.tsx` 的注册表接入。交互细则见[视觉规范 2.1](design/visual-style.md#21-右侧工作台会话详情收纳区)。

---

## 6. Agent 运行时抽象

详见 ADR-0004、ADR-0016 和 [Agent Runtime 详细设计](design/agent-runtime.md)。

- **Agent 定义**（AgentDefinition）：可保存、可版本化的 Agent 模板（指令、模型、工具、权限、限额、上下文策略）。内置 Agent 与用户 Agent 结构相同。
- **运行**（AgentRun）：某个 Agent 定义的某个版本在会话中的执行实例；会话可包含多个运行，运行之间可以有父子关系。
- Agent 宿主内由 `RunSupervisor` 管理运行，每个运行由 `RunEngine` 编排：上下文组装、模型循环、工具流水线、钩子、事件输出。
- 底层 `AgentRuntime` 接口是平台与引擎之间唯一的边界（ADR-0023）。引擎只负责模型循环与模型通信，首选 pi 适配器（`packages/runtime-pi`），测试与界面开发用 `FakeRuntime`；工具执行由我们自己的工具流水线完成。
- 完整接口见详细设计第 17 节。

---

## 7. 事件模型

详见 ADR-0005。所有会话活动都表示为事件，追加写入事件日志。

### 7.1 事件信封

```ts
interface EventEnvelope<T extends EventType = EventType> {
  v: 1                     // 事件 schema 版本
  sessionId: string
  runId: string            // 所属运行
  parentRunId?: string     // 父运行（多 Agent）
  seq: number              // 会话内单调递增，由主进程分配
  ts: number               // 毫秒时间戳
  turnId?: string          // 一次用户提问到 agent 结束为一轮
  stepId?: string          // 一次模型调用及其工具调用为一步
  type: T
  payload: EventPayload[T]
}
```

### 7.2 事件类型

| 分类 | 事件 | 说明 |
|---|---|---|
| 会话 | `session.created` `session.renamed` `session.crashed` `session.archived` | 生命周期 |
| 运行 | `run.created` `run.state.changed` `run.disposed` `run.delegated` `run.child.completed` | 运行生命周期与委派 |
| 步骤 | `step.started` `step.completed` | 每次模型调用的边界 |
| 轮次 | `turn.started` `turn.completed` `turn.aborted` `turn.failed` | 一次任务的边界 |
| 消息 | `message.user` `message.assistant.delta` `message.assistant.completed` `message.reasoning.delta` | 文本流；delta 不落库，只落 completed |
| 工具 | `tool.requested` `tool.started` `tool.output.delta` `tool.completed` `tool.failed` | 工具调用全过程 |
| 审批 | `approval.requested` `approval.resolved` | 含决策来源（用户或规则） |
| 改动 | `file.changed` | 引用改动记录 id，不内嵌文件内容 |
| 检查点 | `checkpoint.created` `checkpoint.restored` | |
| 用量 | `usage.reported` | token 数、耗时 |
| 其他 | `turn.limit_reached` `context.compacted` `model.fallback` `model.retry` `tool.cancelled` | 详见 Agent Runtime 设计第 12 节 |

### 7.3 规则

- **落库粒度**：增量事件（`*.delta`）只用于实时显示，不写数据库；对应的完成事件写入完整内容，避免数据库膨胀。
- **断线恢复**：界面重载后携带最后的 `seq` 订阅，主进程从数据库补发缺失事件，再继续推送实时事件。
- **投影**：界面的消息列表、会话状态由事件归约（reduce）得出，归约函数放在 `core`，界面和测试共用。
- **兼容**：新增事件类型或字段只能向后兼容地追加；不兼容变化需要提升 `v` 并提供迁移。

---

## 8. 核心流程

### 8.1 执行一次任务

```
用户输入
  → 渲染进程 session.prompt
  → 主进程：落库 message.user，确保 Agent 宿主在运行
  → 宿主：创建检查点（轮次起点），调用 RuntimeSession.prompt
  → 模型流式返回 → 宿主发出事件 → 主进程分配 seq、落库、转发界面
  → 模型请求工具 → beforeToolCall → 权限引擎判定（见第 10 节）
      ├ allow → 执行工具
      ├ deny  → 返回拒绝原因给模型
      └ ask   → approval.requested → 界面 → 用户决定 → approval.resolved
  → 工具结果回到 agent 循环，进入下一轮推理
  → 模型给出最终回复 → turn.completed
```

### 8.2 停止

用户点击停止 → 主进程发送 `abort` → 宿主中止模型请求、结束正在运行的命令进程树 → 发出 `turn.aborted`。未完成的工具调用标记为已取消。

### 8.3 回退

见第 11 节。

### 8.4 恢复

应用重启或宿主被回收后，再次运行会话时，宿主从事件日志重建 `CanonicalMessage` 历史，交给 `AgentRuntime` 继续对话。

---

## 9. 工具系统

### 9.1 工具注册表

工具以统一结构注册，与 pi 无关：

```ts
interface ToolDefinition<I = unknown, O = unknown> {
  name: string
  description: string                   // 给模型看的说明（英文，模型理解更稳定）
  inputSchema: JsonSchema               // 参数定义
  category: 'read' | 'write' | 'execute' | 'network' | 'delegate'
  execute(input: I, ctx: ToolContext): AsyncIterable<ToolProgress> | Promise<O>
  describeForApproval?(input: I, ctx: ToolContext): Promise<ApprovalPreview>
}
```

`ToolContext` 提供工作区根目录、路径校验函数、检查点接口、取消信号、日志等，工具不能绕过它直接访问外部资源。

### 9.2 第一版工具

| 工具 | 类别 | 说明 |
|---|---|---|
| `read_file` | read | 支持按行范围读取，大文件自动分段 |
| `list_dir` | read | 尊重 `.gitignore`，限制深度和数量 |
| `search` | read | 基于随应用打包的 ripgrep |
| `write_file` | write | 新建或覆盖，审批时附 diff 预览 |
| `edit_file` | write | 基于原文片段的精确替换，失败时返回明确原因 |
| `run_command` | execute | 见 9.3 |

第一版只包含上表。后续已加入后台命令、Skills、MCP 工具与多 Agent 委派（ADR-0017、ADR-0030）；
网页抓取仍未实现。

### 9.3 命令执行

详见 ADR-0012。

- 通过 `packages/shell` 的 Shell 适配器执行，工作目录固定为工作区根目录。
- Windows 默认 PowerShell 5.1，检测到 PowerShell 7（`pwsh.exe`）时优先使用；可在设置中切换为 cmd。
- PowerShell 以 `-NoProfile -NonInteractive` 启动，命令通过 `-EncodedCommand` 传入以避免转义问题，并在前置脚本中把输出编码设为 UTF-8，防止中文乱码。
- 默认超时 120 秒（可配置），超时后结束整个进程树（Windows 使用 Job Object 或 `taskkill /T`）。
- 输出流式推送到终端面板；返回给模型时保留开头和结尾，中间截断，并注明截断位置。
- 子进程环境变量经过清洗，移除 API Key 和应用内部变量。
- 不支持需要交互输入的命令；如检测到长时间无输出，提示用户可能在等待输入。

### 9.4 工具输出预算

每个工具的返回结果有长度上限，上限根据当前模型的上下文窗口动态计算（见第 13 节）。被截断的内容可以通过再次调用工具分段获取。

---

## 10. 权限与审批

详见 ADR-0007。

### 10.1 规则模型

```ts
interface PermissionRule {
  id: string
  scope: 'global' | 'project' | 'session'
  effect: 'allow' | 'ask' | 'deny'
  match: {
    tool?: string | string[]           // 工具名
    category?: ToolCategory[]          // 工具类别
    path?: string[]                    // glob，相对工作区，如 "src/**"、"**/.env*"
    command?: string[]                 // 命令匹配模式，如 "npm test"、"git status*"
  }
  source: 'preset' | 'user' | 'approval' // 来自预设、用户手动配置、或审批时勾选"始终允许"
}
```

### 10.2 判定顺序

1. **强制拦截**：危险命令、项目目录外的路径、敏感文件（如 `.env`、私钥），无论规则如何都至少为 `ask`，部分直接 `deny`。“完全访问”模式跳过这一步（计划模式除外，ADR-0048）。
2. 收集所有匹配的规则，按 `deny > ask > allow` 取最严格的结果。
3. 范围优先级 `session > project > global` 只用于同等效果时的展示与管理，不允许低范围的 `allow` 覆盖高范围的 `deny`。
4. 无规则匹配时，按工具类别的默认值：read 放行，write、execute、network 询问。

### 10.3 预设

"只读""询问""自动""完全访问"四种模式。前三种只是预设规则，切换模式即替换预设规则集，用户自定义规则保留。“询问”模式的预设为空，即按类别默认值，这样审批时“始终允许”生成的 `allow` 规则才能生效。

“完全访问”（ADR-0048）的预设是一条匹配所有调用的 `allow`，并让宿主跳过除计划模式外的强制拦截；用户自定义的 `deny` 规则与只读 Agent 的预设仍然生效，保存的 `ask` 规则按放行处理。宿主通过 `host.init` 与 `host.permissions.update` 的 `permissionMode` 得知当前模式，切换后运行中的会话立即生效。模式不改变沙箱档位。

### 10.4 审批交互

- 审批请求包含：工具名、参数、预览（diff 或完整命令）、匹配到的规则、判定理由。
- 用户可选：允许一次、本会话始终允许、本项目始终允许、拒绝（可附说明反馈给模型）。
- 等待审批时 agent 暂停，会话状态为 `waiting_approval`；应用重启后未决审批视为取消。

### 10.5 局限说明

危险命令识别基于模式匹配，可以被刻意绕过（例如通过脚本间接执行）。它是防误操作的安全网，不是安全边界；真正的隔离要靠后续的沙箱（第 17 节）。

---

## 11. 检查点与撤销

详见 ADR-0008。

### 11.1 两层机制

| 层 | 粒度 | 实现 | 用途 |
|---|---|---|---|
| 改动记录 | 文件和块 | 写文件类工具执行前后计算 diff，按块存入数据库；文件内容存入内容寻址的 blob 存储 | diff 展示、整文件或按块撤销 |
| 检查点 | 整个工作区 | 应用数据目录中的影子 Git 仓库（`--git-dir` 指向应用目录，`--work-tree` 指向项目），不触碰用户自己的 `.git` | 回退到任意轮次或命令之前，覆盖命令造成的任意改动 |

### 11.2 何时创建检查点

- 每轮任务开始时。
- 每次执行 `run_command` 之前（命令可能修改任何文件）。
- 写文件类工具不单独创建检查点，依靠改动记录即可精确撤销。

### 11.3 回退

- 用户选择某个检查点 → 预览将被恢复的文件列表 → 确认后恢复工作区，并写入 `checkpoint.restored` 事件。
- 可选择是否同时截断对话到该位置（即从那一步重新开始）。
- 恢复前自动再创建一个检查点，保证回退本身也可撤销。

### 11.4 约束

- 影子仓库遵循项目的 `.gitignore`，并额外排除 `node_modules` 等大目录；超大文件跳过并在界面提示。
- 检查点按会话保留，提供清理策略（如保留最近 N 天或总大小上限）。
- 大型仓库上的快照性能需要在 M0 预研中验证（第 27 节）。

---

## 12. 模型接入

详见 ADR-0011、ADR-0021。

### 12.1 抽象

```ts
interface ProviderConfig {
  id: string
  kind: 'openai' | 'anthropic' | 'gemini'  // 接口格式（ADR-0021），每种都可自定义 baseUrl
  displayName: string
  baseUrl: string
  credentialRef?: string          // 指向凭据服务中的条目，不保存明文
  models: ModelProfile[]
}

interface ModelProfile {
  id: string                      // 提供方的模型名
  contextWindow: number
  maxOutputTokens: number
  supportsTools: boolean
  supportsParallelToolCalls: boolean
  supportsReasoning: boolean
  verifiedAt?: number             // 最近一次能力探测时间
}
```

### 12.2 首批提供方

| 提供方 | 接入方式 | 注意事项 |
|---|---|---|
| DeepSeek | OpenAI 兼容接口，用户填写 API Key | 需验证推理类模型的思考内容字段和工具调用在 pi-ai 下的兼容性 |
| Anthropic | `anthropic` 格式，用户填写 API Key | 推理内容与缓存用量按 Anthropic 格式转换 |
| OpenAI | `openai` 格式，用户填写 API Key | |
| Google Gemini | `gemini` 格式，用户填写 API Key | 推理内容按 Gemini 格式转换 |

三种格式都可以修改 `baseUrl`，用于兼容服务或代理（ADR-0021）。

具体 baseUrl 和模型名以各自官方文档为准。

添加供应商时从服务目录选择（ADR-0050）：内置目录（`@cairn/core` 的 `PROVIDER_TEMPLATES`）按模型厂商、
聚合平台与中转、本机运行分组，除上表外还有通义千问、Kimi、智谱 GLM / Z.ai、MiniMax、火山方舟、xAI、
OpenRouter、SiliconFlow、Vercel AI Gateway、Ollama、LM Studio，预填地址、接口格式与兼容参数，用户只需
填 Key。插件功能已于 2026-12-05 整体移除（ADR-0050 / 0057），目录只包含内置模板；
“自定义”仍可接入任意兼容地址。目录项显示图标，
默认是服务网站的图标（favicon），由主进程下载并缓存。

### 12.3 能力探测

- 设置页提供"测试连接"：检查连通性、发送一次带工具定义的请求，验证模型能否返回合法的工具调用。
- 探测结果写入 `ModelProfile`；不支持工具调用的模型在选择时给出明确提示，并只能用于纯对话。

---

## 13. 上下文管理

- **预算**：按 `ModelProfile.contextWindow` 为系统提示词、历史、工具结果和输出预留空间。
- **系统提示词分层**：内置基础提示词 + 项目说明（读取项目根目录的 `AGENTS.md`，如存在）+ 用户在设置中的自定义说明。
- **工具结果截断**：见 9.4。
- **压缩**：历史接近上限时，把较早的轮次总结为摘要，原始事件仍保留在日志中，只是不再全部发送给模型。压缩本身记录为事件，便于追溯。
- **回复语言**：提示词要求模型使用用户提问的语言回复。
- **需求澄清**：基础提示词要求模型在需求不清楚时先提问，不要猜测。

---

## 14. 数据存储

详见 ADR-0006。

### 14.1 存放位置

| 内容 | 位置（Windows） |
|---|---|
| 数据库 | `%APPDATA%\Cairn\data\cairn.db` |
| blob（文件内容快照） | `%APPDATA%\Cairn\data\blobs\` |
| 检查点影子仓库 | `%APPDATA%\Cairn\checkpoints\<项目 id>\` |
| 配置 | `%APPDATA%\Cairn\settings.json` |
| 日志 | `%APPDATA%\Cairn\logs\` |

默认不在用户项目目录里写入任何文件。

### 14.2 主要表

| 表 | 内容 |
|---|---|
| `schema_meta` | 当前 schema 版本 |
| `projects` | 项目 id、名称、路径、创建时间 |
| `sessions` | 会话 id、项目 id、工作区路径、标题、状态、模型、时间 |
| `agent_definitions` | `(id, version)` 主键、来源、结构化定义（JSON）、时间 |
| `agent_runs` | 运行 id、会话 id、Agent 定义 id 与版本、父运行 id、状态、限额 |
| `run_snapshots` | 运行 id、轮次 id、规范化消息历史快照（用于加速恢复） |
| `session_view_snapshots` | 会话 id、`seq`、归约器版本与 `SessionView` JSON（ADR-0064；每个会话最新一份，可随时丢弃） |
| `events` | `(session_id, seq)` 主键、`run_id`（带索引）、类型、版本、时间、payload（JSON） |
| `file_changes` | 改动 id、会话、轮次、路径、变更类型、前后 blob 哈希 |
| `hunks` | 改动 id、块序号、起止行、状态（pending / accepted / reverted） |
| `checkpoints` | 检查点 id、会话、轮次、影子仓库提交 id、原因 |
| `permission_rules` | 见 10.1 |
| `provider_configs` | 见 12.1（不含明文密钥） |

### 14.3 约定

- 会话区分 `projectPath`（用户的项目）和 `workspacePath`（agent 实际工作的目录）。第一版两者相同；引入 git worktree 后，`workspacePath` 指向独立的工作树，数据结构无需改动。
- 启动时检查 schema 版本，按顺序执行迁移脚本；迁移前自动备份数据库文件。
- 存储通过 `SessionStore` 等接口访问，SQLite 引擎（better-sqlite3 或 Node 内置 `node:sqlite`）在 M0 预研后确定。

---

## 15. 进程间通信协议

详见 ADR-0009。

### 15.1 原则

- 所有消息在 `packages/protocol` 中用 zod 定义，同时导出 TS 类型；收发两端都做运行时校验。
- 两类通信：**请求/响应**（带 id，可超时）和**事件流**（单向推送）。
- 建立连接时交换协议版本，不兼容时拒绝连接并给出明确错误。

### 15.2 渲染进程 ↔ 主进程（主要接口）

| 名称 | 类型 | 说明 |
|---|---|---|
| `project.open` / `project.list` | 请求 | 打开（系统对话框）和列出项目 |
| `session.create` / `session.list` / `session.rename` / `session.archive` | 请求 | 会话管理 |
| `session.prompt` | 请求 | 发送用户输入 |
| `session.abort` | 请求 | 停止当前轮次 |
| `session.subscribe` | 请求 | 携带 `afterSeq` 订阅事件，返回补发数据；可选返回 `snapshot`（ADR-0064），此时 `events` 只含快照之后的事件 |
| `session.events` | 事件流 | 事件推送 |
| `approval.resolve` | 请求 | 回复审批 |
| `changes.list` / `changes.revert` | 请求 | 查看和撤销改动 |
| `checkpoint.list` / `checkpoint.preview` / `checkpoint.restore` | 请求 | 查看、预览和恢复检查点 |
| `settings.get` / `settings.update` | 请求 | 读写配置，不返回明文密钥 |
| `credentials.set` / `credentials.delete` / `credentials.status` | 请求 | 只能写入和查询是否存在，不能读出 |
| `provider.test` | 请求 | 能力探测 |

### 15.3 主进程 ↔ Agent 宿主

| 名称 | 方向 | 说明 |
|---|---|---|
| `host.init` | 主 → 宿主 | 会话配置、历史、规则、解析好的模型凭据 |
| `host.prompt` / `host.abort` / `host.shutdown` | 主 → 宿主 | 控制 |
| `host.event` | 宿主 → 主 | 运行时事件（无 seq，由主进程分配） |
| `host.approval.request` | 宿主 → 主 | 需要用户审批 |
| `host.approval.response` | 主 → 宿主 | 审批结果 |
| `host.heartbeat` | 双向 | 检测卡死 |

---

## 16. 配置与凭据

详见 ADR-0010。

### 16.1 配置

- `settings.json` 带 `version` 字段，启动时按版本执行迁移，迁移前备份。
- 用 zod 校验，非法字段回退到默认值并记录警告，不让坏配置导致无法启动。

### 16.2 凭据

```ts
interface CredentialProvider {
  readonly kind: 'local-key'       // 后续可加 'relay'、'oauth'
  resolve(ref: string): Promise<ResolvedCredential>
}
```

- 第一版只实现 `local-key`：密钥优先用 Electron `safeStorage` 加密后保存（Windows 下基于 DPAPI）；
  系统加密不可用时回退到本机应用数据文件编码（ADR-0051，详见 [凭据存储](dev/credentials.md)）。
  不再因 Linux 缺少密钥环而拒绝保存（ADR-0040 已取代）。
- 密钥只在主进程解密，在 `host.init` 时通过 MessagePort 传给对应会话的宿主进程；不写入环境变量、不进入日志、不传给渲染进程。

---

## 17. 安全设计

| 威胁 | 措施 |
|---|---|
| 渲染进程被注入脚本 | `contextIsolation`、`sandbox`、禁用 `nodeIntegration`、严格 CSP、只暴露白名单 API；Markdown 渲染时清洗 HTML |
| agent 访问项目外的文件 | 路径规范化后校验必须位于工作区内；处理 `..`、符号链接、Windows 盘符、大小写、`\\?\` 前缀、目录联接 |
| agent 读取敏感文件 | 内置敏感路径规则（`.env*`、私钥、云凭据目录）默认需审批 |
| 危险命令 | 强制审批（见 10.2、10.5） |
| 密钥泄露 | 只在主进程解密；清洗子进程环境变量；日志自动脱敏 |
| 提示注入（项目文件、命令输出中夹带指令） | 工具结果标注为数据；高风险操作始终经过权限引擎，不因模型"声称已获授权"而放行 |
| 数据篡改 | 数据库和配置只由主进程写入；渲染进程无法直接调用存储 |
| 命令越界执行 | 三平台均启用命令级沙箱：Windows 默认 `restricted-token`（受限令牌 + 低完整性 + 工作区 ACL + Job Object，ADR-0034；AppContainer 仅作实验档位），macOS 用 Seatbelt（`/usr/bin/sandbox-exec`，ADR-0055），Linux 用 Landlock + seccomp（随包 `cairn-linux-sandbox`，内核 5.19+，ADR-0054）。工作区外写入默认被拒绝 |
| 误以为沙箱等于安全边界 | Windows 受限令牌档不隔离网络，界面、审批、事件与诊断统一标注“网络未隔离”；macOS/Linux 读取不受限且同用户本地 Mach/Unix IPC 不在隔离范围内；沙箱不可用时失败关闭，除非用户显式改为逐次询问并批准后标注“未沙箱化” |
| 更新包被替换或降级 | 更新源必须公开只读 HTTPS；校验 SHA-512、大小与发布者签名，`allowDowngrade=false`；升级前备份数据库/设置/凭据元数据，`SchemaTooNew` 阻断降级（ADR-0036） |
| 未签名分发被误认为已验证发布者 | beta 安装包明确标注 unsigned 与 SmartScreen 预期；stable 必须完成 Authenticode 签名与 `signtool verify`，发布说明不得承诺“无警告”（M5-08、M5-10） |

---

## 18. 平台策略

首发 Windows，从第一版起遵守：

- 路径一律用 Node `path` 处理；比较路径前统一规范化，Windows 下忽略大小写。
- 命令执行通过 Shell 适配器，不在业务代码中出现特定 shell 语法。
- ripgrep 等外部二进制按平台打包，不依赖用户本机安装。
- 换行符：读取时识别 CRLF/LF，写入时保持文件原有换行风格。
- 文件编码：默认 UTF-8，检测到 BOM 时保留；其他编码在读取时提示。
- CI 在 Windows、macOS 与 Linux 三个运行器上执行测试、构建、打包校验与冒烟（M6-07，
  ADR-0043）；Playwright e2e 覆盖 Windows 与 Linux，macOS 以打包冒烟与手工矩阵补齐。

---

## 19. 国际化

详见 ADR-0013。

- 使用 i18next + react-i18next，资源放在 `packages/i18n/locales/{zh-CN,en-US}/`，按命名空间拆分。
- 组件只引用 key，禁止硬编码文案（ESLint 规则检查）。
- 首次启动跟随系统语言，非中文系统默认英文；设置中可切换，即时生效。
- 主进程的菜单、对话框、通知、错误提示共用同一套资源。
- 错误以错误码在进程间传递，由界面按当前语言翻译，避免把某种语言的字符串写进日志和协议。
- 日期、数字用 `Intl` 格式化。
- CI 检查两种语言的 key 完全一致。
- 给模型的工具说明和系统提示词使用英文（模型理解更稳定），回复语言跟随用户。

---

## 20. 可观测性与诊断

- 结构化日志（JSON 行），按进程区分，按大小轮转；统一脱敏函数处理密钥、令牌和用户主目录路径。
- 活动中心、运行检查器与上下文用量帮助理解 Agent 行为；日志写在应用数据目录的 `logs/` 下。
- **诊断包（M11-08）**：设置 → 关于与 macOS 帮助菜单可导出本地 zip，包含版本/构建、沙箱能力、设置摘要、MCP 状态、最近 2 MB 日志、一次运行时采样与存储统计；白名单式组装，统一脱敏，不含会话与记忆正文、API Key 或完整 MCP 命令参数，也**不上传**。
- 记忆正文属于用户数据，默认仅在应用内可见，删除会话或项目时按存储策略级联删除（M7-05）。
- 默认不上传任何遥测数据；如后续需要，必须显式征得用户同意（opt-in）。

---

## 21. 错误处理与恢复

| 场景 | 处理 |
|---|---|
| 模型请求失败（网络、限流、5xx） | 指数退避重试，次数可配置；最终失败记为 `turn.failed`，界面可一键重试 |
| 模型返回非法工具调用 | 将校验错误作为工具结果返回给模型，让其修正；连续失败超过阈值则终止本轮 |
| 工具执行异常 | 记为 `tool.failed`，错误信息返回模型 |
| 宿主进程崩溃或心跳超时 | 记为 `session.crashed`，结束残留子进程，提示用户从最后完整事件恢复 |
| 主进程退出 | 结束所有宿主和子进程；未完成轮次在下次启动时标记为中断 |
| 数据库迁移失败 | 恢复迁移前备份，提示用户并记录错误日志 |

agent 循环设置最大步数和单轮最长时间，防止无限循环。

---

## 22. 性能

- 流式文本增量在主进程合并后按帧率（约 30 次/秒）推送界面，避免频繁渲染。
- **消息列表虚拟滚动（M11-02）**：按轮次虚拟化，只渲染视口附近的轮次；`TurnRail` 与 `FindBar` 改为基于会话数据定位，可跳到未渲染轮次。DOM 节点数与会话长度基本无关。
- **会话投影快照（ADR-0064）**：根轮结束后防抖缓存 `SessionView`（新增 ≥ 200 条事件才重写）；打开会话时先返回快照，再补发快照之后的事件。快照版本/结构不匹配、损坏或编辑/重新生成/删除本轮时自动失效并回退全量归约；事件日志仍是唯一事实来源。
- **无轮询**：后台命令输出由主进程按 100 ms / 8 KB 合并推送；渲染层计时器共享 `useTicker`，窗口隐藏时暂停；空闲时没有固定间隔 IPC。
- 长工具输出折叠显示；大文件 diff 懒加载，超大文件只显示摘要。
- 宿主进程按需启动、空闲回收，控制内存占用。
- 启动时只加载会话列表，会话内容在打开时再读取。
- 性能门禁：`pnpm test:perf` 对启动、会话列表、事件读取、投影归约与并发运行记录基线（`scripts/perf-baseline.json`，基线 × 1.5）；长会话 e2e 与同步夹具见 `apps/desktop/e2e/` 与 `docs/plan/m11-baseline.md`。

---

## 23. 测试策略

| 层次 | 内容 | 工具 |
|---|---|---|
| 单元 | 权限引擎、路径校验、事件归约、协议 schema、迁移脚本 | Vitest |
| 契约 | pi 适配器在固定输入下的事件输出；用于 pi 升级回归 | Vitest + 录制的模型响应 |
| 集成 | Agent 宿主 + 工具 + 存储，使用 `FakeRuntime` 或录制回放的模型 | Vitest |
| 端到端 | 启动真实 Electron 应用，完成典型任务流程 | Playwright（Electron 支持） |
| 平台 | Windows 上的命令执行、编码、路径、进程树结束 | Windows CI 运行器 |

真实模型的测试只在本地或手动触发的流水线中运行，避免在 CI 中消耗密钥。

---

## 24. 构建、发布与更新

- **构建**：electron-vite 产出 `out/main`、`out/preload`、`out/renderer`、`out/bin` 与
  `out/build-info.json`（版本、通道、提交 SHA、构建时间、Electron/Node 版本）。版本以根
  `package.json` 为唯一来源，CI 用 `check:version` 校验。
- **打包**：先 staging，再由 electron-builder 26.18.0 生成 Windows x64 按用户 NSIS
  （`perMachine=false`，不要求管理员，可修改安装目录，保留用户数据）；M6-02 起 macOS 在
  macOS 主机上产出 arm64/x64 的 DMG 与 ZIP（ADR-0041），M6-03 起 Linux 产出 x64 的
  AppImage 与 deb（ADR-0042）。工作区 `node_modules`、测试、e2e、
  spikes、源码与 source map 不进入安装包（ADR-0035）。
- **原生模块**：`better-sqlite3`、`koffi` 等按 Electron 版本准备，运行时外部依赖由 staging
  `package.json` 白名单控制；`@vscode/ripgrep` 二进制复制到 `out/bin/`（Windows 为
  `rg.exe`，macOS/Linux 为 `rg`）。
- **随包 MinGit**：固定 MinGit `2.56.0.4` 与 SHA-256，构建时下载、裁剪、校验；安装版优先使用
  本机 Git，没有可用 Git 时用随包产物建立检查点。GPLv2 全文、源码地址与第三方声明随包分发
  （`THIRD_PARTY_NOTICES.txt`、`license-exceptions.json`）。
- **命令沙箱**：Windows 默认受限令牌档（ADR-0034）；macOS 用 Seatbelt（ADR-0055）；Linux 用
  Landlock + seccomp（ADR-0054，随包 `cairn-linux-sandbox` 包装器，内核 5.19+）；设置页、审批卡片与
  终端标记显示实际档位；受限令牌明确标注网络未隔离。沙箱不可用的环境返回能力原因并默认失败关闭，
  仅在用户改为逐次询问并批准后才在沙箱外运行并标注“未沙箱化”。
- **自动更新**：electron-updater 6.8.11 + 公开只读 HTTPS 源；检查 → 下载 → 校验
  （SHA-512、大小、发布者签名）→ 重启安装。运行中任务、待审批与检查点恢复期间禁止静默重启；
  不提供二进制降级，升级前备份，`SchemaTooNew` 阻断降级（ADR-0036）。Windows 可以原地更新；
  macOS/Linux 只检查版本并在左栏给出下载页入口，由用户手动安装，不做原地下载与签名校验。
- **代码签名与发布**：`.github/workflows/release.yml` 在标签构建时按平台并行构建
  （Windows NSIS、macOS DMG/ZIP、Linux AppImage/deb），各自生成 `latest*.yml`/`beta*.yml`
  与校验和，再由 `assemble` 合并、`publish` 一次上传；证书只来自 CI secrets。Windows 使用
  Authenticode，macOS 使用 Developer ID 与 notarytool，Linux 以 SHA-256 与 HTTPS 更新源为
  完整性边界（ADR-0042、ADR-0043）。macOS beta 在没有 Developer ID 时使用 ad-hoc 签名，
  bundle 签名必须有效，发布说明标注“未公证”；Windows beta 的签名失败会显式降级为
  unsigned 并标注（ADR-0049）。Windows/macOS 的 stable 未满足签名要求会被门禁阻塞（M5-08）。
- **验收**：单元/集成/组件测试 + 构建产物 e2e（55 项）+ 已打包应用 e2e（安装形态冒烟与发布
  全流程）+ NSIS 安装/卸载/重装验收（`pnpm acceptance:installed`）+ 三平台 CI 与打包冒烟。
  干净 VM、标准用户与 SmartScreen 的人工矩阵见 [M5 发布验收报告](plan/m5-report.md)。
- **依赖许可证**：CI 中检查，只允许 MIT、Apache-2.0、BSD、ISC 等宽松许可证（ADR-0014）；
  GPL 组件只以独立程序形式随包，不链接进 Cairn 代码。

---

## 25. 仓库结构

```
Cairn/
├── apps/
│   └── desktop/
│       ├── src/
│       │   ├── main/          # 主进程：窗口、IPC 网关、会话管理、存储服务、凭据
│       │   ├── preload/       # contextBridge 类型化 API
│       │   ├── agent-host/    # Agent 宿主进程入口
│       │   └── renderer/      # React 界面
│       └── electron-builder.yml
├── packages/
│   ├── protocol/              # IPC 协议与事件 schema
│   ├── core/                  # 领域类型、AgentRuntime 接口、权限引擎、路径校验、事件归约
│   ├── runtime-pi/            # pi 适配器
│   ├── tools/                 # 内置工具
│   ├── skills/                # Skill 解析与加载
│   ├── mcp/                   # MCP 客户端与工具适配
│   ├── shell/                 # Shell 适配器
│   ├── checkpoint/            # 检查点
│   ├── storage/               # 存储接口；sqlite/storage.ts 是组合门面，各表仓储在 sqlite/repositories/
│   ├── i18n/                  # 文案资源
│   └── ui/                    # 界面组件与设计令牌
├── docs/
│   ├── architecture.md
│   └── adr/
├── scripts/                   # 许可证检查、i18n 检查等
├── pnpm-workspace.yaml
└── package.json
```

---

## 26. 里程碑

| 阶段 | 内容 | 完成标准 |
|---|---|---|
| **M0 基础** | monorepo 与依赖边界、协议包、事件模型与归约、存储与迁移、进程模型（主进程 + 宿主）、`AgentRuntime` 接口与 `FakeRuntime`、日志、i18n 骨架、Windows CI；完成第 27 节的技术预研 | 用 `FakeRuntime` 跑通"输入 → 事件 → 落库 → 界面显示 → 重启后恢复" |
| **M1 最小可用** | pi 适配器、DeepSeek 接入、6 个内置工具、权限引擎与审批、PowerShell 执行、基础检查点 | 用 DeepSeek 完成一个真实的改代码并运行测试的任务，可回退 |
| **M2 可审阅** | 能力探测、设置页、工具卡片、diff 视图（整文件接受/撤销）、终端输出面板、检查点回退界面 | 两个模型可切换，所有改动可审阅、可撤销 |
| **M3 日常可用** | 项目与会话管理、Agent 管理界面、计划模式、会话要点、规则管理界面、上下文压缩、`AGENTS.md` 支持、Skills、MCP、辅助模型、诊断包、按块撤销 | 可以长期在真实项目中使用，可自定义 Agent 并接入外部工具 |
| **M4 进阶** | 多 Agent 委派（串行只读 → 并行只读 → 写入隔离）、运行树与检查器、活动中心；后台命令为收尾可选 | 多任务并行互不干扰：父子运行可追溯、可审批、可回退 |
| **M5 发布** | 命令沙箱、自动更新、签名与 Windows 安装包（附带精简版 MinGit 供检查点使用，ADR-0008） | 可以分发给他人安装（0.1.0 unsigned beta 已达成；stable 待签名、法务与干净 VM 矩阵） |
| **M6 跨平台与开源** | macOS、Linux 适配与打包，Linux 凭据存储处理，开源准备（许可证、贡献指南） | 三个平台可用，仓库可公开 |
| **M7 记忆与协作** | 跨会话记忆（会话 / 项目 / 全局严格隔离、提议与自动写入）、团队模板（审查循环、流水线、版本与桌面端编辑） | 记忆可见可控；两种协作模式端到端可用 |
| **M8 自动修复**（已移除） | 2026-12-08 起功能整体移除：不再监视 PR、不再创建修复会话、不再提供自动推送 | 仅保留历史会话记录与 CHANGELOG |
| **M9 定时任务与跨平台沙箱** | 应用内 Cron / 一次性调度、对话内 `schedule_*` 工具、无人值守会话与管理界面；macOS Seatbelt 与 Linux Landlock + seccomp 命令沙箱 | 到点自动发起会话、关闭期间不补跑；三平台命令沙箱语义与失败关闭对齐 |
| **M10 记忆补全** | 可纠正/钉选、自动提取（默认提议）、混合检索与核心+按需注入；ADR-0019 三层范围不变 | 中文检索离线可用；评价与投毒门禁通过（[设计](design/memory-completion.md)） |
| **M11 收敛与稳定** | 性能基线与门禁、长会话虚拟滚动与投影快照、轮询改推送、编码能力评测、大文件拆分、功能盘点、诊断包、0.2.0 发布准备 | 长会话三项指标达标；`test:perf` 门禁生效；评测基线可重复；非测试源文件 ≤ 800 行（豁免≤3）；诊断包可脱敏导出；发布 0.2.0 |
| **M12 稳定分发与可运维**（推进中） | 崩溃与启动失败兜底、安全模式与崩溃循环、存储完整性与恢复、`update.json` 诊断与文档/ADR 对齐、`read_file` 大文件概览与评测补齐 | 0.3.0 三平台可安装可升级；崩溃与存储异常可诊断、可恢复；更新与安装有真机证据；质量门禁不下降 |
| **M13 跨会话协作** | 跨会话消息信箱与事件、`send_message` 工具与收件箱注入、会话操作菜单自动处理开关、改动集冲突反馈与主工作区只读工具（[ADR-0067](adr/0067-session-collaboration.md)） | 同项目会话可异步互发消息并按需自动处理；合并冲突反馈给拥有改动集的会话，界面现有冲突解决不退化 |

各阶段的任务分解见 [`docs/plan/`](plan/)：[M0 基础](plan/m0.md)、[M1 最小可用](plan/m1.md)、[M2 可审阅](plan/m2.md)、[M3 日常可用](plan/m3.md)、[M4 多 Agent 协作](plan/m4.md)、[M5 发布](plan/m5.md)、[M6 跨平台与开源](plan/m6.md)、[M7 记忆与协作](plan/m7.md)、[M8 自动修复](plan/m8.md)、[M9 定时任务与跨平台沙箱](plan/m9.md)（[定时任务设计](design/scheduled-tasks.md)）、[M10 记忆补全](plan/m10.md)（[记忆补全设计](design/memory-completion.md)）、[M11 收敛与稳定](plan/m11.md)、[M12 稳定分发与可运维](plan/m12.md)、[M13 跨会话协作](plan/m13-session-collaboration.md)。

> 命名说明：`docs/plan/m13.md`（工具生态与工作流扩展，目标 0.4.0）是后续未开始的路线图草案；
> 本轮已实施的跨会话协作记录在 `docs/plan/m13-session-collaboration.md`。

> M5 状态（2026-11-10）：M5-00～M5-10 已实施，产出 unsigned beta；stable 的阻塞项、已执行的
> 自动化证据与未执行的干净 VM 矩阵见 [M5 发布验收报告](plan/m5-report.md) 与
> [发布前置条件](plan/m5-release-prerequisites.md)。

> M6 状态（2026-11-16）：M6-00～M6-08 已实施并合并，M6-10 完成验收、文档同步与分支清理
> （[M6 验收报告](plan/m6-report.md)）：三个平台的 CI 与打包路径在 PR #180 上全部通过，
> 仓库以 MIT + DCO 公开。stable 仍被 Windows/macOS 签名、公证、法务确认与干净 VM 矩阵阻塞，
> M6-09 因此明确延期（报告 §7）；macOS/Linux 的真机安装与更新演练未执行，不记为通过。

> M7 状态（2026-11-18）：M7-00～M7-09 已实施，跨会话记忆与团队模板（审查循环、流水线）
> 全部落地；团队模板的桌面端编辑、版本回退、复制与归档在 M7 之后补齐
> （[M7 验收报告](plan/m7-report.md) §5）。Agent / 团队试运行随后已从产品中移除。
> 团队模板已于 2026-12-05 从 git 记录恢复为内置模板（引用内置 Agent，不再依赖插件；
> ADR-0056 改为内置方案，ADR-0061 废弃）。数据库表与迁移保留。

> M8 状态（2026-12-08）：自动修复功能已整体移除；监视、修复会话、自动推送、GitHub/GitLab 服务与
> 相关 UI/协议/存储接口均已删除，数据库表由迁移清理。历史记录见 [M8 计划](plan/m8.md) 与
> [ADR-0045](adr/0045-auto-fix-push-boundary.md)。

> M9 状态（2026-12-02）：应用内定时任务与交互式 `schedule_*` 工具已实施（[ADR-0053](adr/0053-scheduled-tasks.md)、
> [M9 计划与验收](plan/m9.md)），仅在应用运行时调度、关闭期间不补跑、默认只读；macOS Seatbelt
> （[ADR-0055](adr/0055-macos-command-sandbox.md)）与 Linux Landlock + seccomp
> （[ADR-0054](adr/0054-linux-command-sandbox.md)）命令沙箱同期落地，补齐三平台命令隔离。

> M10 状态（2026-12-06）：记忆补全的 M10-01（可纠正、钉选、排序注入）、M10-02（回合后自动提取、默认提议、秘密/敏感过滤）、M10-03（FTS5 trigram 中文检索、core/recall 分层注入、`recall` 工具）与 M10-04（空闲巩固与衰减、eval 门禁、检查器溯源）已实施，见 [ADR-0062](adr/0062-memory-retrieval-and-extraction.md) 与
> [M10 计划](plan/m10.md)。三层范围仍由 ADR-0019 约束。

> M11 状态（2026-12-12）：0.2.0 已发布（`v0.2.0` tag + GitHub Release，三平台产物）；M11-01～M11-08 主体已合入，M11-02 §3 长会话指标已达标（见基线 §6），M11-07 所有者决定已逐条批准并执行（统一进度展示层、合并「运行」标签、按团队模板注册审查循环 / 流水线、清理孤儿组件与文档残留），M11-06 豁免清单已降至 3 条
>（`session-manager`、`host`、`startup`），`check:file-size` 验收满足计划门槛。**M11-09 已完成，M11-01～M11-09 全部收尾**：大库 0.1.x → 0.2.0 升级冒烟已完成（`storage-upgrade-smoke.test.ts`）；`smoke:installed` 仅 Windows、已由 0.2.0 release workflow 覆盖，`smoke:packaged` 与 `e2e:packaged` 三平台 CI；`session-list.large` 门禁已在 Linux 收紧到 100 ms，macOS / Windows 暂按 200 / 210 ms（CI 实测 149.2 / 195.7 ms，后续优化，见基线 §7）。macOS Developer ID 签名/公证按所有者无证书决策继续 ad-hoc。见
> [M11 计划](plan/m11.md)、[性能基线](plan/m11-baseline.md) §6/§7、[收尾状态](plan/m11-06-m11-09-status.md)。

> M12 状态（计划中，2026-12-14）：目标 **0.3.0**，主题为“稳定分发与可运维”。计划覆盖崩溃与启动失败兜底、
> 安全模式与崩溃循环、存储完整性与恢复、自动更新真实验收、macOS 签名与公证、干净 VM 安装矩阵，
> 以及 M11 的性能与评测遗留清零。所有者决策项（macOS 证书、Linux 更新范围、安全模式阈值、
> 无证书时是否 ad-hoc 发布）见 [M12 计划](plan/m12.md) §3.2。未开始实施，不记为通过。

> M13 状态（2026-12-19）：S-01～S-07 已实施（PR #539、#543～#547），跨会话消息信箱（迁移 0041）、
> 主进程消息服务与渲染命令、`send_message` 工具与收件箱注入、会话级
> `autoHandleInbox` 开关（迁移 0042）、改动集冲突反馈与 `read_main_file` 只读工具（迁移 0043）全部落地；
> 后续界面精简移除右侧工作台「会话消息」面板、首页入口与未读角标，自动处理开关迁到左侧会话操作菜单，
> 见 [ADR-0067](adr/0067-session-collaboration.md) 与 [M13 计划](plan/m13-session-collaboration.md) §6。
> 变更记入 CHANGELOG `[Unreleased]`，随下一版本发布。

---

## 27. 风险与待验证事项

以下在 M0 中通过小规模预研（spike）验证，结论写回对应 ADR：

| 事项 | 风险 | 验证方式 |
|---|---|---|
| pi 在 `utilityProcess` 中运行 | 依赖或环境假设导致无法运行 | 最小示例：宿主进程内跑通一次带工具调用的对话 |
| DeepSeek 工具调用 | 推理模型字段与 pi-ai 不兼容 | 用真实 key 测试多轮工具调用 |
| SQLite 引擎选择 | better-sqlite3 需原生编译；`node:sqlite` 取决于 Electron 内置 Node 版本是否稳定 | 两者各做最小示例，比较打包复杂度 |
| 影子 Git 检查点性能 | 大仓库快照耗时 | 在万级文件的仓库上测量创建和恢复耗时 |
| 检查点使用的 Git 来源 | 用户未安装 Git；随应用打包涉及 GPL 分发合规 | 比较本机 Git、打包 Git、isomorphic-git 三种方式 |
| PowerShell 5.1 编码与进程树结束 | 中文乱码、子进程残留 | 编写含中文输出、嵌套子进程的测试命令 |
| pi 版本变动 | API 不兼容 | 锁定版本，契约测试覆盖 |

---

## 22. MCP 服务架构与工具集成（M3）

### 22.1 进程与连接模型（ADR-0026）

- **连接常驻主进程**：`McpConnectionManager` 统一管理全部启用状态的 MCP 服务连接（stdio 子进程或远程 SSE）。
- **宿主轻量化适配**：宿主进程不直接与 MCP 子进程建立 stdio 通信，而是通过主进程 RPC (`host.mcp.call`) 调用 MCP 工具，避免宿主重启丢失连接或造成孤儿进程。
- **凭据隔离**：环境变量敏感配置（如 API Key 与 Bearer Token）仅保存在主进程凭据库中，通过环境变量在子进程启动时注入，绝不流向渲染进程或暴露给模型。

### 22.2 工具发现与权限判定

- 工具按 `mcp_<服务名>_<工具名>` 命名并向模型注册。
- 权限决策由 `PermissionEngine` 与规则表协同完成：未配置工具默认进入“询问”状态，需经由用户在界面显式批准后方可执行。

---

## 23. 自定义 Agent 体系与版本治理（M3）

### 23.1 实体与数据模型

- **草稿与已发布版本分离**：`agents` 表保存元数据及当前活跃草稿；每次发布将生成只读快照写入 `agent_versions`，递增版本号。
- **不可变运行引用**：`run.created` 事件必须引用具体的 `AgentDefinitionRef`（包含 `id` 与 `version`），确保历史会话在 Agent 后续修改或归档后依然保持可重放性。

### 23.2 上下文与限额继承

- Agent 定义了模型配置模式（`inherit` 跟随会话，或 `fixed` 固定特定主模型）。
- 权限与限额以 Agent 定义为基线，会话级设置可在其基础上进一步加严收紧，但不可随意放宽全局强制规则。

---

## 24. 上下文压缩与会话要点（M3，ADR-0027）

- **阈值自适应触发**：每次模型请求前计算预估上下文占用，当超出有效上下文窗口 80% 时自动触发压缩。
- **两轮保留与结构化摘要**：保留最近 2 轮完整对话上下文；其余历史由辅助模型压缩为结构化要点（目标、决定、文件变更、未完成事项），替换历史序列并记录 `context.compacted` 事件。
- **会话要点独立维护**：支持通过 `session.brief.updated` 进行要点追踪，由模型在运行中提炼并允许用户随时编辑修正。

---

## 28. M4 多 Agent 协作实现边界（M4-15）

- **同一宿主内的多运行**：`RunSupervisor` 在同一个宿主进程内管理根运行与子运行，每个运行有独立的 `RunEngine`、运行时会话、工具、检查点与中止信号。运行名额是软上限：根运行按 FIFO 排队，子运行不排队，避免父子互相等待。
- **委派协议**：`delegate` 工具只允许父 Agent 委派策略中的已发布 Agent；子运行只接收任务书，不共享父运行历史；父运行在等待子运行时进入 `awaiting_children`，结果以结构化工具结果回填。父运行中止会级联中止子运行，单个子运行中止不影响父运行。
- **权限与预算**：子运行权限取子 Agent、父运行与委派策略的交集；计划模式下子运行只读。委派不设任务书预算、父子预算继承或子运行步数 / token / 时长 / 成本限额，消耗计入父运行。
- **隔离工作区与改动集**：写入类子运行从父工作区的检查点提交创建 `git worktree`，在应用数据目录下独立工作；子运行结束后生成文件级改动集。M4 只做文件级接受 / 拒绝与冲突选择，合并前创建检查点，合并后可撤销。共享写入仍是可选模式。
- **活动中心**：主进程聚合会话的待审批、运行中与最近完成项（排除遗留 `kind = 'trial'` 会话），通过 `activity.list` / `activity.resolve` 与 `activity.changed` 暴露；渲染进程不维护第二份状态。通知只包含 Agent 名称、会话标题与固定动作文案。
- **运行树与检查器**：运行树由事件日志按需投影，不写第二份状态；检查器展示时间线、上下文快照、按 Agent 分组的用量与生效设置。快照在模型调用前生成，有大小上限并脱敏，每个运行保留最近 20 份。
- **后台命令**：`start_command` 由主进程托管，输出采用有界缓冲，工作目录限制在会话工作区或隔离工作区；应用退出时先中止进程树再等待结束。后台命令不阻塞一轮对话，也不是常驻终端。
- **非目标**：M4 不做块级自动合并、父 Agent 自动解决冲突、跨会话长期记忆、工作流编排与插件市场；这些留给后续里程碑。

## 29. M13 跨会话协作实现边界（ADR-0067）

- **同项目异步信箱**：主进程是唯一写入方；`session_messages`（迁移 0041）按项目寻址校验，禁止给自己发送、拒绝跨项目或已归档目标；普通消息写入 `session.message.sent` / `received`，已读写入 `session.message.read`。发送方 / 接收方会话删除时消息级联删除。
- **有界注入与默认安全**：宿主在 `prepareTurn` 读取未读消息并注入系统提示（每批最多 10 条、长正文截断并提示用 `read_message` 经 `host.messages.get` 读取全文；`send_message` 目标列表每轮刷新），进入轮次后标记已读；消息正文来自其他会话 Agent，属于不可信数据。`send_message` 工具类别为 `write`（默认 `ask`，可由权限规则调整；只读模式拒绝）。会话级 `autoHandleInbox`（迁移 0042，默认关闭；开关位于左侧会话操作菜单）开启且会话空闲时，收到 `kind: 'request'` 消息以无人值守方式发起一轮（复用 `promptScheduled` 语义，输入带不可信消息边界），发起成功后标记已读、失败保留未读；无人值守审批仍按 ADR-0018 拒绝，不静默放行写操作。忙碌或未开启时消息留在收件箱，等下一轮注入。
- **系统通知**：接收跨会话消息时按 ADR-0032 的最小化策略发送系统通知（仅会话标题与固定文案，不含消息内容；每会话最小间隔 15 秒；系统合并器消息不单独提醒；点击打开接收会话）。
- **渲染层**：右侧工作台不提供会话消息入口、面板、未读角标或列表 / 写信 / 回复 / 标为已读界面；跨会话消息通过输入框 `@会话` 与 Agent 工具使用后台信箱，`session-store` 消息切片与 `session.message.*` 命令保留供渲染层消息接口和事件刷新使用。会话级「空闲时自动处理收到的请求」位于左侧会话操作菜单，默认关闭。改动集审查的冲突文件展开处说明已通知本会话助手读取最新内容并在其工作区重新编辑，改好后由用户在此继续合并。
- **改动集合并与冲突反馈**：`changeset.apply` 对每个修改过的文本文件按工作区基线做三方合并（用 `git merge-file`；主工作区相对基线未改时直接写入会话版本，双方改动不重叠时自动合并并写入主工作区，改到同一处时保持冲突不写入；主目录内容与要写入内容相同视为成功；二进制、超过 diff 上限的文件不做自动合并；写主工作区前仍创建 `before_merge` 检查点）。发生冲突时除 `changeset.conflict` 事件外，生成结构化冲突报告（先给按合并目标区分的步骤，再列有界冲突路径；目标是主工作区时用 `read_main_file`，目标是会话 worktree 时用 `read_file` 读取会话工作区）写入拥有该改动集的会话收件箱（`kind: 'request'`，系统来源无 `fromSessionId`，迁移 0043）；投递失败只记日志，不影响合并结果。冲突发生时记录主目录内容指纹。
- **冲突后继续合并**：`read_main_file` 成功读取非截断、非二进制内容时，按「会话 + 路径」记录会话看到的主目录内容指纹。冲突文件不再提供 `take-child`（接口收到时以 `changeset.unsupported_resolution` 拒绝，不写主目录、不改状态、不建检查点）；`resolveConflict` 新增 `continue` 分辨率：要求会话已读取过该冲突文件且工作区内容已相对冲突子版本重新编辑，然后在与其他写工具共用的文件短锁内重读主目录、确认当前指纹仍等于会话读取指纹后才把工作区最新内容写入合并目标并标记接受；主目录在读取后又变化时拒绝写入、保持冲突并再发一条 `changed_again` 冲突报告。保留 `keep-main` / `manual`；不需要新建改动集。
- **主工作区只读读取**：宿主 `read_main_file` 工具经 `host.mainFile.read` 读取会话所属项目根目录的文件，仅允许本会话仍为 `conflict` 状态的改动集路径，路径走 `createPathResolver(projectPath)` 校验，超长截断（截断读取不记录指纹）、二进制拒绝、只读不改写。
- **普通会话写入前指纹校验**：每个宿主进程（= 一个会话实例，根运行与子运行共用）维护 `SessionFileState`，按绝对路径记录最后一次完整 `read_file` 或成功写入的内容 SHA-256。只有完整读取（无 `offset`/`limit`、未返回大纲、无输出预算截断、无单行截断；空文件与二进制文件的完整读取也算）才更新记录，局部读取/截断/大纲不算完整读取。`write_file` / `edit_file` 对非 `@artifacts/...` 路径在同一文件的跨进程短锁（系统临时目录 `mkdir` 原子锁，带超时与陈旧锁清理，不跨轮次持有）内完成审批预览指纹检查、会话指纹检查与写入：目标已存在但本会话无完整读取记录拒绝（`tool.*.not_read`），当前内容/存在性与记录不一致拒绝（`tool.*.changed_since_read`），新建不存在的文件不受限；成功写入后把记录更新为写入后内容指纹，文件被其他会话修改或删除后须重新完整读取。该检查在完全访问模式下同样执行；命令行改文件不经过这两个工具，不在拦截范围。
- **非目标**：不做跨宿主直连通道、同步 RPC 跨会话委派、跨轮次长文件锁、块级自动合并，也不跨项目共享会话消息；命令行工具改文件不经过 `write_file` / `edit_file` 的指纹校验。
