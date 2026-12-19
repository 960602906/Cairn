# Cairn 里程碑 13：跨会话协作

> 状态：已完成（S-01～S-07 已实施并合入，见 §6 实施记录）。
> 前置：顶层会话 worktree 已落地（`session.create { worktree: true }` → `createIsolated` → shadow Git worktree）。
> 上级文档：[架构设计](../architecture.md) §26；前一阶段：[M12](m12.md)。
> 相关决策：[ADR-0067](../adr/0067-session-collaboration.md)、ADR-0003、ADR-0005、ADR-0008、ADR-0031、ADR-0032、ADR-0053。
> 说明：本里程碑是新增能力，与 M12（稳定分发）无代码依赖，可在 M12 收尾后启动，或经所有者同意后并行。

## 1. 目标

同项目内的多个顶层会话可以异步协作：

1. 会话 A 的 agent（经 `send_message` 工具）或用户（经界面）能给会话 B 发消息 / 请求，B 收到通知，
   消息可回复、有已读状态；双方事件日志都可重放与审计。
2. 默认消息只注入 B 的下一轮上下文；开启会话级开关后，B 空闲时自动以无人值守方式处理。
3. 两个 worktree 会话改了同一文件时，改动集合并产生的冲突以结构化消息反馈给拥有该改动集的 agent，
   agent 可读取主工作区最新版本并在自己的 worktree 中重新编辑；用户仍可用现有界面覆盖。
4. 质量门槛不下降：覆盖率四项 ≥ 95%，`typecheck` / `lint` / `format:check` / `check:i18n` /
   `check:licenses` / `check:v8-ignore` / `check:file-size` 全绿；新增迁移与事件有测试。

## 2. 不在本轮范围

- 跨项目发送消息（只允许同项目，防上下文泄露）。
- 同步 RPC（跨会话挂起等待结果）：v1 只做异步信箱。
- 自动三方合并 / 块级自动合并（延续 ADR-0031 边界）。
- 消息的长期保留策略、全文检索；v1 只保证按会话可列出、未读可收敛。

## 3. 任务总览

一个子任务一个 PR；涉及同一文件时按依赖顺序合入，不并行开分支。

| 编号 | 任务 | 依赖 | 主要改动位置 |
|---|---|---|---|
| S-01 | 通信存储与协议 | 无 | `packages/storage`（迁移 `0041-session-messages`、repositories、types）、`packages/protocol` |
| S-02 | 主进程消息服务与渲染命令 | 01 | `apps/desktop/src/main/services/session-message-service.ts`、`renderer-gateway`、`startup` 装配 |
| S-03 | 宿主工具与上下文注入 | 01、02 | `agent-host`（`send_message`、`host.messages.inbox`、`prepareTurn` 注入）、`protocol` host-main |
| S-04 | 渲染层收件箱与发送 UI | 02、03 | `renderer` 收件箱 / 发送面板、`session-store`、i18n、e2e |
| S-05 | 自动处理开关 | 02、03 | 会话设置持久化、主进程自动发起无人值守轮、测试 |
| S-06 | 改动集冲突反馈给 agent | 02、03 | `change-set-service` 冲突报告、`read_main_file` 只读工具、重生成流程、测试 |
| S-07 | 文档、迁移与收尾 | 全部 | ADR-0067 定稿、架构 §26、CHANGELOG、发布验收 |

建议顺序：S-01 → S-02 →（S-03、S-04 可并行）→ S-05 → S-06 → S-07。

## 4. 任务详情

### S-01 通信存储与协议

- **目的**：先确定跨会话消息的持久化格式与事件契约，不改运行时。
- **交付**
  - 迁移 `0041-session-messages`：`session_messages` 表与按 `(to_session_id, status, created_at)`、
    `(from_session_id, created_at)` 的索引；字段与 ADR-0067 一致。
  - `packages/storage`：`SessionMessageRecord` 类型、repository（`listInbox` / `listSent` / `create` /
    `markRead`）与 storage facade 接口；契约测试（store-contract）。
  - `packages/protocol`：`SessionMessage` / `SessionMessageKind` / 事件 schema
    `session.message.sent` / `session.message.received` / `session.message.read`；新增可选字段保持向后兼容。
- **验收**：迁移前后库可打开；事件 schema 校验通过；存储契约测试覆盖增查与已读收敛。

### S-02 主进程消息服务与渲染命令

- **目的**：主进程成为唯一写入方，负责寻址校验、落库、事件与通知。
- **交付**
  - `SessionMessageService`：`send`（同项目、目标未归档校验）、`listInbox`、`listSent`、`markRead`；
    发送成功写发送方与接收方两条事件，并按 ADR-0032 策略发最小化系统通知。
  - 渲染命令 `session.message.send` / `session.message.list` / `session.message.read`；
    在 `renderer-gateway` 注册并接 `SessionCommands`。
  - 错误码 `session_message.target_not_found` 等；同项目校验在服务层完成，渲染层不可信。
