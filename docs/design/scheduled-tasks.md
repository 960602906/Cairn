# 定时任务设计

> 状态：已实施（M9，随 0.1.11 beta 发布）
> 相关决策：[ADR-0053](../adr/0053-scheduled-tasks.md)、[ADR-0018](../adr/0018-interactive-and-unattended-runs.md)、
> [ADR-0007](../adr/0007-rule-based-permissions.md)
> 上级文档：[架构设计](../architecture.md)、[M9 计划与验收](../plan/m9.md)

## 1. 目标与边界

用户可以在 Cairn 里配置定时任务：选择项目、写一段 Prompt、指定 Cron 或一次性时间。到点后
主进程自动新建一个普通会话，把 Prompt 发给 Agent，以无人值守方式运行；运行结束后用户
可以直接在这个会话里继续追问，与手动新建的会话没有区别。

边界：

- 只在应用运行时调度；应用关闭、系统休眠期间不执行，启动后不补跑。
- 启动时将错过的 Cron 触发记录为“已跳过”，并展示可手动运行的提示；不会自动补跑无人值守任务。
- 一次触发只发起一个会话与一条 Prompt；不做工作流、DAG、失败自动重试或多步编排。
- 时区为系统本地时区；不支持按任务选择时区。
- 定时会话在项目工作区运行；不自动创建隔离 worktree。

## 2. 模块与文件

| 层 | 文件 | 职责 |
|---|---|---|
| 核心 | `packages/core/src/cron.ts` | 5 段 Cron 解析、校验、下次触发与 `nextRuns` 预览 |
| 协议 | `packages/protocol/src/schedule.ts` | 任务、计划、运行记录、输入 schema 与错误码 |
| 协议 | `packages/protocol/src/contracts/renderer-main.ts` | `schedule.*` 请求与 `schedule.changed` |
| 存储 | `packages/storage/src/types.ts` | `ScheduledTaskStore` 接口与记录类型 |
| 存储 | `packages/storage/src/sqlite/migrations/0028-scheduled-tasks.ts` | 两张表与索引 |
| 存储 | `packages/storage/src/sqlite/storage.ts` | SQLite 实现 |
| 主进程 | `apps/desktop/src/main/services/schedule-service.ts` | 定时器、触发、重叠、运行状态、runNow/preview |
| 主进程 | `apps/desktop/src/main/services/session-manager.ts` | 普通会话创建、首轮无人值守、用户接管时切换宿主模式 |
| 主进程 | `apps/desktop/src/main/startup.ts` | 组装、启停、按会话权限 |
| 主进程 | `apps/desktop/src/main/services/renderer-gateway.ts` | IPC 处理与推送 |
| 界面 | `apps/desktop/src/renderer/settings/ScheduledTasksSettings.tsx` | 列表与管理 |
| 界面 | `apps/desktop/src/renderer/settings/ScheduledTaskDialog.tsx` | 分组创建/编辑、预设频率与 Cron 预览 |
| 对话工具 | `packages/core/src/schedule-tools.ts`、`apps/desktop/src/agent-host/schedule-host.ts` | 交互式会话内的 `schedule_*` 工具与审批门禁 |

## 3. 数据模型

### 3.1 `scheduled_tasks`

| 列 | 类型 | 说明 |
|---|---|---|
| `task_id` | TEXT PK | 任务 id |
| `title` | TEXT | 用户可见名称，非空 |
| `project_path` | TEXT | 绝对路径；创建时复用会话的已登记/已确认校验 |
| `prompt` | TEXT | 预设 Prompt，非空、有长度上限 |
| `agent_id` / `agent_version` | TEXT / INTEGER | 可选；省略时用运行默认 Agent |
| `model_provider_id` / `model_id` | TEXT | 可选；省略时用项目/设置默认模型 |
| `permission_mode` | TEXT | `read-only`（默认）/`auto`/`full-access` |
| `schedule_kind` | TEXT | `cron` 或 `once` |
| `schedule_expr` | TEXT | Cron 表达式，或一次性时间的 epoch 毫秒 |
| `timezone` | TEXT | 预留；v1 写 NULL 表示本地时区 |
| `enabled` | INTEGER | 0/1 |
| `next_run_at` | INTEGER | 下次触发的 epoch 毫秒；停用时为 NULL |
| `last_run_at` | INTEGER | 最近一次触发时间 |
| `last_status` | TEXT | `running`/`completed`/`failed`/`aborted`/`skipped`/`error` |
| `last_session_id` | TEXT | 最近一次触发的会话 |
| `run_count` | INTEGER | 触发次数（不含跳过） |
| `created_at` / `updated_at` | INTEGER | 时间戳 |

