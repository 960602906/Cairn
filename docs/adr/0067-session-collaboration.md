# ADR-0067 跨会话通信与文件冲突反馈

- 状态：已接受（已实施，S-01～S-06）
- 日期：2026-12-17
- 相关决策：[ADR-0003](0003-agent-in-utility-process.md)（每个会话一个宿主进程）、
  [ADR-0005](0005-event-log-as-source-of-truth.md)（事件日志是唯一事实来源）、
  [ADR-0008](0008-checkpoints-and-hunks.md)（检查点与改动记录）、
  [ADR-0019](0019-memory-scopes.md)（记忆范围）、
  [ADR-0020](0020-hub-and-spoke-delegation.md)（委派模式）、
  [ADR-0031](0031-isolated-workspaces.md)（隔离工作区与改动集合并）、
  [ADR-0032](0032-activity-center.md)（活动中心与跨会话聚合）、
  [ADR-0053](0053-scheduled-tasks.md)（无人值守运行）

## 背景

顶层会话已经支持独立 worktree（`session.create` 传 `worktree: true`，由 `session-manager.createIsolated`
→ shadow Git 检查点 → `git worktree` 创建，改动集合并复用 M4-09 的 `change-set-service`）。但会话之间没有
定向通信能力：

- 唯一的跨会话通道是记忆（ADR-0019），它是共享笔记，没有“谁发给谁、已读 / 未读、回复链”语义，
  也不产生定向通知。
- 同项目的两个 worktree 会话改了同一个文件时，冲突只在改动集合并（`changeset.apply`）时被发现；
  当前只能由用户在界面上选择 `keep-main` / `take-child` / `manual`，拥有该改动集的会话 agent 拿不到
  结构化反馈，无法自己重新编辑。
- 委派（ADR-0020 / ADR-0030）只覆盖**同一会话内**的父子运行，不能表达“顶层会话 A 给顶层会话 B 发任务”。

需求：会话 A 能异步给同项目的会话 B 发消息 / 请求，B 的 agent 可以在下一轮处理或按配置自动处理，并能回复；
两个 worktree 会话冲突时，把冲突文件列表作为结构化消息反馈给 B 的 agent 重新编辑。

## 决定

1. **异步信箱是通信原语。** 新增 `session_messages` 表（迁移 `0041-session-messages`）与事件
   `session.message.sent` / `session.message.received` / `session.message.read`。消息字段：
   `messageId`、`fromSessionId`、`toSessionId`、`replyToMessageId?`、`kind: 'note' | 'request'`、
   `title?`、`content`、`status: 'unread' | 'read'`、`createdAt`。表用于按会话查询收件箱，
   事件用于实时推送与审计，界面收件箱由事件投影得出（与记忆提案、活动中心一致）。
2. **只允许同项目寻址。** 发送前主进程校验 `fromSessionId` 与 `toSessionId` 属于同一 `projectId`、
   目标存在且未归档；目标不存在或已归档时报 `session_message.target_not_found`，跨项目发送报
   `session_message.cross_project`（给自己发送报 `session_message.self_send`）。跨项目发送不是第一版目标，
   避免上下文跨项目泄露。
3. **模型与用户共用一条发送路径。** 宿主新增 `send_message` 工具（类别 `write`：默认 `ask`，可
   在权限规则里调整；只读模式拒绝、自动模式放行），经新端点 `host.messages.send` 交给主进程；渲染层新增
   `session.message.send` / `session.message.list` / `session.message.read` 命令，走同一个主进程
   消息服务。`send_message` 的目标候选由 `host.messages.targets` 给出（同项目未归档会话，每轮
   `prepareTurn` 刷新），与 `delegate` 工具的 `host.delegate.targets` 同一模式。注入预览被截断时，
   模型用只读工具 `read_message` 经 `host.messages.get` 按 `messageId` 读取发给本会话的全文。
4. **投递默认注入下一轮，可配自动处理。** 主进程落库、写双方事件，并按 ADR-0032 的最小化策略发
   系统通知（只含会话标题与固定文案，不含消息内容；点击打开接收会话）。宿主在 `prepareTurn` 经
   `host.messages.inbox` 取未读消息，以有界长度注入系统提示（与 `host.memory` 的注入路径一致）；
   进入轮次时标记为已读。新增会话级开关 `autoHandleInbox`（默认关闭）：开启且目标会话空闲时，主进程
   以无人值守方式（复用 ADR-0053 的 `promptScheduled` 语义）用消息内容发起一轮处理（消息按不可信
   数据框定）；发起成功后才把消息标为已读，发起失败时消息留在收件箱，避免静默丢失。默认不自动运行，
   保持“默认安全”。
