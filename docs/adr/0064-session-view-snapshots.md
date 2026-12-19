# ADR-0064 会话投影快照

- 状态：已接受（实施完成）
- 日期：2026-12-10
- 相关决策：[ADR-0005](0005-event-log-as-source-of-truth.md)（事件日志是唯一事实来源）、
  [ADR-0046](0046-message-edit-and-regenerate.md)（编辑与重新生成使用追加式回退事件）、
  [ADR-0009](0009-ipc-contract-versioning.md)（IPC 契约）、
  [ADR-0033](0033-run-inspector-and-snapshots.md)（运行上下文快照，存储模式参考）
- 实现：`packages/storage/src/sqlite/migrations/0036-session-view-snapshots.ts`、
  `packages/storage/src/sqlite/repositories/session-view-snapshots.ts`、
  `packages/core/src/session-view/snapshot.ts`、
  `apps/desktop/src/main/services/session-manager.ts`、
  `apps/desktop/src/main/services/renderer-gateway.ts`、
  `apps/desktop/src/renderer/session-store/helpers.ts`

## 背景

打开会话时，`session.subscribe({ afterSeq: 0 })` 返回该会话的全部持久化事件，渲染层再用
`reduceSessionEvents` 从头归约。事件越多，打开越慢：M11-01 的基线里，2000 轮会话的完整归约
约 5.8 秒，500 个会话的启动恢复也随会话数线性增长。

事件日志必须保持唯一事实来源（ADR-0005）。因此不能把归约结果当成可写的第二份数据，只能把它
当作可随时丢弃的缓存。

## 决定

### 1. 快照内容与存储

- 快照保存 `SessionView` 的 JSON 序列化结果、对应的 `lastSeq`（持久化事件的 seq）和归约器版本
  `SESSION_VIEW_VERSION`。版本号在任何会改变投影字段或语义的改动时提升。
- 新表 `session_view_snapshots(session_id PRIMARY KEY, seq, version, payload, created_at)`，
  外键 `ON DELETE CASCADE`；每个会话只保留最新一份。删除会话时仓储也会显式删除，避免依赖外键设置。
- 存储层只存取 `payload` 字符串，不解析；校验与反序列化在 `@cairn/core` 完成。

### 2. 生成时机

- 根运行 `turn.completed` 之后按会话防抖 1 秒；期间有新事件或回退则取消。
- 只在会话空闲（没有进行中的运行、没有排队输入）、没有进行中的实时消息时生成。
- 仅当 `view.lastSeq - 上次快照.seq >= 200` 时写入，避免频繁重写大对象。
- 使用 `view.lastSeq` 而不是事件服务的当前 seq：实时增量不落库，快照必须对应一个可补发的持久化时点。

### 3. 读取与补发

- `session.subscribe` 新增可选结果字段 `snapshot?: { seq, version, view }`；旧调用方不传快照存储时
  行为不变。
- 只有 `snapshot.seq >= afterSeq` 时才返回快照；`events` 只包含快照之后的事件，`lastSeq` 是补发后的游标。
- 渲染层以快照为基座，再归约补发事件和订阅握手前缓冲的实时事件。`reduceSession` 的
  `seq <= lastSeq` 规则保证重叠事件幂等。
- 主进程内部 `getView` 也先读快照、再补 `events.readAfter(snapshot.seq)`，让重启恢复、产物面板等
  路径共享同一优化。

### 4. 失效规则

以下任一情况都删除快照并回退全量归约：

- `version` 不等于 `SESSION_VIEW_VERSION`；
- 反序列化失败，或 `sessionId` / `lastSeq` 与记录不一致；
- 会话收到 `conversation.rewound`（编辑、重新生成、删除本轮）；
- 未来若允许 `checkpoint.restored.truncateConversation`，也必须同样失效；
- 存储读取或写入失败（只记录诊断，不影响会话）。

快照不是事实来源：删掉快照只影响打开速度，不影响正确性。任何异常都必须回退到事件日志。

## 后果

- 长会话首次打开与进程重启恢复不再全量归约；快照缺失时仍保持原有行为。
- 多一份可丢弃的缓存表与写入路径；写入失败只影响性能。
- 归约器版本升级会让旧快照整体失效，需要在发布说明里预期一次性的打开变慢。
- 测试必须覆盖「快照 + 增量归约 ≡ 全量归约」、损坏快照回退、回退事件失效和订阅无重复无遗漏。