索引：`(enabled, next_run_at)`，供调度器取最早任务。

### 3.2 `scheduled_task_runs`

| 列 | 类型 | 说明 |
|---|---|---|
| `run_id` | TEXT PK | 运行记录 id |
| `task_id` | TEXT | 外键，任务删除时级联删除 |
| `scheduled_for` | INTEGER | 本次对应的计划时间 |
| `session_id` | TEXT | 触发创建的会话；跳过时为 NULL |
| `status` | TEXT | `running`/`completed`/`failed`/`aborted`/`skipped`/`error` |
| `detail` | TEXT | 失败原因或跳过原因，已脱敏 |
| `started_at` / `finished_at` | INTEGER | 时间戳 |

索引：`(task_id, started_at DESC)`。

## 4. Cron 语义

### 4.1 语法

```
minute hour day-of-month month day-of-week
```

- `*`：任意值；`,`：列表；`-`：范围；`/`：步进（`*/15`、`1-30/5`）。
- 月与周支持英文缩写（`JAN`、`MON`），周 `7` 等价 `0`（周日）。
- 不接受秒字段、`@daily` 宏、`?`、`L`、`W`、`#`。
- 日与周同时受限时按「任一匹配」；只限一个时按该字段匹配。

### 4.2 下次触发

`nextCronOccurrence(schedule, from)` 返回严格大于 `from` 的第一个本地墙钟时刻。实现按天推进
（最多扫描若干年），再在当天按小时/分钟匹配，避免逐分钟扫描。对每个候选：

1. 用 `new Date(year, month, day, hour, minute)` 构造本地时间；
2. 回读 `getFullYear/getMonth/...`，不一致说明落在夏令时缺口，跳过；
3. 同一墙钟在夏令时重叠时只返回一次。

`nextCronOccurrences(schedule, from, count)` 供界面预览未来 3 次。校验时如果有限时间内
找不到下一次（如 2 月 31 日），报「计划永远不会触发」。

## 5. ScheduleService

### 5.1 依赖

```ts
interface ScheduleServiceOptions {
  storage: Pick<Storage, 'scheduledTasks' | 'sessions' | 'projects'>
  sessions: Pick<SessionManager, 'create' | 'promptScheduled' | 'isBusy'>
  events: Pick<SessionEventService, 'subscribe'>
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  createId?: () => string
  maxConcurrent?: number       // 默认 2
  onRunFinished?: (run, task) => void
  onChange?: () => void        // 推送 schedule.changed
  onError?: (error: unknown) => void
}
```

### 5.2 生命周期

- `start()`：标记运行中；读取所有启用任务，`next_run_at` 缺失或已过期的按当前时间重算；
  订阅会话事件；`arm()`。
- `stop()`：清定时器、取消订阅、标记关闭；之后不再触发。
- `arm()`：取启用任务中最早的 `next_run_at`，设置一个 `setTimeout`（上限 24.8 天）；
  到点后调用 `fire()`，重新 `arm()`。

### 5.3 触发流程

```
fire()
  for each enabled task with next_run_at <= now (按时间排序):
    trigger(task, scheduledFor)
  arm()

trigger(task, scheduledFor)
  if task 已删除/停用 -> return
  if 同一任务仍有运行中的会话 -> 记录 skipped，重算 next，return
  if 全局运行中的定时任务 >= maxConcurrent -> 记录 skipped/延迟？(默认跳过)，return
  session = sessions.create({ projectPath, title })
  run = storage.scheduledTasks.createRun({ taskId, scheduledFor, sessionId })
  try:
    sessions.promptScheduled(session.sessionId, task.prompt)  // 首轮强制 unattended
    更新 task: last_run_at, last_status='running', last_session_id, run_count+1
  catch error:
    记录 run 失败，更新 last_status='error'
  重算 next_run_at；一次性任务 enabled=0
  onChange()
```

会话结束（`turn.completed` / `turn.failed` / `run.failed` / `turn.aborted`，按实际事件类型）
时，按 `sessionId` 找到最近的运行记录，更新 `status` 与 `finished_at`，更新任务的
`last_status`，调用 `onRunFinished` 发通知并 `onChange`。

### 5.4 公开命令

- `list()`：任务列表 + 最近运行记录（每个任务最近若干条）。
- `create(input)` / `update(input)` / `remove(id)` / `setEnabled(id, enabled)`。
- `runNow(id)`：立即触发，`scheduledFor = now`，不改变下一次计划。
- `preview(spec)`：校验计划并返回未来 3 次；无效时返回错误。

所有写操作在返回前持久化并 `onChange()`；校验在协议层与存储层各做一次。

## 6. 会话与权限

### 6.1 任务会话

