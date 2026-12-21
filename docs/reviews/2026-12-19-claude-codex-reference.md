# Claude Code & OpenAI Codex 文档功能调研与 Cairn 借鉴建议

> 调研日期：2026-12-19  
> 对照基线：Cairn `v0.2.6`（[architecture.md](../architecture.md)、[CHANGELOG.md](../../CHANGELOG.md)、ADR-0001 ~ ADR-0067）  
> 参考对象：Claude Code 官方文档（`code.claude.com/docs`）、OpenAI Codex 官方文档（`developers.openai.com/codex`）

---

## 1. 先对齐现状：Cairn 已经具备的能力

在讨论「值得借鉴什么」之前，先对齐 Cairn 当前已经落地、且在同类产品中处于第一梯队的能力，避免重复建设：

| 能力域 | Cairn 现状（v0.2.6） | 与 Claude Code / Codex 对比 |
|---|---|---|
| **OS 级命令沙箱** | 三平台命令级沙箱已落地：Windows `restricted-token`（ADR-0034）、macOS Seatbelt（ADR-0055）、Linux Landlock + seccomp（ADR-0054） | 文件/进程隔离已齐平；**缺口在网络域名白名单与规则自测** |
| **检查点与撤销** | 影子 Git 仓库检查点 + 文件/块级 diff 撤销（ADR-0008） | 细粒度撤回体验优于纯 CLI；**缺口在会话分叉（Fork）与 Diff 行内批注** |
| **多 Agent 与协作** | 团队模板、专家团、跨会话 `@会话` 消息、独立 Worktree + 三方自动合并与冲突反馈（ADR-0030/0031/0067） | 桌面端可视化多 Agent 体验领先；**缺口在 Worktree 初始化脚本** |
| **持久化记忆** | session / project / global 分层记忆、后台静默提取、关键词 + Embedding 混合语义检索（ADR-0019/0062） | 比 Claude Code / Codex 原生记忆更结构化；**缺口在规则文件的按路径按需加载** |
| **上下文与工程工具** | 根 `AGENTS.md`（32 KB）、Skills、MCP（主进程）、LSP 只读工具与保存后诊断、GitHub PR 面板、定时任务、目标模式 | 核心工具链完整；**缺口在确定性 Hooks、统一 Plugin 打包、Headless CLI** |

**一句话结论**：Cairn 在「桌面可视化、多 Agent 协作、检查点、语义记忆、三平台本地沙箱」上基础已经非常扎实；Claude Code 和 Codex 当前最值得借鉴的，集中在 **确定性护栏（Hooks / 智能分类器 / 网络白名单）、上下文按需治理、代码审阅交互闭环、统一插件分发、以及无头化/跨端延伸** 这 5 个方向。

---

## 2. 优先级总览

| 优先级 | 功能项 | 主要来源 | 对 Cairn 的核心价值 | 建议落地阶段 |
|---|---|---|---|---|
| **P0** | 确定性生命周期钩子（Hooks 体系） | Claude Code / Codex | 把「靠提示词祈祷」变成「硬约束 + 自动后处理」（自动 lint/format、危险操作硬拦截） | 近期重点 |
| **P0** | 按路径按需加载的规则体系 + `CLAUDE.md` 兼容 | Claude Code / Codex | 解决根 `AGENTS.md` 32 KB 上限与跨子模块噪音问题，零成本承接迁移用户 | 近期重点 |
| **P0** | Diff 行内批注与批量回传（Inline Review Comments） | Codex App | 放大 Cairn 桌面端 diff 审阅优势，形成「看改动 → 逐行批注 → 一次修完」闭环 | 近期重点 |
| **P1** | AI 分类器驱动的智能审批模式（Auto Mode） | Claude Code | 填补「询问太吵」与「完全访问太放飞」之间的体验断层，直接复用多模型配置 | 中期规划 |
| **P1** | 会话分支（Session Fork） | Claude Code / Codex | 从任意历史轮次分叉探索备选方案，配合现有 Worktree 实现方案 A/B 对比 | 中期规划 |
| **P1** | 沙箱网络域名白名单 + 权限规则自检 | Claude Code / Codex | 补齐沙箱最后一块短板（防数据外泄），降低用户手写命令放行规则的误配风险 | 中期规划 |
| **P1** | Worktree 生命周期脚本 + 旁路提问 + 推理强度调节 + MCP 工具懒加载 | Claude Code / Codex | 一组低成本、高体感的日常提效细节 | 穿插迭代 |
| **P2** | 统一插件包（Plugin Bundle） | Claude Code / Codex | 收敛分散的 Agent/Team/Skill/MCP/Hook，支持团队一键共享整套工作流 | 生态阶段 |
| **P2** | 非交互式 CLI / Headless 模式与 App-Server 分层 | Codex / Claude Code | 复用 Cairn 核心引擎跑 CI / 本地脚本，避免桌面端与命令行割裂 | 生态阶段 |
| **P2** | 轻量级本地远程控制 / 消息通道（Remote Control / Channels） | Claude Code | 契合「定时任务 + 目标模式」长跑场景，在保持数据留本机前提下支持手机/IM 审批 | 远期探索 |