5. **三方合并与冲突反馈。** `changeset.apply` 对每个修改过的文本文件按工作区创建时的基线做三方合并
   （`git merge-file`）：主工作区相对基线未改时直接写会话版本；不重叠改动自动合并写主工作区；同处
   改动保持冲突不写；主目录与要写入内容相同视为成功；二进制与超过 diff 上限的文件不自动合并。写前
   仍建 `before_merge` 检查点。冲突时除 `changeset.conflict` 事件外，生成结构化冲突报告写入拥有该
   改动集的会话收件箱（`kind: 'request'`，系统来源），指令先于路径列表输出，长路径折叠时不会把步骤
   挤出长度上限。指令按合并目标区分：目标是主工作区（项目根）时用 `read_main_file` 读取最新版本；
   目标是会话 worktree 时用普通 `read_file` 读取会话工作区（委派子运行的冲突发生在该 worktree 内）。
   冲突发生时记录主目录内容指纹，`read_main_file` 成功读取非截断内容时记录会话看到的主目录指纹。
   agent 重新编辑后告知用户；用户在原改动集上选择 `continue`（继续合并已解决版本），服务校验主目录
   仍与会话读取指纹一致且工作区已重新编辑后写回并接受该文件，不需要新建改动集；主目录又变化时拒绝
   并再次写冲突报告。用户仍可用 `keep-main` / `manual`，界面展示不退化。
6. **冲突解决走权限与审批，`take-child` 移除。** 只读工具 `read_main_file` 仅允许读取本会话
   `conflict` 状态改动集里的路径（不能当任意项目文件读取器）。`take-child` 不再提供，旧接口请求以
   `changeset.unsupported_resolution` 明确拒绝且不写主目录、不改状态、不建检查点。`continue` 写入
   已重新编辑的工作区内容，仍由用户显式触发并受会话忙碌状态约束；只读 / `keep-main` 可放宽。
   块级自动合并仍不在范围内（延续 ADR-0031 的边界）。
7. **普通会话写入前内容指纹校验。** 每个会话（宿主进程）按绝对路径记录最后一次完整读取或成功写入
   的文件内容 SHA-256；局部读取、截断与大纲输出不算完整读取。`write_file` / `edit_file` 在同一文件的
   跨进程短锁内完成会话指纹检查与写入（该检查在完全访问模式下同样生效）：已有文件未完整读取，或
   读取后被其他会话改过 / 删除，拒绝写入并要求重新读取；新建不存在的文件不受限。锁只覆盖一次检查与
   写入，不做跨轮次长锁；命令行工具改文件不经过这两个工具，不拦截。

## 备选方案

- **宿主直连通道**：两个 utilityProcess 直接通信。违背“主进程是唯一写入方、宿主不持有其他会话
  数据”的边界，也无法持久化、审计与断线恢复，否决。
- **复用记忆作为通道**：没有定向、已读 / 未读、回复链与通知语义，无法可靠投递，只能作为补充，
  不能替代信箱，否决。
- **同步 RPC（跨会话 delegate）**：跨宿主长等待、取消、崩溃恢复与事件归属都显著复杂；v1 用异步
  信箱，后续若需要可在其上叠加同步等待语义，不推翻本决定。
- **跨轮次文件锁**：整轮对话持有文件锁让其他会话等待，易死锁、跨进程恢复复杂，且与已选定的 worktree
  隔离冲突，否决。只在 `write_file` / `edit_file` 的指纹检查与写入这一短临界区内使用临时目录锁文件
  （带超时与陈旧锁清理），不做跨轮次长锁。

## 后果

- 新增数据库迁移与三类事件。旧客户端收到未知事件按既有规则只推进 `seq`，不会崩溃，但也不会展示
  新消息——因此事件随功能一起发布。
- 需要会话级 `autoHandleInbox` 配置的持久化（沿用会话设置 / 存储迁移模式），并明确无人值守自动
  处理仍受目标会话权限、审批与限额约束。
- 消息正文与冲突报告会进入模型上下文，必须有长度上限与脱敏（不携带凭据，不把整个文件内容塞进
  上下文）；单次注入只取未读消息中有限数量，超出折叠。
- 消息与通知需要有界：同会话通知最小间隔沿用 ADR-0032；消息保留 / 清理策略随实现确认，避免无限
  增长。
- 冲突反馈让 agent 参与合并；`continue` 写回主目录属于写操作，必须由用户触发并校验主目录指纹，
  审批门槛不得低于现有改动集合并，否则会绕过审阅；`take-child` 已移除。

## 实施记录（2026-12-18）

按 [M13 计划](../plan/m13-session-collaboration.md) 分阶段实施并合入 `main`：

- **S-01（#539）**：迁移 `0041-session-messages`（`session_messages` 表与索引、级联删除）、协议
  `SessionMessage` 与 `session.message.sent` / `received` / `read` 事件、SQLite 与内存仓储。
