# ADR-0060 右侧工作台只读 Git 提交图面板

- 状态：已接受（实施）
- 日期：2026-12-03
- 相关决策：ADR-0005（事件日志为准）、ADR-0008（影子仓库检查点）、ADR-0024（设计令牌）
- 实现：`packages/protocol/src/git-log.ts`、`apps/desktop/src/main/services/git-log-service.ts`、
  `apps/desktop/src/main/services/git-worktree-status.ts`、`apps/desktop/src/renderer/GitPanel.tsx`、
  `apps/desktop/src/renderer/GitWorkingChanges.tsx`、`apps/desktop/src/renderer/GitGraphPanel.tsx`、
  `apps/desktop/src/renderer/use-git-working-status.ts`、`apps/desktop/src/renderer/SessionPanels.tsx`

## 背景

用户在与 Agent 协作开发时，经常需要查看当前仓库的分支拓扑、提交历史、每次提交改动的文件及工作区尚未提交的改动。此前 Cairn 仅提供输入框上方的当前分支切换与拉取/推送，缺少类似 VS Code 源代码管理侧边栏与 GitLens Commit Graph 的可视化只读浏览能力。

## 决定

- **v1 只读浏览（未提交改动 + 提交图双视图）。** 右侧工作台新增 `addable` 的「Git」面板及工作台首页入口：
  - **改动视图**：基于轻量级 `project.gitWorkingStatus` 列出真实工作区未提交文件，按「已暂存的更改」与「更改」分组，支持扁平列表（文件名 + 弱化目录路径）与紧凑目录树切换、路径过滤、状态短码（`M/A/D/R/C/U/?`）着色与增删行数；有未提交文件时侧栏 `Git` 标签展示计数角标并默认落在该视图，单击文件直接打开侧栏 `FileViewer` 标签渲染对比 `HEAD` 的完整 Diff；同一份状态同步用于 `FileTreeBrowser` 的改动文件染色与祖先目录圆点提示，并在轮次变化与窗口获焦时自动静默刷新。
  - **提交图视图**：支持拓扑分支轨道图、分支/远端/标签徽章、顶部「工作区未提交改动」虚线节点、按分支筛选与提交说明搜索、分页加载（默认每页 200 条），以及点击提交查看变更文件列表并复用 `DiffCard` 展开单文件前后对比。仅提供复制 SHA、在远端（GitHub / GitLab / Gitee）打开与引用文件/提交到对话输入框，不包含改写仓库或历史的 Git 写操作。
- **主进程计算轨道并隔离检查点引用。** 主进程基于 `git log --topo-order --exclude=refs/cairn/*` 计算每行的轨道列、8 色令牌循环（最多 12 条并行轨道），确保与影子仓库检查点引用互不干扰且上下行像素严格衔接。泳道采用 VS Code / GitLens 的 Swimlane 模型：分叉出的泳道保持垂直向下，直到目标父提交所在行才水平汇入节点；所有连线只在节点中心水平进出，拐角使用 6px 的 90° 圆弧（不使用 S 型贝塞尔曲线）。
- **头像本地优先。** 默认仅按作者邮箱哈希着色渲染本地首字母头像，零网络请求；设置页提供显式开关 `gitGravatars`（默认关闭），开启后才由主进程向 Gravatar 请求头像并以 `data:` 地址交给界面（沿用 ADR-0050 的 CSP 策略，不放宽 `img-src`），并在 `PRIVACY.md` 披露。
- **窄宽自适应与会话联动。** 面板窄于 480px 时只展示轨道、徽章与提交标题，更宽时补充作者与相对时间，并提供一键临时拉宽按钮（不覆盖持久化的用户侧栏宽度）；同项目下若提交时间落在某个 Cairn 会话轮次运行窗口内，自动关联会话徽章并支持一键跳回该会话。