---

## 3. 值得借鉴的核心功能详解

### 3.1 【P0】确定性生命周期钩子（Hooks 体系）

- **参考来源**：Claude Code（Hooks：`PreToolUse` / `PostToolUse` / `UserPromptSubmit` / `Stop` / `SessionStart` / `Notification` / `TaskCompleted`，支持 `command`、`http`、`prompt`、`agent` 处理器）；Codex（Hooks 生命周期回调）。
- **解决什么痛点**：
  - 仅靠 `AGENTS.md` 写“改完代码请跑 prettier / eslint，不要修改迁移文件”，模型在长对话中仍会遗忘或绕过。
  - Cairn 现有的权限规则只能做「放行 / 询问 / 拒绝」，无法在工具执行前后挂载项目自定义脚本或审计逻辑。
- **核心设计亮点**：
  1. **硬阻断与反馈回流**：`PreToolUse` 返回特定退出码（如 `exit 2`）或结构化 JSON，可直接阻断工具调用并把 `stderr`/理由喂回给模型让其自我修正。
  2. **自动后处理**：`PostToolUse` 在 `edit_file` / `write_file` 后自动执行格式化、类型检查或安全扫描，结果直接附在工具输出中。
  3. **多形态处理器**：除本地 Shell 命令外，Claude Code 支持 HTTP Webhook（企业审计/通知）和轻量 Prompt/Agent Hook（例如 `Stop` 时检查是否遗漏测试）。
- **Cairn 落地建议**：
  - 在 `packages/core` 工具执行管线（权限判定之后、工具执行前后）与会话生命周期（Turn Start / Stop / Session Start）插入 Hook Dispatcher。
  - 首期支持项目级 `.cairn/hooks.json` 与桌面端可视化开关，先做 `PreToolUse`、`PostToolUse`、`Stop`、`SessionStart` 四个事件与 `command` 处理器，后续再扩展 `http` / `prompt`。
  - **安全边界**：项目仓库自带的 Hook 属于不可信代码，首次在项目中发现新 Hook 或 Hook 变更时，必须走显式审批确认后再启用（复用 Cairn 现有信任/审批模型）。

---

### 3.2 【P0】分层与按路径按需加载的规则体系（Path-scoped Rules & 兼容层）

- **参考来源**：Claude Code（`.claude/rules/*.md` 支持 YAML frontmatter `paths:` glob，仅在模型读取/编辑匹配路径时动态注入；以及子目录 `CLAUDE.md` 按需加载）；Codex（按目录层级合并 `AGENTS.md` / `AGENTS.override.md`）。
- **解决什么痛点**：
  - Cairn 目前只读取项目根目录 `AGENTS.md` 且截断上限为 32 KB（`packages/core/src/agents-md.ts`）。在大型 Monorepo（例如 Cairn 自己就有 `apps/desktop`、`packages/*`、`scripts/`）中，把所有子模块规范塞进根 `AGENTS.md` 既容易超限，又会污染无关任务的注意力。
  - 很多开发者仓库里已经维护了 `CLAUDE.md` 或 `.claude/rules/`，切换到 Cairn 时需要手动复制一份 `AGENTS.md`。
- **Cairn 落地建议**：
  1. **目录层级就近发现**：当 Agent 读取或修改某子目录文件时，按需注入该路径链路上的子目录 `AGENTS.md`（并去重、计入独立预算）。
  2. **按路径匹配规则目录**：支持 `.cairn/rules/*.md`（兼容读取 `.claude/rules/*.md`），通过 frontmatter `paths: ["apps/desktop/**"]` 实现「触达即注入」，不触达不占主提示词 Token，也不破坏主提示词前缀缓存。
  3. **无痛迁移兼容**：项目设置中允许选择「同时兼容 `CLAUDE.md`（当不存在 `AGENTS.md` 时自动回退或合并读取）」，并在上下文检查器中清晰展示本轮实际加载了哪些规则文件与字节占比。