- **S-02（#543）**：`SessionMessageService`（同项目寻址校验、落库、事件发布）与 renderer-main
  `session.message.send` / `list` / `read` 命令。
- **S-03（#544）**：host-main `host.messages.targets` / `send` / `inbox` / `read`、core `send_message`
  工具与 `formatInboxContext`、宿主 `prepareTurn` 注入未读消息并标记已读。`send_message` 类别取
  `write`（默认 `ask`，可由权限规则调整）以符合现有权限引擎“强制拦截不可被 allow 规则覆盖”的语义。
- **S-04（#545）**：渲染层收件箱面板（收件箱 / 已发送、标为已读、回复、写消息）、`session-store`
  `messages` 切片、标签栏未读角标与中英文文案。
- **S-05（#546）**：迁移 `0042-session-auto-handle-inbox`、`SessionSummary.autoHandleInbox`、
  `session.setAutoHandleInbox`；开启且目标空闲时收到 `kind: 'request'` 以 `promptScheduled`
  语义发起无人值守一轮，成功后再标已读（失败保留未读），提示词带不可信消息边界。
- **S-06（#547）**：迁移 `0043-session-message-system-sender`（系统来源消息无 `fromSessionId`）、
  `changeset.apply` 冲突时写入结构化冲突报告（`kind: 'request'`，系统合并器来源），宿主只读工具
  `read_main_file` / `host.mainFile.read`（`createPathResolver(projectPath)` 校验，只允许本会话
  `conflict` 改动集路径，截断与二进制保护）。
- **后续增强**：主输入框 `@` 候选加入同项目会话；选中后随 `session.prompt` / `session.editMessage` 传
  `PromptSession[]`，主进程校验同项目、未归档与标题后展开成固定交接提示（写入 `message.user.context`，
  并随 `message.user.sessions` 落库供界面高亮与编辑重发），由当前会话 Agent 结合本轮文件、图片和附件
  用 `send_message` 发送完整消息。自然语言直接要求 Agent 通知会话的既有路径不变；跨会话消息仍是纯文本，
  项目内文件以路径/摘要交接，粘贴图片与设计稿由当前 Agent 理解后在正文说明。
- **验收跟进（2026-12-18）**：修正本 ADR 的错误码说明（缺失/归档目标 `session_message.target_not_found`，
  跨项目 `session_message.cross_project`）；补充真实应用进程 e2e 与真实模型验收，覆盖归档/缺失目标拒绝、
  截断消息 `read_message` 全文读取、worktree 合并冲突报告写入收件箱与 `read_main_file` 读取主工作区；
  修复窄屏浮层打开时切换会话后主聊天区仍被 inert 阻塞的问题（切换会话时浮层自动收起，宽屏常驻保持）。
- **审阅跟进（2026-12-18）**：新增 `read_message` / `host.messages.get` 读取被截断消息全文；
  `send_message` 目标列表按轮刷新；冲突报告按合并目标给出可执行步骤并前置指令；自动处理改为
  成功发起后再标已读并框定不可信消息；接入消息接收系统通知（正文不含消息内容）；`read_main_file`
  仅允许本会话冲突路径；重复标已读不再重复发事件。
- **界面精简（2026-12-19）**：移除右侧工作台「会话消息」面板、首页入口、标签栏未读角标及面板内的收件箱 /
  写消息 / 回复 / 标为已读操作；后台 `session_messages`、`session-store` 消息切片、`session.message.*`
  命令、`@会话`、`send_message` / `read_message` 与未读注入保留。「空闲时自动处理收到的请求」迁到左侧
  会话操作菜单（默认关闭，沿用会话级持久化与失败反馈）；改动集审查的冲突文件展开处向用户说明已通知本会话
  助手读取最新内容并在其工作区重新编辑，改好后由用户在此继续合并。
- **冲突与并发写入修复（2026-12-19）**：`changeset.apply` 改为按文件三方合并（`git merge-file`，
  主目录未改直接写、不重叠自动合并、重叠保持冲突并报告、内容相同成功、二进制/过大不自动合并、写前
  仍建检查点）；冲突时记录主目录指纹，`read_main_file` 记录会话看到的主目录指纹，冲突文件支持在
  原改动集上 `continue` 继续合并（工作区须已重新编辑、主目录须未再变化，否则拒绝并重新报冲突），
  不再需要新建改动集；移除并拒绝 `take-child`；普通会话 `read_file` 仅完整读取时记录会话内容
  SHA-256 指纹（局部/截断/大纲不记录），`write_file`/`edit_file` 在同一文件的跨进程短锁内按会话
  指纹校验后写入（完全访问模式同样生效），冲突错误码与中英文文案、冲突报告与界面按钮同步更新。