- 定时任务通过公开的 `sessions.create` 创建**普通会话**；不增加新的会话种类。
- `promptScheduled` 是内部入口：给 `runPrompt` 传 `unattended: true`，首轮以无人值守方式运行；
  公开 `session.prompt` 不受限制，用户在运行结束后可以直接继续追问。
- 宿主进程的运行模式固定在启动参数里。任务轮结束后宿主仍空闲存活时，用户第一次追问会
  停掉旧的无人值守宿主、以 `interactive` 启动新宿主，并开一条新的交互运行。
- `ScheduleService` 在进程内记住任务创建的会话（`isTaskSession`），用于跳过重复的系统通知
  与后台摘要；任务轮结束后释放任务权限映射，用户追问时回到全局权限。
- 历史 `kind='scheduled'` 会话由迁移 `0035` 统一转为 `normal`；旧记录仍保留只读拒绝逻辑，
  避免降级写回的数据被意外以交互模式恢复。

### 6.2 权限

- 启动宿主时，`resolvePermissionRules(sessionId, agent)`：
  - 从 `ScheduleService.permissionPresetFor(sessionId)` 取当前任务运行的权限模式；
  - 用 `applyPreset(rulesForSession(sessionId), mode)` 替换预设，保留用户规则；
  - `auto` 与通用全自动预设一致；`full-access` 放行所有工具。
  - 任务轮结束、映射释放后，用户追问的宿主按全局规则与全局权限模式启动。
- `resolvePermissionMode` 按会话解析：当前任务运行使用任务保存的模式，旧版 `scheduled`
  会话无映射时只读，其余会话使用全局设置；`full-access` 只影响对应运行，不改变全局。
- 无人值守审批门仍立即 `deny`；任务没有放行的调用失败并把原因交给模型。
- 默认 `read-only`；`auto`/`full-access` 在界面显式选择并二次确认。

## 7. IPC 与界面

### 7.1 协议

`MainForRenderer` 新增：

- `schedule.list` → `{ tasks: ScheduledTask[] }`
- `schedule.create` / `schedule.update` → `ScheduledTask`
- `schedule.remove` / `schedule.setEnabled` / `schedule.runNow` → `{ tasks: ScheduledTask[] }`
- `schedule.preview` → `{ runs: number[] }` 或错误

事件：`schedule.changed`（无负载），界面重新读取 `schedule.list`。

### 7.2 设置页

- 新分区 `scheduled`，放在「模型与能力」或「应用」分组（实现时按现有分组选择）。
- 列表行：标题、项目、计划摘要、下次运行（相对时间）、最近状态、启用开关、运行一次、
  编辑、删除。
- 对话框：项目选择器、标题、Prompt、可选 Agent/模型、权限模式（带风险说明）、
  Cron/一次性切换、Cron 输入与未来 3 次预览、启用。
- 空状态说明「只在 Cairn 运行时触发，关闭后不补跑」。

### 7.3 通知

完成/失败时发系统通知，标题「Cairn 定时任务」，正文包含任务标题与结果；尊重
`activityNotifications`，前台且窗口聚焦时沿用现有抑制规则。

## 8. 测试

| 层次 | 覆盖 |
|---|---|
| Cron | 字段解析、列表/范围/步进、日与周 OR、月份/周名、非法表达式、永不触发、闰年、DST 缺口/重叠（固定 `TZ`） |
| 存储 | `store-contract.ts`：创建/读取/更新/删除、启用过滤、运行记录、级联删除 |
| 服务 | 假时钟/假定时器：启动重算、到点触发、重叠跳过、全局上限、一次性停用、runNow、错误隔离、完成状态、权限映射 |
| 会话 | 普通会话创建、首轮无人值守、任务权限映射、用户追问时重启为交互宿主 |
| 协议 | `schedule.*` schema 校验、长度上限、非法路径 |
| 界面 | 列表、创建/编辑、Cron 预览、启停、删除、错误提示 |
| 端到端 | 一次性任务约 2 秒后触发；断言普通会话创建、Prompt 发送、状态与自动停用；用户可继续追问；关闭应用不触发 |

## 9. 风险与后续

- **会话增长**：每次触发新建会话；后续可加保留上限或自动归档。
- **系统休眠/时钟回拨**：单定时器 + 每次重算 + 触发前校验，尽量只触发一次；极端情况下
  可能延迟，不补跑。
- **破坏性写入**：`auto`/`full-access` 直接改项目工作区，仅靠检查点回退；界面必须警示。
- **隔离执行**：后续可给任务增加「隔离 worktree」选项，复用 ADR-0031。
- **工作流编排**：仍是非目标；本设计只覆盖按时间发起一次会话。