---

### 3.3 【P0】Diff 行内批注与批量回传（Inline Diff Review Comments）

- **参考来源**：Codex Desktop App（内置 Diff 审阅视图，支持对 Agent 本地改动逐行留评并统一回发给 Agent 修正）。
- **解决什么痛点**：
  - Cairn 已经做出了非常好的按文件/按块接受与撤销 diff，也支持把 GitHub PR 评论带入对话；但在本地开发最高频的场景——**审阅 Agent 刚改完的 5 个文件**——用户想提 3 处细节意见时，目前只能在聊天框里手动描述“第 A 文件第 xx 行变量名改一下，第 B 文件这里判空…”。
- **Cairn 落地建议**：
  - 在现有改动审阅（Diff 视图）中，允许用户点击任意代码行或选中代码片段添加「行内批注草稿」（支持累积多条，跨文件）。
  - 底部提供「发送 N 条批注让助手修改」按钮：点击后自动组装包含文件路径、行号范围、代码上下文和用户意见的结构化消息发回当前会话，并自动清空已发送草稿。
  - 这是桌面端相对纯 CLI 工具最直观的护城河之一，实现成本远低于其带来的日常爽感。

---

### 3.4 【P1】AI 分类器驱动的智能审批模式（Auto Mode）

- **参考来源**：Claude Code（Auto Mode：后台运行独立安全分类器模型，自动评估每步操作是否符合用户意图、是否疑似提示注入或高危越界，安全则静默放行，可疑才拦截询问）。
- **解决什么痛点**：
  - Cairn 目前有 4 种模式：`只读` / `询问` / `自动` / `完全访问`（ADR-0048）。其中默认「完全访问」为了流畅度跳过了强制拦截，存在误操作和提示注入风险；而切回「询问」又太打断心流。
- **Cairn 落地建议**：
  - Cairn 在 v0.2.4 已经为目标模式引入了「单独指定判定模型（Goal evaluation model）」的设置入口，这与「安全分类器模型」架构高度同构。
  - 可以演进出一个 **「智能守护（Guard / Smart Auto）」模式**：常规只读与工作区内编辑自动放行；遇到命令执行、敏感路径、外部网络请求或疑似来自不可信上下文（GitHub Issue / 网页 / 跨会话消息）触发的写入时，先由轻量快速模型结合当前用户原始指令做一次二分类风险评估（附带风险理由），低风险放行、中高风险弹出审批卡。

---

### 3.5 【P1】会话分支（Session Fork）

- **参考来源**：Claude Code（会话 Fork）、Codex（`codex fork`）。
- **解决什么痛点**：
  - Cairn 已有检查点回退（线性 Rewind，ADR-0008）和消息编辑重生成（ADR-0046），但它们都是**原地覆盖或截断**。当用户想保留当前推进到一半的方案 A，同时从第 4 轮分叉出去尝试另一种架构思路（方案 B）做对比时，目前没有一键 Fork。
- **Cairn 落地建议**：
  - 依托 Cairn 的「事件日志为唯一真相源（ADR-0005）」与「影子 Git 检查点（ADR-0008）」，天然非常适合实现廉价 Fork：
    - 在任意历史轮次菜单增加「从此轮创建分支会话（Fork）」。
    - 新会话复制截至该轮的事件前缀与记忆上下文；若开启隔离模式，直接基于该轮对应的检查点树创建一个新的 Git Worktree。
    - 侧栏以轻量缩进或「派生自 …」标签标示父子关系，方便对比后只合并胜出方案的改动集。

---

### 3.6 【P1】沙箱网络域名白名单 + 权限规则自检

- **参考来源**：Claude Code（`sandbox.network.allowedDomains` 本地代理级域名白名单，默认阻断未授权外联）；Codex（Starlark `.rules` 规则文件中的 `prefix_rule` 内联 `match` / `not_match` 断言自测）。
- **解决什么痛点**：
  - Cairn 在 `architecture.md §17` 坦诚记录了当前沙箱的网络隔离短板（Windows 受限令牌档不隔离网络、macOS/Linux 读取未完全隔离）。一旦 Agent 读到 `.env` 或源码后又被提示注入执行 `curl`，仅靠命令正则匹配很容易被脚本绕过。
  - 同时，随着用户按项目配置越来越多 `PermissionRule`（ADR-0007），命令通配符写得过宽（例如误放行 `git *` 导致 `git push --force` 被放行）很难被察觉。