- **验收**：单元测试覆盖同项目成功、跨项目 / 不存在 / 已归档拒绝、事件只写一次、通知不泄露正文；
  网关测试覆盖命令校验与转发。

### S-03 宿主工具与上下文注入

- **目的**：让 agent 能发消息、能读到发给自己的消息。
- **交付**
  - `host.messages.targets`：返回同项目未归档会话（id + 标题），供工具说明列目标。
  - `host.messages.send`：代理主进程发送；失败原因转成工具错误交给模型。
  - `host.messages.inbox`：返回当前会话未读消息（有长度上限，最多 N 条，超出折叠）。
  - `send_message` 工具：类别 `write`（默认 `ask`、可在权限规则里调整），在 `host-tool-registration` 登记；
    交互与无人值守运行都可注册，无人值守发送仍受权限判定。
  - `prepareTurn` 注入未读消息系统提示块，并在进入轮次时标记已读。
- **验收**：宿主集成测试（FakeRuntime）覆盖发消息、读收件箱、注入顺序与已读标记；工具在权限
  禁用时不注册；消息正文与目标会话 id 不进日志 / 事件多余字段。

### S-04 渲染层收件箱与发送 UI

- **目的**：用户能看到收到 / 发出的消息，并能手动发送与回复。
- **交付**
  - 收件箱面板（右侧工作台注册，与 `SessionPanels` 一致）：未读角标、列表、已读标记、回复入口。
  - 发送对话框 / 输入：同项目会话候选、标题与正文、发送失败提示。
  - `session-store` 接入 `session.message.*` 命令；i18n 中英文文案。
  - e2e：A 发消息 → B 列表可见 / 角标更新 → B 标记已读。
- **验收**：组件测试 + e2e 通过；消息内容不在系统通知正文（沿用 ADR-0032）。

### S-05 自动处理开关

- **目的**：允许 B 在空闲时自动处理收件箱请求，而不是等用户手动触发。
- **交付**
  - 会话级 `autoHandleInbox` 配置（存储迁移或会话设置复用），渲染层开关与文案。
  - 主进程：开启且目标会话空闲时，收到 `kind: 'request'` 消息即以无人值守方式发起一轮
    （复用 `promptScheduled` 语义，`unattended: true`）；发起成功后把该消息标为已读，发起失败时
    保留未读以免丢失；输入带不可信跨会话消息边界。
  - 权限与审批仍生效：自动运行产生的审批按无人值守规则处理（ADR-0018 无审批可用，需要审批的
    工具调用被拒绝并反馈给模型），不静默放行写操作，也不打开审批界面。
- **验收**：单测覆盖开关默认关、忙碌不重复发起、无人值守标志正确；e2e 覆盖开启后自动处理与关闭后
  只提示不运行。

### S-06 改动集冲突反馈给 agent

- **目的**：把 worktree 合并冲突从“只能用户选”扩展为“agent 可重新编辑”。
- **交付**
  - `change-set-service`：`apply` 产生冲突时生成结构化冲突报告，写入拥有该改动集的会话收件箱
    （`kind: 'request'`、来源系统合并器），含冲突路径与重做指令；事件沿用 `changeset.conflict`。
  - 只读工具 `read_main_file`（或等价能力）：agent 读取主工作区冲突文件当前内容；路径校验走
    `createPathResolver`，仅允许本会话 `conflict` 改动集路径，只读不改写。合并目标是会话 worktree 时
    （worktree 会话里的委派子运行），冲突报告改用普通 `read_file` 指向会话工作区。
  - agent 重新编辑后告知用户；创建并应用新改动集仍由用户在改动集界面完成（agent 没有合并工具）；
    `take-child` 覆盖仍走审批，`keep-main` 只读。
- **验收**：change-set 单测覆盖冲突报告生成与投递；宿主测试覆盖冲突报告注入与只读读取；
  用户界面 `keep-main` / `take-child` / `manual` 仍可用。

### S-07 文档、迁移与收尾

- **目的**：定稿决策、对齐架构与发布说明。
- **交付**：ADR-0067 状态改“已接受”；架构 §26 补跨会话协作边界；CHANGELOG 中英文条目；
  迁移与发布验收记录。
- **验收**：文档与实际实现一致；CHANGELOG 与版本发布流程通过。

## 5. 风险与待确认

- **自动处理的安全边界**：无人值守自动运行目标会话，可能放大成本 / 误操作。默认关闭 + 审批仍生效，
  实施时需确认无人值守模式下写类工具是否按既有规则询问（ADR-0018 / ADR-0053）。
