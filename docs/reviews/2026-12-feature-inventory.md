# 2026-12 功能盘点（M11-07）

> 状态：**所有者已逐条批准**（2026-12-11，按「执行者建议」列批准；见第 2、5 节）。
> 本报告只记录盘点与决定，**本轮不删除、不隐藏、不合并任何功能**。涉及代码 / 文档改动的执行项需另开任务。
> 数据日期：2026-12-10。代码路径相对仓库根目录。

## 1. 口径

- **非测试行数**：主要代码路径下 `*.ts` / `*.tsx` 的 `wc -l` 之和，排除 `*.test.*` 与生成产物；
  同一文件被多个功能共用时在该行备注「共享」，不与相邻功能相加。
- **单测文件数**：按目录归属统计 `*.test.ts(x)`；**e2e spec 数**：`apps/desktop/e2e/*.spec.ts`
  （共 65 个）与 `apps/desktop/e2e-real-model/*.spec.ts`（1 个）中直接覆盖该功能的文件数。
- **近 60 天维护成本**：`git log --since=60.days --oneline -- <路径>` 中标题匹配
  `fix|polish`（不区分大小写）的提交数。命令见 §4。
- **入口**：用户可达的 UI 位置或 Agent 工具名；「无」表示没有直接入口。

## 2. 功能总表