- **Cairn 落地建议**：
  1. **轻量本地代理白名单**：在主进程内置一个极简本地 HTTP/HTTPS 代理，沙箱子进程通过环境变量（`HTTP_PROXY` / `HTTPS_PROXY`）与平台网络阻断配合，仅放行白名单域名（如 `registry.npmjs.org`、`pypi.org`、`github.com` 及用户自定义域名），其余外联请求自动拦截或弹审批。
  2. **权限规则测试用例与试运行器**：在设置页的权限规则编辑器里，提供「规则测试器（输入一条命令/路径，实时显示命中的规则链与最终判定 `allow/ask/deny`）」，并允许规则自带正反例断言（`shouldMatch` / `shouldNotMatch`），保存前自动校验防误配。

---

### 3.7 【P1】高性价比的日常体验细节（Quick Wins）

这一组功能单独看都不算大架构，但 Claude Code 和 Codex 都在文档中重点强调，且对高频用户体感提升极大：

1. **Worktree 初始化与清理脚本**（参考 Codex App Worktree Setup Script）
   - Cairn 已有隔离 Worktree 会话，但新开 Worktree 往往缺少 `node_modules`、`.env.local` 或构建缓存，导致 Agent 跑测试先报错再花几分钟排查环境。
   - 建议在项目配置中增加 `worktree.setupCommand` / `worktree.copyFiles`（如自动拷贝 `.env.local`、执行 `pnpm install --prefer-offline`），建完 Worktree 自动执行并在界面展示准备进度。
2. **会话内推理强度（Effort / Thinking Budget）快捷调节**（参考 Claude Code Effort Level / Codex `/model` Reasoning Effort）
   - 简单改文案不需要高思考预算，复杂排障又需要拉满。建议在输入框模型选择器旁增加「低 / 中 / 高」推理强度切换（按供应商映射到 OpenAI `reasoning_effort`、Claude `thinking.budget_tokens` / `effort`、Gemini `thinkingBudget`）。
3. **无污染旁路提问（Side Question / `/btw`）**（参考 Claude Code `/btw`）
   - 在 Agent 正在执行任务或长对话中途，用户常想随口问一句“刚才那个函数在哪个文件？”或“这个报错是什么意思？”，但不想把问答塞进主对话上下文里稀释注意力或打断当前任务。
   - 建议支持快捷旁路提问弹层：只读当前上下文快照回答，回答完即走，不写入主会话历史。
4. **MCP 工具按需发现 / 懒加载（Tool Search）**（参考 Claude Code MCP Tool Search）
   - 当用户接入 3～5 个 MCP Server（如 GitHub、Linear、Postgres、Notion）时，几十上百个工具 Schema 一次性塞入系统提示词，会严重消耗 Token 并拉低工具选择准确率。
   - 建议当可用 MCP 工具总数超过阈值（如 15～20 个）时，仅暴露轻量的 `search_tools` / 工具目录摘要，由 Agent 按需加载具体工具 Schema 后再调用。

---

### 3.8 【P2】统一插件包体系（Plugin Bundle）

- **参考来源**：Claude Code（Plugins & Marketplace：一个插件包统一封装 Skills + Hooks + MCP + Subagents + Rules）；Codex（Plugins 生态）。
- **现状与痛点**：
  - Cairn 目前按能力拆分了多套扩展边界：Provider 插件（ADR-0050）、Team 模板插件（ADR-0056）、Agent 模板插件（ADR-0057/0061）、Skills（`packages/skills`）、MCP 配置（ADR-0026）。用户要分享一套「前端研发工作流」或「安全审计套件」，需要分别配 4～5 处。
- **Cairn 落地建议**：
  - 在不推翻现有内部模块的前提下，定义一个顶层的 `cairn-plugin.json` 清单格式，把 `skills/`、`agents/`、`teams/`、`hooks.json`、`mcp.json`、`rules/` 打包为一个可安装、可按项目启停、带版本号和权限声明的插件包，并支持从本地目录或 Git 仓库直接安装。

---

### 3.9 【P2】非交互式 CLI / Headless 模式与 App-Server 分层

- **参考来源**：Codex（`codex exec`、`codex review`、以及底层复用的 `codex app-server`）；Claude Code（`claude -p` Headless、Agent SDK、GitHub Actions）。
- **解决什么痛点**：
  - Cairn 目前是纯桌面 GUI，用户在项目里精心配置好的 `AGENTS.md`、Skills、MCP、权限规则、自定义 Agent 与记忆，无法在本地 Shell 脚本、Git Hooks 或 CI/CD（如 PR 自动审查、夜间构建修复）里复用。