- **冲突重做的体验**：agent 在自己的 worktree 里看到的是旧基线，需要可靠的 `read_main_file` 才能
  正确重做；若文件很大，冲突报告不能内嵌全文，只给路径与摘要。
- **通知量与上下文膨胀**：消息注入系统提示必须有界；同会话通知最小间隔沿用 ADR-0032。

## 6. 实施记录

- **S-01（#539）**：迁移 `0041-session-messages`（幂等建表与索引）、`SessionMessage` 协议与三个事件、
  SQLite 与内存仓储、存储契约测试；新增文件拆出 `session-message-types.ts` 与
  `memory-stores-messages.ts` 以满足文件大小门禁。
- **S-02（#543）**：`SessionMessageService`（同项目寻址、落库、`session.message.sent` / `received` /
  `read` 事件）、renderer-main 契约 `session.message.send` / `list` / `read`、`renderer-gateway` 与启动装配。
  服务端错误码：`session_message.not_found` / `target_not_found` / `cross_project` / `self_send`。
- **S-03（#544）**：host-main 契约 `host.messages.targets` / `send` / `inbox` / `read`；核心
  `send_message` 工具与 `formatInboxContext`；宿主 `prepareTurn` 注入未读消息并标记已读；
  `host-supervisor` 与启动装配接线。`send_message` 实现为类别 `write`（默认 `ask`，权限规则可调整），
  以符合现有权限引擎“强制拦截不可被 allow 规则覆盖”的语义，ADR-0067 已同步。
- **S-04（#545）**：渲染层收件箱面板 `MessagesPanel`（收件箱 / 已发送、标为已读、回复、写消息表单与
  错误提示）、`session-store` 的 `messages` 切片（`listMessages` / `sendMessage` / `markMessageRead`，
  收到 `session.message.*` 事件自动刷新）、标签栏未读角标、中英文文案与 e2e 流程。
- **S-05（#546）**：迁移 `0042-session-auto-handle-inbox`（幂等加列，默认关）与存储/内存/契约测试；
  `SessionSummary.autoHandleInbox` 与 `session.setAutoHandleInbox` 命令；主进程 `startup-messages`
  接线 `createAutoHandleInbox`（仅请求、开启、空闲时先 `promptScheduled` 无人值守运行，成功后再标已读；
  提示词框定不可信消息）；收件箱面板会话级开关、中英文文案与单测 / e2e。
- **S-06（#547）**：迁移 `0043-session-message-system-sender`（`from_session_id` 可空）；消息服务新增
  `sendSystem` 系统来源投递；`change-set-service` 合并冲突时经 `buildConflictReport` 写入拥有该改动集的
  会话收件箱（`kind: 'request'`）；宿主新增只读工具 `read_main_file` 与 `host.mainFile.read`
  （`createPathResolver(projectPath)` 校验，仅允许本会话 `conflict` 改动集路径，截断 / 二进制保护；
  冲突报告按合并目标给 `read_main_file` 或 `read_file` 指引）；系统消息注入与收件箱展示兼容。
- **审阅跟进**：宿主消息工具新增 `read_message` / `host.messages.get` 读取被截断消息全文并每轮刷新
  `send_message` 目标；自动处理改为成功后标已读、失败保留未读并框定不可信消息；接入接收消息系统通知
  （仅会话标题与固定文案）；`read_main_file` 限制为冲突路径；重复标已读不重复发事件；计划中无人值守
  审批说明按 ADR-0018 对齐为拒绝而不是进入活动中心。
- **S-07（本 PR）**：ADR-0067 状态改为「已接受（已实施）」并补实施记录；`docs/adr/README.md` 同步；
  架构 §26 增补 M13 里程碑与状态，并新增 §29「M13 跨会话协作实现边界」；CHANGELOG `[Unreleased]`
  补中英文用户可见变更。迁移 `0041` / `0042` / `0043` 已由 `storage-upgrade-smoke.test.ts`（35 → 43）
  与 `check-i18n` / `check:version` 覆盖；本次不改版本号（0.2.5 已发布），随下一版本发布。
- **界面精简（2026-12-19）**：移除右侧工作台「会话消息」面板、首页入口、标签栏未读角标与面板内用户操作；
  保留后台信箱、`session-store` 消息切片、`session.message.*` 命令、`@会话`、`send_message` /
  `read_message` 与未读注入。会话级自动处理开关迁到左侧会话操作菜单（默认关闭，沿用持久化与错误反馈）；
  改动集冲突文件展开处补充通知助手重新编辑、由用户在此继续合并的说明，现有冲突操作与报告投递不变。