| 功能 | 相关 ADR | 入口 | 主要代码路径 | 非测试行数 | 单测 | e2e | 近 60 天 fix/polish | 依赖 / 删除影响 | 执行者建议 | 所有者决定 |
|---|---|---|---|---|---|---|---|---|---|---|
| 团队模式（团队会话） | 0020、0029、0016 | 新对话 / 会话头选团队；设置 → 团队模板 | `packages/core/src/teams.ts`、`apps/desktop/src/main/services/team-service.ts`、`packages/protocol/src/teams.ts`、`apps/desktop/src/renderer/teams/`、`settings/TeamsSettings.tsx` | 2623 | 9 | 0 专属（picker / settings 间接） | 10 | 依赖 Agent、委派、`session.setTeam`、`agent_teams`；删除会失去团队分组、团队页与会话 teamId | 保留；3 个内置模板覆盖常见协作，成本集中在一个模块 | 批准：保留；3 个内置模板覆盖常见协作，成本集中在一个模块 |
| 团队模板（内置 3 个） | 0056（恢复内置）、0061（废弃）、0020 | 同上；设置 → 团队模板「内置」分组 | `packages/core/src/teams.ts` 的 `BUILTIN_TEAMS` | 68（专属区段，与团队模式共享文件） | 9（共享） | 2 间接 | 10（同团队） | 只引用内置 Agent；删除后 picker 无模板可选 | 保留；已从插件收回为内置，无安装/信任成本 | 批准：保留；已从插件收回为内置，无安装/信任成本 |
| Agent 模板（内置 Agent + 自定义） | 0029、0016、0057（插件已移除） | 设置 → Agent；AgentPicker；工具 `list_agents` / `get_agent` / `create_agent` / `update_agent` / `delete_agent` | `packages/core/src/agents.ts`、`main/services/agent-service.ts`、`protocol/agents.ts`、`renderer/agents/` | 5179 | 10 | 2 | 18 | 所有运行、委派与团队都消费 AgentDefinition；删除等于拆运行核心 | 保留；这是运行模型的基础 | 批准：保留；这是运行模型的基础 |
| 审查循环 review-loop | 0030（无独立 ADR） | 工具 `review_loop`；团队模板「代码审查小组」；ReviewLoopCard / 结果面板 | `packages/core/src/review-loop.ts`、`renderer/ReviewLoopCard.tsx`、`StructuredReviewResult.tsx` | 1170 | 3 | 1 | 3 | 依赖委派与只读 Agent；删除会带走一个内置团队和 `team.review.*` 事件 | 保留但只在团队模板中暴露；本质是受限流水线 | 批准：保留但只在团队模板中暴露；本质是受限流水线 |
| 流水线 pipeline | 0030（无独立 ADR） | 工具 `run_pipeline`；团队模板「只读分析流水线」；PipelineCard | `packages/core/src/pipeline.ts`、`renderer/PipelineCard.tsx` | 369 | 2 | 1 | 4 | 依赖委派与只读阶段 Agent、DAG 校验 | 保留；与 review-loop 概念重叠，可考虑统一为阶段图 | 批准：保留；与 review-loop 概念重叠，可考虑统一为阶段图 |
| 目标模式与 token 预算 | 0047、0027、0033 | 输入框模式菜单「目标模式」；GoalBar；右侧「目标」面板；上下文圆环 | `core/goal.ts`、`goal-intent.ts`、`main/services/goal-service.ts`、`renderer/GoalBar.tsx`、`GoalPanel.tsx`、`composer/ContextUsage.tsx` | 3330 | 11 | 4（含真实模型） | 10 | 依赖续轮、usage、压缩；回退会把活动目标暂停 | 保留；这是跨轮自治的核心能力 | 批准：保留；这是跨轮自治的核心能力 |
| 定时任务 | 0053、0018 | 设置 → 定时任务；侧栏入口；工具 `schedule_*` | `core/cron.ts`、`schedule-presets.ts`、`main/services/schedule-service.ts`、`agent-host/schedule-host.ts`、`settings/ScheduledTasksSettings.tsx` | 2869 | 11 | 1 | 4 | 依赖无人值守运行、建会话、迁移 0028/0035 | 保留；需求明确、维护成本低 | 批准：保留；需求明确、维护成本低 |
| 记忆自动提取 | 0062、0019 | 无开关（轮次结束自动触发）；记忆面板「待确认」提议卡 | `main/services/memory-extract.ts`、`memory-extract-service.ts`、`core/memory-extract.ts`、`renderer/MemoryProposalCard.tsx` | 763 | 3 | 2 | 11（记忆子系统合计） | 依赖 memory-service、存储、轮次结束回调；`remember` 工具不受影响 | 保留；与手动 remember 共用一套确认/存储 | 批准：保留；与手动 remember 共用一套确认/存储 |
| 记忆巩固 / 衰减 | 0062、0019 | 无 UI；启动 60 秒后、之后每 6 小时维护 | `main/services/memory-maintenance-service.ts`、`memory-service.ts` 的 `consolidate()` | 1980（共享记忆子系统） | 9（共享） | 0 | 11（同上） | 与记忆子系统同生共死；删除只失去合并/降权 | 保留；频率低、无感运行 | 批准：保留；频率低、无感运行 |
| Git 提交图 | 0060 | 右侧「Git」标签；会话首页卡片 | `main/services/git-log-service.ts`、`renderer/GitGraphPanel.tsx`、`protocol/git-log.ts` | 1851 | 2 | 0 | 0 | 依赖本地 git CLI 与分页协议；删除会移除 `git.log` RPC | 保留；近 60 天无修复需求 | 批准：保留；近 60 天无修复需求 |
| 产物面板 | 0059 | 右侧「产物」标签；虚拟路径 `@artifacts/…`；`CAIRN_ARTIFACTS_DIR` | `main/services/artifact-service.ts`、`renderer/ArtifactsPanel.tsx`、`ArtifactViewer.tsx`、`protocol/artifacts.ts` | 1576 | 4 | 0 | 1 | 与 write-tools 的 `@artifacts` 解析、附件分组共用 | 保留；Agent 写演示/报告的主要出口 | 批准：保留；Agent 写演示/报告的主要出口 |
| 活动中心 | 0032 | 左侧栏活动图标（未处理 badge） | `main/services/activity-service.ts`、`activity-notifier.ts`、`renderer/ActivityView.tsx` | 1211 | 3 | 2 | 12 | 依赖审批事件与系统通知 | 保留；跨会话审批聚合没有替代入口 | 批准：保留；跨会话审批聚合没有替代入口 |
| 提示词增强 | 0022（已废弃） | 无 | 无实现（仅 ADR 与 CHANGELOG 历史） | 0 | 0 | 0 | 0 | 无依赖 | 移除文档残留即可（不需要代码改动） | 批准：移除文档残留即可（不需要代码改动） |
| 计划模式 | 0028、0038 | 模式菜单「计划模式」；工具 `propose_plan` / `update_plan_step` / `revise_plan_steps`；PlanCard / 计划面板 | `core/plan.ts`、`renderer/PlanCard.tsx`、`protocol/plan.ts` | 886 | 3 | 1 | 5 | 依赖只读轮次与 `planModeGuard` | 保留；与任务列表已解耦 | 批准：保留；与任务列表已解耦 |
| 任务列表 | 0038、0028 | 工具 `create_task_list` / `revise_task_items` / `update_task_item`；对话内进度卡 | `core/task-list.ts`、`task-list-lifecycle.ts`、`agent-host/task-list-progress.ts`、`session-manager-task-list-pause.ts` | 976 | 5 | 1 | 3 | 依赖宿主自动推进与暂停；与计划模式共用进度卡 | 保留；先统一展示层，不合并机制 | 批准：保留；先统一展示层，不合并机制 |
| MCP | 0026、0017 | 设置 → MCP；工具 `mcp_<server>_<tool>` | `packages/mcp/src/`、`main/services/mcp-service.ts`、`settings/McpSettings.tsx`、`core/mcp-tools.ts` | 2634 | 9 | 2 | 4 | 依赖连接生命周期、`host.mcp.call`、凭据 | 保留；第三方工具的唯一入口 | 批准：保留；第三方工具的唯一入口 |
| 技能 | 0017 | 设置 → 技能；工具 `load_skill`；系统提示词技能清单 | `packages/skills/src/`、`main/services/skill-service.ts`、`builtin-skills.ts`、`tools/load-skill.ts`、`settings/SkillsSettings.tsx` | 2343 | 6 | 2 | 2 | 依赖打包资源与提示词注入 | 保留；内置技能承载 Agent 管理等领域说明 | 批准：保留；内置技能承载 Agent 管理等领域说明 |
| 内嵌终端 | 0063、0058（已取代） | 右侧「终端」标签；首页卡片 | `main/services/terminal-service.ts`、`renderer/TerminalPanel.tsx`、`TerminalCard.tsx`、`protocol/embedded-terminal.ts` | 1762 | 4 | 1 | 0 | 依赖 node-pty；用户终端明确不沙箱化 | 保留；与后台命令合并入口可减少混淆 | 批准：保留；与后台命令合并入口可减少混淆 |
| @ 提及 | 0037 | 输入框 `@` 候选 | `main/services/mention-service.ts`、`renderer/ComposerMentions.tsx`、`file-refs.ts` | 892 | 1 | 1 | 1 | 依赖工作区文件树与 composer | 保留；小体量高频能力 | 批准：保留；小体量高频能力 |
| 附件 | 0052、0059 | 输入框粘贴截图 / 拖拽文件 | `main/services/attachment-service.ts`、`attachment-text.ts`、`blob-store.ts`、`renderer/ComposerAttachments.tsx` | 887 | 5 | 0 | 0 | 依赖 blob-store、文档转文本与产物面板分组 | 保留；与产物面板展示层可合并 | 批准：保留；与产物面板展示层可合并 |
| 消息编辑与重新生成 | 0046、0064 | 用户消息「编辑重发」「重新生成」；`conversation.rewound` | `renderer/message-stream/UserMessageItem.tsx`、`session-store/sessions-slice.ts`、`core/session-view/rewind.ts` | 1317（+ 共享 session-manager） | 4 | 1（默认仅本地跑） | 5 | 依赖事件投影与回退语义；快照按 rewind 失效 | 保留；回退是审阅闭环的一部分 | 批准：保留；回退是审阅闭环的一部分 |
| 运行检查器 | 0033、0005、0064 | 后端 `run.inspect`；前端「检查器」标签已移除，仅剩无引用的 `RunTimeline.tsx` | `main/services/inspect-service.ts`、`renderer/RunTimeline.tsx`、`protocol/inspect.ts`、`core/run-snapshot.ts`、`run-tree.ts` | 1282 | 4（含共享投影） | 0 专属 | 1 | 后端仍被委派时间线与记忆溯源使用；前端树是孤儿 | 保留后端；删除孤儿 `RunTimeline.tsx` 或其测试，或并入委派面板 | 批准：保留后端；删除孤儿 `RunTimeline.tsx` 或其测试，或并入委派面板 |
| 后台命令 | 0018、0007 | 右侧「后台」标签；工具 `start_command`；`command.output` 推送 | `tools/start-command.ts`、`main/services/command-service.ts`、`renderer/BackgroundTasksPanel.tsx`、`use-command-output.ts` | 855 | 4 | 2 | 10 | 依赖进程树清理、沙箱策略与推送通道 | 保留；与内嵌终端合并为一个「运行」标签更清楚 | 批准：保留；与内嵌终端合并为一个「运行」标签更清楚 |

