# GitHub PR / Issue 集成设计

> 状态：**设计稿（待评审）**
> 相关决策：[ADR-0045（推送与远端写边界）](../adr/0045-auto-fix-push-boundary.md)、[ADR-0060（Git 提交图面板）](../adr/0060-git-commit-graph-panel.md)、[ADR-0037（Composer 引用）](../adr/0037-composer-mentions.md)

## 1. 目标与边界

打通 Cairn 本地 Worktree / 分支改动与 GitHub 协作闭环：让用户在应用内直接查看当前分支 PR、Checks 与审阅评论，确认后一键推送并创建 PR；同时支持在对话中快速拉取 GitHub Issue / PR 的完整上下文。

### 边界与原则

- **复用本机 `gh` CLI 鉴权**：通过 `gh auth status`、`gh pr`、`gh issue`、`gh api` 通信，不在 Cairn 内另存或管理 GitHub PAT / OAuth Token（自动兼容企业版 GitHub 与 SSO）。
- **未安装 / 未登录时明确引导**：检测到缺少 `gh` 或未登录时，在面板内展示状态提示与 `gh auth login` 引导，不影响本地 Git 提交图与改动视图。
- **严格用户确认边界（延续 ADR-0045）**：
  - 读取 PR、Checks、评论与 Issue 属于只读操作，无需审批。
  - `git push` 与 `gh pr create` 只能由用户在「Git → PR」面板显式点击确认按钮触发；**Agent 不得在工具调用中静默推送分支或创建 PR**。
- **外部内容视为不可信输入**：从 GitHub 拉取的 Issue / PR 正文与评论属于外部不可信文本，注入对话上下文时明确包裹来源边界提示，不得覆盖系统或权限规则。

## 2. 模块与文件规划

| 层 | 文件 | 职责 |
|---|---|---|
| 协议 | `packages/protocol/src/github.ts`（新增） | `GithubStatus`、`GithubPrSummary`、`GithubCheckItem`、`GithubIssueOrPrContext` 等 schema |
| 协议 | `packages/protocol/src/contracts/renderer-main/github.ts`（新增） | `github.*` RPC 契约定义 |
| 主进程 | `apps/desktop/src/main/services/github-service.ts`（新增） | 封装 `execFile('gh', ...)` 调用、`git push` + `gh pr create`、草稿生成与错误码映射 |
| 主进程 | `apps/desktop/src/main/services/git-info.ts` | 复用已有远端主机与 `owner/repo` 解析 |
| 主进程 | `apps/desktop/src/main/services/renderer-gateway.ts` | 注册 `github.*` IPC 处理器 |
| 渲染进程 | `apps/desktop/src/renderer/GitPanel.tsx` | `GitPanelMode` 扩展为 `'changes' \| 'graph' \| 'pr'`，在分段控件中新增「PR」视图 |
| 渲染进程 | `apps/desktop/src/renderer/GitPrPanel.tsx`（新增） | 展示当前分支 PR 状态、Checks、评论，以及「创建 PR」表单与推送确认 |
| 渲染进程 | `apps/desktop/src/renderer/ComposerMentions.tsx` / `Composer.tsx` | 识别粘贴的 GitHub Issue/PR 链接或 `#编号` 提及，拉取上下文芯片插入提示词 |

## 3. 协议契约（`renderer-main`）

### 3.1 `github.status`
- 入参：`{ sessionId: Id }`（主进程据此解析对应工作区 / Worktree 目录与远端仓库）
- 返回：`{ available: boolean, authenticated: boolean, host?: string, repo?: string, branch?: string, reason?: 'gh_not_installed' | 'not_authenticated' | 'not_github_repo' }`

### 3.2 `github.pr.current`
- 入参：`{ sessionId: Id }`
- 返回：
  - `pr?: { number, title, state, isDraft, url, baseRef, headRef, body, mergeable, reviewDecision, checks: GithubCheckItem[], commentsCount }`
  - `commitsAhead: number`（当前分支相对 base 的本地提交数，用于判断是否可发起 PR 与生成草稿）

### 3.3 `github.pr.draft`
- 入参：`{ sessionId: Id, baseRef?: string }`
- 行为：读取本地分支与 base 之间的 commit log 与 diff 摘要，优先调用当前会话/默认模型**自动生成** PR 标题与正文草稿（不推送、不触及 GitHub 远端；未配置模型或请求失败时自动退回本地提交摘要模板）。
- 返回：`{ title: string, body: string, baseRef: string, generatedBy: 'ai' | 'fallback' }`

### 3.4 `github.pr.create`
- 入参：`{ sessionId: Id, title: string, body: string, baseRef?: string, draft?: boolean, pushBranch: boolean }`
- 行为：仅在前端用户确认后调用；若 `pushBranch === true` 且分支尚未推送/落后远端，先执行 `git push -u origin <branch>`，再执行 `gh pr create`。
- 返回：`{ number: number, url: string }`

### 3.5 `github.item.get`
- 入参：`{ sessionId: Id, ref: string }`（支持 `#123`、`123` 或完整 `https://github.com/owner/repo/issues/123` / `pull/456` URL）
- 返回：`{ kind: 'issue' | 'pr', number, title, state, author, url, body, labels: string[], comments: { author, body, createdAt }[] }`

## 4. 核心交互流程

```mermaid
flowchart LR
  A["打开 Git -> PR 视图"] --> B{"gh 可用且已登录?"}
  B -- "否" --> C["显示未安装/未登录引导 (gh auth login)"]
  B -- "是" --> D{"当前分支已有 PR?"}
  D -- "是" --> E["展示 PR 状态、Checks 与评论\n支持一键带入对话处理评论"]
  D -- "否" --> F["点击「创建 PR」-> 本地生成草稿"]
  F --> G["用户编辑标题/正文并确认\n(可选勾选推送当前分支)"]
  G --> H["主进程执行 git push + gh pr create\n成功后刷新 PR 视图"]
```

### 对话中拉取 Issue / PR 上下文
1. 用户在输入框粘贴 GitHub Issue/PR 链接，或在 Git 面板点击「带入对话」。
2. 前端调用 `github.item.get` 拉取标题、正文与最新评论（单次最多截断前 10 条评论，控制 token 占用）。
3. 在输入框上方以紧凑上下文芯片呈现（可预览或移除），发送时作为结构化背景段落随消息一并发送给 Agent。

## 5. 安全与边界控制

- **命令注入防护**：主进程所有 `git` 与 `gh` 调用统一使用 `execFile('gh', argsArray, { cwd })`，严禁拼接 shell 字符串；`#编号` 与 URL 严格用正则校验后提取数字与 `owner/repo`。
- **Worktree 兼容**：所有命令以当前会话的 `workspacePath`（若开启 Worktree 则为 Worktree 目录）为 `cwd`，保证多会话并行开发不同分支时 PR 状态互不串台。
- **超时与速率限制**：`gh` 请求设置 10s 超时；面板切换或窗口聚焦时才按需刷新，不做后台高频轮询。

## 6. 验收标准

1. 未安装 `gh`、未登录、非 GitHub 仓库三种异常态均有清晰文案与零崩溃兜底。
2. Worktree 会话下能正确识别独立分支对应的 PR，并在用户确认后完成 `git push` + `gh pr create`。
3. 粘贴或引用 GitHub Issue/PR 后能稳定注入上下文并支持移除；所有 `gh` 调用均通过 mock `execFile` 覆盖单测。