- **Cairn 落地建议**：
  - Cairn 架构本身已经把 `packages/core`、`packages/runtime-pi`、`packages/tools`、`packages/shell` 与 Electron UI 做了清晰解耦（ADR-0003/0004/0009）。
  - 可提供一个轻量的 `cairn` CLI 入口（复用同一核心引擎与配置目录），优先支持两个高频子命令：
    - `cairn exec "<prompt>" --project . --mode readonly|auto --json`（脚本与 CI 集成）
    - `cairn review [--base main]`（本地提交前或 PR 自动化代码审查）

---

### 3.10 【P2】轻量级本地远程控制 / 消息通道（Remote Control & Channels）

- **参考来源**：Claude Code（Remote Control：本机执行、手机/Web 端远程查看进度和点审批；Channels：接入 Telegram / Discord / Webhook 等推送事件到会话）。
- **契合点**：
  - Cairn 已经有「目标模式（Goal Mode）」和「定时无人值守任务（ADR-0053）」，这两类任务天然会跑 10～60 分钟。用户离开电脑后，若中途卡在一次权限审批或需要补充一句方向，目前只能回到电脑前处理。
- **Cairn 落地建议**：
  - 坚持 Cairn **「数据留在本机、不强绑云账号」** 的定位，不做重型云托管；而是优先做 **Webhook / IM 通知与审批回调通道**（如支持飞书 / 企业微信 / Slack / Telegram Bot，或用户自建中继）：任务完成、失败、或进入 `waiting_approval` 时推送摘要，允许远程回复「批准 / 拒绝 / 追加指令」。

---

## 4. 明确不建议照搬的功能（保持 Cairn 差异化定位）

调研同样要识别哪些东西**不适合**当前阶段的 Cairn：

1. **重型云端容器执行环境（如 Codex Cloud / Claude Web 托管沙箱）**
   - 依赖昂贵的云端算力、账号体系与代码托管授权，与 Cairn「本地优先、无云账号、自带 API Key」的核心卖点冲突。用好本地 Worktree + 定时任务 + 轻量远程审批就足够覆盖 90% 的异步场景。
2. **过度复杂的 Starlark 编程语言写权限规则**
   - Codex 的 `.rules` 使用 Starlark 很强大，但对桌面端普通开发者学习门槛高。Cairn 应该**借鉴它的「规则可测试性（正反例断言）」思想，而不是把配置语言变成编程语言**，保留可视化表单 + 结构化 JSON/YAML 即可。
3. **强制绑定单一厂商模型或订阅计费体系**
   - Claude Code 和 Codex 分别深度绑定自家订阅与模型；Cairn 的多供应商自由切换（DeepSeek / OpenAI / Claude / Gemini）+ 异构模型混搭（例如主模型用强推理模型，记忆提取/目标判定/安全分类用低价快模型）反而是差异化优势，应继续强化。

---

## 5. 推荐落地路线图（供排期参考）

```mermaid
flowchart LR
    A["Phase 1: 护栏与上下文 (P0)<br/>1. Hooks 生命周期<br/>2. 分层/路径 Rules + CLAUDE.md 兼容<br/>3. Diff 行内批注回传"]
    B["Phase 2: 体验与安全深化 (P1)<br/>1. Worktree Setup 脚本 & 推理强度切换<br/>2. 会话 Fork & 旁路提问<br/>3. AI 分类器智能审批 & 沙箱域名白名单<br/>4. MCP 工具懒加载"]
    C["Phase 3: 生态与跨端延伸 (P2)<br/>1. 统一 Plugin Bundle 格式<br/>2. Headless CLI (cairn exec/review)<br/>3. 本地优先的 IM/Webhook 远程审批通道"]
    A --> B --> C
```

### 下一步可执行动作建议
如果准备立项推进，建议按以下顺序先出小型 ADR / 设计稿：
1. **ADR：确定性 Hooks 体系**（定义事件清单、超时/退出码协议、项目级 Hook 首次信任审批边界）。
2. **ADR：分层规则与路径按需注入**（扩展 `agents-md.ts` 支持子目录与 `.cairn/rules/` + `.claude/rules/` frontmatter `paths` 匹配）。
3. **设计稿：Diff 行内批注交互**（复用现有 Diff 视图组件，最小闭环先做单会话内存草稿 + 打包回传）。