## 3. 重叠功能

### 3.1 目标模式 vs 计划模式 vs 任务列表

| 维度 | 计划模式 | 任务列表 | 目标模式 |
|---|---|---|---|
| 生命周期 | 一轮内提出 → 批准 → 执行 | 运行期内可反复创建/改写 | 跨轮持续到判定完成/暂停/预算耗尽 |
| 推进责任 | 只读轮次 + 用户批准 | 宿主在工作类工具开始时自动标进行中 | 独立判定模型 + `not_met` 自动续轮 |
| UI | PlanCard + 计划面板 | 复用 PlanCard 的进度卡 | GoalBar + GoalPanel + 结束卡 |

三者共享「工作项 + 状态 + 进度」语义，但生命周期与推进责任不同。ADR-0038 已把任务列表与
计划模式解耦。**建议只统一展示层**（一个进度组件与右侧面板），不要合并机制：目标模式的判定
与续轮依赖独立模型调用，计划模式依赖只读轮次与权限守卫。

### 3.2 团队 vs 委派 vs 流水线 vs 审查循环

| 概念 | 是什么 | 约束 |
|---|---|---|
| 团队（模板） | **配置**：主控 + 成员 + pattern + 委派策略覆写；不产生运行 | 用户选择，会话存 teamId |
| 委派 `delegate` | 通用父子运行，可并行 | `allowedAgents` / 只读-写入策略 |
| 审查循环 `review_loop` | maker → checker，最多 N 轮 | 双方必须只读 |
| 流水线 `run_pipeline` | 固定阶段 DAG，无依赖并发 | 阶段 Agent 必须只读 |

`review_loop` 与 `run_pipeline` 共用委派基础设施，团队模板只是预填 policy 与注入协作说明。
它们是**概念重叠而非代码重叠**：可以统一成「阶段图 + 每阶段 maxRounds」，但会改动 host 工具
契约与事件。保守做法是保留两者，只在团队模板里暴露，不把四个名词同时摆给用户。

### 3.3 模板 / 插件 / 能力扩展

ADR-0057（Agent 模板插件）与 ADR-0050（供应商插件）已移除，团队模板改为内置（ADR-0056 / 0061）。
当前「模板」= 随版本发布的内置常量，不可运行时安装。剩余扩展边界清晰：模板（角色/编排）→
技能（提示词 + 资源包）→ MCP（外部工具服务）。潜在合并点是统一的「模板中心」导入/导出入口；
不建议恢复运行时插件安装（会带回版本兼容与信任模型问题）。

### 3.4 其他相邻对

- **运行检查器 / 上下文用量 / 活动中心**：前端时间线已移除，`RunTimeline.tsx` 无引用；用量由输入框圆环承接，跨会话聚合归活动中心。后端 `run.inspect` 仍需保留。
- **产物面板 / 附件**：附件写入 blob-store 后由产物面板分组展示；`@artifacts` 又是 Agent 草稿区。删除任一会让另一部分 UI 空转。
- **内嵌终端 / 后台命令**：都是「跑长命令」，但前者是用户 PTY（不沙箱），后者是受管进程（走沙箱与审批）。可合并为一个「运行」标签下的两个分组。
- **记忆自动提取 / 巩固衰减**：同一子系统的两条流水线（每轮提取 vs 空闲维护），建议在配置与文档层合并为「记忆生命周期」。

## 4. 数据命令

```bash
# 非测试行数（把路径列表换成表中的主要代码路径；排除 test 与 dist）
find <路径...> -type f \( -name '*.ts' -o -name '*.tsx' \) \
  ! -name '*.test.*' ! -path '*/dist/*' -print0 | xargs -0 wc -l

# 单测 / e2e 数量
find apps/desktop/src packages -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) | wc -l
ls apps/desktop/e2e/*.spec.ts | wc -l
ls apps/desktop/e2e-real-model/*.spec.ts | wc -l

# 近 60 天 fix/polish（表中每个功能执行一次）
git log --since=60.days --oneline -- <路径...> | grep -Eci 'fix|polish'

# 本报告使用的逐功能统计（2026-12-10 实测）
# team 10 / agents 18 / review-loop 3 / pipeline 4 / goal 10 / schedule 4 /
# memory 11 / gitgraph 0 / artifacts 1 / activity 12 / plan 5 / tasklist 3 /
# mcp 4 / skills 2 / terminal 0 / mentions 1 / attachments 0 / edit 5 /
# inspect 1 / background 10
```

## 5. 所有者决定（2026-12-11 已批准）

以下 5 项与第 2 节逐条批准一致；**仅记录决定，执行另开任务**。

1. 计划模式 / 任务列表 / 目标模式：**只统一展示层**（一个进度组件与右侧面板），不合并机制。
2. `review_loop` 与 `run_pipeline`：采用保守做法——**保留两者，只在团队模板里暴露**，暂不统一为阶段图表达，不把四个名词同时摆给用户。
3. 运行检查器：**保留后端** `run.inspect`；孤儿 `RunTimeline.tsx` 及其测试可删除或并入委派面板（后续任务）。
4. 内嵌终端与后台命令：**合并到同一个「运行」标签下的两个分组**（后续任务，当前不改动）。
5. 提示词增强（ADR-0022）：**仅保留历史文档，移除文档残留**（不需要代码改动，后续处理）。
