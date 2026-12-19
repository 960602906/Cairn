# 代码质量审查报告（2026-11-28）

> 审查对象：当前工作区（提交 `b883a88`）的代码本身，不针对某个 diff。
> 审查方式：全量静态阅读 + 运行 lint / typecheck / format / i18n / 全量测试；关键结论逐条打开文件核对，其中「P0-1」已用临时用例实际复现。
> 本文是审查记录，不是 ADR，不代表已做出的架构决策。

## 1. 概要

Cairn 的整体工程质量在同类项目中属于上游：TypeScript 配置严格，依赖边界有自定义 ESLint 规则兜底，测试量与源码接近 1:1，CI 覆盖三个平台。主要风险集中在四处：

1. **删除会话**在真实数据（带 diff 块）上会触发 SQLite 外键错误；已复现，且现有契约测试恰好绕过。
2. **发布打包**把签名/公证口令暴露给 `npm install` 执行的依赖安装脚本，属于供应链风险。
3. **MCP 第三方工具**没有路径/命令目标，绕过敏感文件、越界与 Agent 白名单守卫；「始终允许」还会退化为按工具名全局放行。
4. **无人值守运行**的委派子 Agent 没有继承 `unattended`，遇到 `ask` 会永久等待审批。

除此之外，还有内置审查团队与只读约束互相矛盾、会话列表全量重放事件、长耗时 IPC 与 30 秒超时冲突、渲染层缺少 ErrorBoundary 等较高优先级问题。

## 2. 审查范围与方法

- 代码范围：`apps/desktop/src`（main / renderer / agent-host / preload / shared）、`packages/*/src`、`scripts/`、`tooling/`、`.github/workflows/`。
- 运行项：
  - `pnpm lint`：通过
  - `pnpm typecheck`：通过
  - `pnpm format:check`：通过
  - `pnpm check:i18n`：通过
  - `pnpm test`：通过
- 未运行项：Playwright e2e、打包/安装包校验、性能验收（`test:perf`）。涉及这些链路的结论均来自静态阅读。

## 3. 客观指标

| 指标 | 数值 |
|---|---|
| 源文件 | 437 个（不含测试） |
| 源码行数 | 101,577 行 |
| 测试行数 | 约 102,069 行（≈1:1） |
| 测试执行 | 348 个测试文件通过、4 个跳过；5469 个用例通过、9 个跳过；108 秒 |
| 源码中的 TODO/FIXME/HACK | 0 |
| 源码中的 `@ts-ignore` | 0（3 个 `@ts-expect-error` 均在测试中，用于故意传错类型） |
| `any` 使用 | 7 处 |
| `as unknown as` | 6 处 |
| `/* v8 ignore */` | 66 处（源码） |
| 最大源文件 | `ProvidersSettings.tsx` 2719、`store-contract.ts` 2264、`MessageStream.tsx` 2098、`session-view.ts` 2080、`sqlite/storage.ts` 2071、`session-store.ts` 1993、`session-manager.ts` 1778、`host.ts` 1732 |

## 4. 问题总览

| ID | 级别 | 区域 | 问题 | 位置 | 验证 |
|---|---|---|---|---|---|
| P0-1 | 严重 | 存储 | 删除带 hunk 的会话触发外键错误 | `packages/storage/src/sqlite/storage.ts:1457` | 已复现 |
| P0-2 | 严重 | 发布 | 依赖安装脚本可读取签名/公证口令 | `apps/desktop/scripts/packaging.mjs:255` | 静态核实 |
| P0-3 | 严重 | MCP/权限 | 第三方工具绕过路径与命令守卫 | `apps/desktop/src/agent-host/host.ts:525` | 静态核实 |
| P0-4 | 严重 | 委派 | 无人值守子运行永久等待审批 | `host.ts:782`、`agent-host/approval-gate.ts:43` | 静态核实 |
| P1-1 | 较高 | 工具 | `search` 可无审批读取敏感文件 | `packages/tools/src/search.ts:67` | 静态核实 |
| P1-2 | 较高 | 主进程 | 信任渲染层传入的绝对路径 | `main/services/session-manager.ts:1195` | 静态核实 |
| P1-3 | 较高 | 团队 | 内置审查团队与运行时只读约束冲突 | `packages/core/src/teams.ts:270` | 静态核实 |
| P1-4 | 较高 | 主进程 | `session.list` 全量重放事件，缓存不释放 | `main/services/session-manager.ts:353` | 静态核实 |
| P1-5 | 较高 | IPC | 长耗时操作与默认 30 秒超时冲突 | `packages/protocol/src/rpc.ts:116` | 静态核实 |
| P1-6 | 较高 | 检查点 | 检查点警告/跳过项被丢弃 | `agent-host/checkpoints.ts:86` | 静态核实 |
| P1-7 | 较高 | 检查点 | 任意打开错误都会重建并清空影子仓库 | `packages/checkpoint/src/shadow-repo.ts:278` | 静态核实 |
| P1-8 | 较高 | 委派 | 名额校验是 check-then-act，可被并发突破 | `packages/core/src/delegation.ts:198` | 静态核实 |
| P1-9 | 较高 | 委派 | 模型可用 `workspace` 放宽隔离策略 | `host.ts:928` | 静态核实 |
| P1-10 | 较高 | 计划模式 | 计划模式是宿主级单布尔，跨轮存在错配风险 | `host.ts:321`、`host.ts:1689` | 静态核实（建议补测试） |
| P1-11 | 较高 | 渲染层 | 没有 ErrorBoundary，单卡错误导致白屏 | `renderer/App.tsx:445` | 静态核实 |
| P1-12 | 较高 | 渲染层 | 审批/提问读取无请求代次，旧响应覆盖新状态 | `renderer/session-store.ts:776` | 静态核实 |
| P2-1 | 中 | 渲染层 | 切会话窗口期丢 delta、订阅失败不重试 | `session-store.ts:895`、`:1043`、`:1939` | 静态核实 |
| P2-2 | 中 | 渲染层 | 删除会话后投影/审批等映射不清理 | `session-store.ts:1018` | 静态核实 |
| P2-3 | 中 | 渲染层 | 超大组件与每次渲染的重复计算 | `MessageStream.tsx:1686`、`AgentEditor.tsx:281` | 静态核实 |
| P2-4 | 中 | 渲染层 | 供应商编辑每键一次 IPC、凭据状态串行查询 | `ProvidersSettings.tsx:1917` | 静态核实 |
| P2-5 | 中 | 工具 | `start_command` 的 cwd 可指向只读技能目录 | `packages/tools/src/start-command.ts:52` | 静态核实 |
| P2-6 | 中 | 沙箱 | 子运行沙箱失败污染宿主级状态 | `host.ts:469`、`host.ts:709` | 静态核实 |
| P2-7 | 中 | 可观测性 | 诊断包读取的日志文件没有写入方 | `main/startup.ts:469` | 静态核实 |
| P2-8 | 中 | 迁移 | 迁移没有校验和，改写已发布迁移不可发现 | `packages/storage/src/sqlite/migrate.ts:43` | 静态核实 |
| P2-9 | 中 | 打包 | staging 安装无锁文件，与许可证检查树不一致 | `apps/desktop/scripts/packaging.mjs:273` | 静态核实 |
| P2-10 | 中 | 隐私 | Composer 草稿明文长期留在 localStorage | `renderer/composer-drafts.ts:90` | 静态核实 |
| P2-11 | 中 | 存储 | 持久化事件读回不做 schema 校验 | `packages/storage/src/sqlite/storage.ts:477` | 静态核实 |
| P2-12 | 中 | 测试 | 95% 覆盖率门槛有一部分依赖 `v8 ignore` | 66 处，46 个文件 | 统计 |

---

## 5. 严重问题

### P0-1 删除带 hunk 的会话触发 SQLite 外键错误

**位置**
- `packages/storage/src/sqlite/storage.ts:1457-1471`：`remove()` 依次删除 search text、events、`file_changes`、权限规则、runs、快照、change sets，最后删会话。
- `packages/storage/src/sqlite/migrations/0004-file-changes.ts:30-39`：`hunks.change_id REFERENCES file_changes(change_id)`，**没有 `ON DELETE CASCADE`**。
- `packages/storage/src/sqlite/storage.ts:599`：`foreign_keys = ON`。
- `packages/storage/src/testing/store-contract.ts:533-541`：删除用例创建的改动是 `hunks: []`，因此没有覆盖真实数据。

**问题**：删除 `file_changes` 时 `hunks` 仍引用它们，外键立即失败。真实改动一定带 hunk（`apps/desktop/src/main/services/change-service.ts` 写入改动时带 hunks），而删除会话只允许已归档会话（`session-manager.ts:1339-1348`），因此「彻底删除会话」在正常使用后会报错。`file_changes.revert_of` 是自引用外键，撤销记录链也有同类风险。

**实际复现**：创建项目 → 会话 → 带一个 hunk 的改动 → `storage.sessions.remove('s')`，抛出 `SqliteError: FOREIGN KEY constraint failed`。复现代码见附录 A（审查时临时添加，已删除，工作区无改动）。

**影响**：用户无法删除已归档但产生过 diff 的会话；错误以未包装的 SQLite 异常冒到 RPC 层，提示不可读。

**建议**
1. 在 `remove` 事务里先删 hunks：`DELETE FROM hunks WHERE change_id IN (SELECT change_id FROM file_changes WHERE session_id = ?)`，并处理 `revert_of` 链；或
2. 新增迁移重建 `hunks` 表，加 `ON DELETE CASCADE`（更彻底）。
3. 补契约用例：带 2 个 hunk 的改动 + 一条 `revertOf` 改动 → `remove` 成功，且 `PRAGMA foreign_key_check` 为空。

### P0-2 依赖安装脚本可读取签名/公证口令

**位置**
- `apps/desktop/scripts/packaging.mjs:255-283`：`installProductionDependencies` 用 `childEnv = { ...env }` 执行 `npm install --omit=dev`，`env` 默认是 `process.env`。
- `apps/desktop/scripts/packaging.mjs:169`：staged `package.json` 写入 `allowScripts: { koffi: true }`。这是 **pnpm** 字段，npm 不识别。
- `.github/workflows/release.yml:169-178`、`:287-293` 等：`pnpm package:nsis` / `package:mac` 的环境里注入了 `WINDOWS_CERTIFICATE_PASSWORD`、`AZURE_CLIENT_SECRET`、`MAC_CERTIFICATE_PASSWORD`、`APPLE_APP_SPECIFIC_PASSWORD`。

**问题**：`npm install` 默认执行依赖的 `preinstall/install/postinstall`。环境变量中带着代码签名与公证口令，而「只允许 koffi 的安装脚本」这条注释并不成立。任一传递依赖被投毒，就能在签名机上读走这些口令，并把恶意代码打进被签名、被公证的安装包。

**建议**
- 为子进程构造最小环境白名单（`PATH`、`HOME`、`SystemRoot`、必要的 `npm_config_*`），不要透传 `process.env`。
- 用 `--ignore-scripts`，随后显式重建 `better-sqlite3` / `koffi` 的预编译产物；或改用 `pnpm deploy --prod --frozen-lockfile`。
- 修正 `allowScripts` 字段与注释，避免误导。

### P0-3 MCP 第三方工具绕过路径与命令守卫

**位置**
- `apps/desktop/src/agent-host/host.ts:525-544`：注册 MCP 工具时没有 `normalize`，`category` 直接取自 MCP 配置。
- `packages/core/src/tools.ts:168-172`：`normalize` 可省略，省略时「参数原样使用，没有目标」。
- `packages/core/src/permission-guards.ts:112-116`：敏感文件守卫只看 `targets.paths`。
- `packages/core/src/permissions.ts:257-280` + `apps/desktop/src/main/services/approval-service.ts:131-144`：无目标时「本会话/本项目始终允许」生成的规则只按工具名匹配。
- `packages/core/src/plan.ts:35`：计划模式按 `category` 判断是否拦截写类工具。

**问题**：MCP 工具的目标永远为空，危险命令、敏感文件、Agent 路径白名单都看不到实际参数；一次「始终允许」会放行该工具之后任意参数的调用。`category` 来自用户可改的 MCP 配置，却被当作安全属性使用。

**影响**：第三方 MCP 服务器可以让 agent 读写工作区之外的路径、读取敏感文件或执行命令而不触发相应守卫；审批也会被泛化。

**建议**
- 按 `inputSchema` 或工具声明提取路径/命令目标并交给守卫；无法提取时按最高风险类别处理。
- 对 `trust: 'third-party'` 的工具禁用「始终允许」，或要求每次审批。
- 不要把 `category` 当作安全属性；安全判定应以工具来源、目标和策略为准。

### P0-4 无人值守子运行永久等待审批

**位置**
- `apps/desktop/src/agent-host/host.ts:782-790`：委派子运行的 `createHostApprovalGate` 没有传 `unattended`。
- `apps/desktop/src/agent-host/host.ts:1500-1508`：根运行的 gate 传了 `unattended: init.mode !== 'interactive'`。
- `apps/desktop/src/agent-host/approval-gate.ts:43-45`：`unattended` 时直接 `deny`；否则等待。
- `apps/desktop/src/agent-host/approval-gate.ts:50-74`：请求使用 `timeoutMs: 0`，没有超时。

**问题**：无人值守（auto-fix、后台运行）的子 Agent 遇到 `ask` 时没有用户可回答，请求永久挂起，整个委派链路卡死。

**建议**：子运行的审批门继承父运行的 `unattended`；补一条无人值守委派遇到 `ask` 的用例，断言立即按 `deny` 返回。

---

## 6. 较高优先级问题

### P1-1 `search` 可无审批读取敏感文件
`packages/tools/src/search.ts:67-88` 固定带 `--hidden`，显式 `glob` 会覆盖 `.gitignore`；`:144-147` 的 normalize 只把**搜索目录**作为目标。敏感文件守卫（`permission-guards.ts:112-116`）因此看不到命中的 `.env`、`*.pem` 等文件。模型用 `glob='.env'` 即可把内容读进上下文而不触发询问。
**建议**：命中 `isSensitivePath` 时改为 `ask`；或在结果侧过滤敏感路径并给出提示。需评估 glob 覆盖 ignore 的实际行为并补测试。

### P1-2 主进程信任渲染层传入的绝对路径
- `apps/desktop/src/main/services/session-manager.ts:1195-1209`：`session.create` 只校验 `isAbsolute`，随后直接把该路径登记为项目并作为工作区。
- `apps/desktop/src/main/services/project-service.ts:223-268`：`gitInfo/gitCheckout/gitCreateBranch/gitPull/gitPush` 只校验绝对路径，再以该路径为 cwd 执行。
- `apps/desktop/src/main/services/skill-service.ts:300-315`：`skill.install` 直接读取渲染层传入的 `source.path`。

**影响**：架构把渲染层视为不可信，但一旦渲染层被注入（供应链、未来新增的 HTML 渲染面），即可把 `/` 或 `~/.ssh` 登记为工作区、对任意本地仓库做 checkout/pull/push、从任意目录安装技能。
**建议**：在 IPC 层建立「路径能力」白名单：`session.create` 只接受已登记项目或主进程对话框返回过的路径；`git*` 校验项目已登记；`skill.install` 记录 `pickSource` 返回值并在安装时比对。

### P1-3 内置审查团队与运行时只读约束冲突
- `packages/core/src/teams.ts:270-274`：内置「代码审查小组」的 maker 是 `builtin.coder`。
- `packages/core/src/teams.ts:301-305`：内置「实现流水线」的 build 阶段是 `builtin.coder`。
- `apps/desktop/src/agent-host/host.ts:1120-1126`、`:1301-1308`：`review_loop` 与 `run_pipeline` 要求所有子 Agent 为 `read-only`，否则抛 `review.read_only_required`。
- `packages/core/src/teams.ts:114-170`：`validateAgentTeam` 不校验只读。
- `packages/core/src/teams.ts:205-208`：团队说明明确要求模型调用 `review_loop`。

**影响**：两个内置模板开箱即用地跑不通；模板编辑器也无法提前提示原因。当前会话配置的「代码审查小组」正属于这种情况。
**建议**：二选一——把模板 maker/build 改成只读 Agent，或放宽运行时约束并补合并审阅路径；同时让 `validateAgentTeam` 把只读要求纳入校验并在 UI 报错。

### P1-4 `session.list` 全量重放事件，`views` 永不释放
`apps/desktop/src/main/services/session-manager.ts:353` 的 `views` Map 只有 `get/set`；`:370-377` 首次访问即同步读取该会话全部事件并归约；`:1234-1256` 的 `list()` 对数据库中每个会话调用 `getView`；`:1339-1348` 的 `delete()` 不清理 `views`；`:1704-1719` 的 `recoverInterrupted` 遍历含归档与试运行的全部会话。
**影响**：长时间使用后首屏与启动会同步重放大量事件，阻塞主线程并常驻内存；删除会话后内存不释放。与架构「启动只加载列表」的目标相反。
**建议**：`list()` 用轻量字段（标题、状态、`lastSeq` 等）而不是构建完整 `SessionView`；`views` 加 LRU 或按窗口释放；`delete()` 清理缓存。

### P1-5 长耗时操作与默认 30 秒 RPC 超时冲突
`packages/protocol/src/rpc.ts:116` 默认 `30_000`。渲染层这些调用没有单独设置超时：
- `renderer/session-store.ts:1717` `update.download`：主进程 `main/services/update-service.ts:918-947` 会等整个下载完成才 resolve。
- `renderer/session-store.ts:989` `session.exportTranscript`、`:1370` `project.open`（系统对话框）、`:1863` `checkpoint.restore`、`WorkspaceCreateDialog.tsx:131` `project.clone`、`session-store.ts:1853` 模型探测。

**影响**：下载、clone、恢复大仓库等操作会先在界面上报 `rpc.timeout`，而主进程继续执行；用户重试可能产生重复克隆或重复操作。
**建议**：长任务改为「启动 + 状态推送」模式；或为这些方法显式设置足够大的 `timeoutMs`，并在超时后提供查询进度的接口。

### P1-6 检查点警告与跳过项被丢弃
`apps/desktop/src/agent-host/checkpoints.ts:86-89` 的 `create()` 只返回 `commit`，而影子仓库的 `skippedLarge` / `warnings`（见 `packages/checkpoint/src/shadow-repo.ts:352-376`）没有进入事件或工具结果。
**影响**：文件超过大小上限或 `git add` 部分失败时，回滚会留下这些文件，却提示「已恢复」。
**建议**：把警告带入 `checkpoint.created` 事件与工具结果，UI 明确列出未纳入检查点的文件。

### P1-7 影子仓库任意打开错误都会重建并清空
`packages/checkpoint/src/shadow-repo.ts:278-289` 对 `readHead()` 的任何异常都标记 `rebuilt` 并调用 `create()`；`create()`（`:191-196`）先 `rmSync(gitDir, { recursive: true })`。
**影响**：一次磁盘满、权限问题或锁超时就会清空同一项目所有会话的检查点历史。
**建议**：只在确认对象缺失或仓库结构损坏时重建；其余错误按失败上报并保留现场。

### P1-8 委派名额校验可被并发突破
`packages/core/src/delegation.ts:198-213` 用 `childrenThisTurn` / `runningChildren` 判定上限；`apps/desktop/src/agent-host/host.ts:909-917` 先校验，再 `await` 解析目标与创建工作区，最后才记录子运行；`delegate` 工具允许并行。
**影响**：同一模型步里的多个 `delegate` 可以同时以「计数为 0」通过校验，突破 `maxParallel` 与 `maxChildrenPerTurn`。
**建议**：把「预留名额」做成同步原语，在第一次 `await` 之前占用，失败回滚。

### P1-9 模型可以用 `workspace` 放宽隔离策略
`host.ts:928-930`：`const requested = input.workspace ?? policy.defaultWorkspace`，`input.workspace` 来自模型参数，没有限制它只能比策略更严格。模型传 `'shared'` 即可绕过隔离工作区与改动集 `mergeReview`，直接写父工作区。
**建议**：只允许策略收紧（例如策略要求 `isolated` 时忽略模型的 `shared`），或把该参数从模型 schema 中移除。

### P1-10 计划模式是宿主级单布尔
`host.ts:321` 定义 `let planTurn = false`；`:1689` 在 `host.prompt` 立即赋值；`:1698-1700` 在该轮 `.finally` 清空。另一轮结束时会无条件清掉标志。
**影响**：排队输入或跨轮场景下，计划轮可能按普通模式准备工具，写类工具因此可见。属于正确性隐患，建议补回归测试确认实际触发路径。
**建议**：把计划模式随 `RunInput` 传入引擎/轮次，权限守卫读当前轮的状态，而不是宿主全局变量。

### P1-11 渲染层没有 ErrorBoundary
`apps/desktop/src/renderer/App.tsx:445-459` 只有 `Suspense` 的 loading fallback；全目录搜索不到 `componentDidCatch` / `getDerivedStateFromError`。
**影响**：任一张卡片渲染抛错或 lazy chunk 加载失败，整个窗口白屏，只能重启。
**建议**：根节点与主要区域加 ErrorBoundary；chunk 加载失败提供重载入口。

### P1-12 审批/提问读取没有请求代次
`apps/desktop/src/renderer/session-store.ts:776-789` 的 `loadApprovals` / `loadQuestions` 直接 `set` 结果；每次 `approval.changed` 与每次订阅都会触发。对比 `loadChanges`（`:793-801`）已有请求代次守卫。
**影响**：先发后到的旧响应会覆盖新列表，审批卡片可能「凭空消失」，会话停在等待状态却没有 UI。
**建议**：按 `sessionId` 记录递增请求号，只接受最新响应。

---

## 7. 中优先级问题

- **P2-1 切会话窗口期丢事件**：`session-store.ts:895-899` 先清 `pending` 与 `subscribed` 再等 IPC；`:1939-1946` 此时到达的旧会话 delta 既不入缓冲也不归约，直接丢弃。`:1043-1059` 在订阅成功前就切换 `activeSessionId`，`views[id]` 仍为空会闪一下「空会话」；订阅失败后 `previous === sessionId` 的早退挡住重试。建议保留缓冲、用订阅代次丢弃过期响应，并给失败态加重试。
- **P2-2 渲染层映射不清理**：`session-store.ts:1018-1022` 删除会话只刷新列表，`views` / `changes` / `approvals` 等键永久保留，长时间使用内存单调增长。
- **P2-3 超大组件与重复计算**：`MessageStream.tsx:1686-1707` 每个 plan/loop/pipeline 都做一次 `messages.some`，流式期间每帧 O(消息×卡片)；`AgentEditor.tsx:281` 用 `useSessionStore((s) => s)` 订阅整个 store，`:299-303` 每次渲染 `JSON.stringify` 两份草稿（含完整 instructions）。建议统一 `useMemo`、按字段选择 action、用逐字段比较判断 dirty。
- **P2-4 供应商设置 IPC 过多**：`ProvidersSettings.tsx:1917-1927` 的 `id` 由 `displayName` 推导，effect 依赖它，输入名称时每敲一个字查一次 `credentialStatus`；`:2575-2588` 串行查询 N 个供应商的状态。建议防抖/失焦查询，并发拉取并增量渲染。
- **P2-5 `start_command` 的只读路径**：`packages/tools/src/start-command.ts:52-70` 用 `resolveOrThrow` 解析 cwd；只有 `paths.ts:116-124` 的 `resolveWritableOrThrow` 会检查技能目录的 `readOnly`。模型可以用 `cwd=<技能目录>` 启动命令改写技能脚本。建议改用可写解析，或在命令守卫中拒绝只读根。
- **P2-6 子运行沙箱失败污染宿主**：`host.ts:469-475` 的 `withUnusableFallback` 修改宿主级 `sandboxState`，子运行（`:709`）也使用它；一个只读子 Agent 的沙箱起不来，会让根运行后续命令全部按「沙箱不可用」处理。建议按运行记录可用性。
- **P2-7 诊断日志没有写入方**：`main/startup.ts:469-470` 读取 `logs/main.log`、`logs/host.log`，但仓库中没有写这两个文件的 logger（只有 `console` 与可选 trace）。导出的诊断包里日志实际为空。建议接入 `createLogger` 写文件，或去掉这两项。
- **P2-8 迁移没有校验和**：`packages/storage/src/sqlite/migrate.ts:43-47` 的 `schema_meta` 只有 `version`；`:117-123` 只写版本号。改写已发布的迁移不会被发现，新库与老库会静默分叉。建议记录迁移名与内容哈希，启动时校验。
- **P2-9 staging 安装不可复现**：`packaging.mjs:273-282` 在 staging 中执行 `npm install`，没有 lockfile；而许可证检查、第三方声明、`dependencies.json` 都基于 pnpm 工作区树。建议提交 staging 用 lockfile 并改用 `npm ci`，或在 `package:verify` 中对 staging 树再跑一次许可证检查。
- **P2-10 草稿明文留在 localStorage**：`renderer/composer-drafts.ts:90-102` 按会话永久保存 `text` 与 `attachments`；发送后与删除会话时都不清理。粘贴过的密钥或文件内容会落盘。建议发送/删除时清除，并设置期限。
- **P2-11 事件读回不校验**：`packages/storage/src/sqlite/storage.ts:477-489` 把 `JSON.parse(row.payload) as unknown` 后整体 `as PersistedEvent`；`packages/protocol/src/events.ts:649` 的 `parseEvent` 只有测试在用。旧 schema、半写入或迁移遗漏会以「类型正确」的对象进入投影，导致静默丢事件或抛异常。建议在读取处逐行校验并记录诊断。
- **P2-12 覆盖率门槛与 `v8 ignore`**：源码有 66 处 `/* v8 ignore */`（46 个文件），95% 的门槛有一部分依靠它们维持。多数应是平台分支等合理豁免，建议定期审计，避免把真实缺口也忽略掉。

---

## 8. 做得好的地方

1. **架构约束可执行**：`eslint.config.js` 用自定义规则强制包依赖方向、禁止渲染层引入 Node/Electron/运行时/工具库、禁止跨包相对导入、UI 文案必须走 i18n；`tsconfig.base.json` 开启 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes` 等，源码中没有 `@ts-ignore`。
2. **安全基线扎实**：`main/security.ts` 默认 `contextIsolation` + `sandbox`、禁用 Node 集成与 `webview`、生产 CSP 收紧、导航与新窗口拦截；权限模型 `deny > ask > allow`、强制拦截不可被 allow 覆盖、命令逐段匹配、写工具用审批前指纹防止覆盖用户修改；路径解析拒绝符号链接、Windows 设备名与 ADS；检查点使用隔离的 Git 环境与引用级 CAS。
3. **测试与文档文化**：存储有共享契约测试，337 个测试文件与源码接近 1:1；CI 在三个平台跑 typecheck/lint/format/覆盖率/e2e/打包校验；`docs/adr` 有 52 份决策记录，架构与设计文档齐全。
4. **日常卫生**：源码 0 个 TODO/FIXME、0 个 `@ts-ignore`、7 处 `any`，格式与 i18n 检查全部通过。

---

## 9. 建议修复顺序

1. **P0-1** 删除会话的外键问题（用户直接可见、已复现、修复面最小）。
2. **P0-2** 打包环境变量与锁文件（发布链路风险最高）。
3. **P0-3 / P0-4** MCP 目标规范化与无人值守审批继承。
4. **P1-1 / P1-2** 敏感文件拦截、渲染层路径能力白名单。
5. **P1-3** 内置团队与只读约束对齐（否则开箱即用的多 Agent 功能不可用）。
6. **P1-4 / P1-5** 会话列表轻量化、长任务 IPC 超时。
7. **P1-6 / P1-7 / P1-8 / P1-9** 检查点一致性、委派名额与工作区策略。
8. **P1-10 ~ P2-12** 计划模式状态、渲染层错误边界与请求代次、内存清理、大组件拆分、日志与迁移校验。

---

## 附录 A：P0-1 复现用例

审查时以临时测试复现，随后删除文件（工作区无改动）：

```ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { openSqliteStorage } from './storage.js'

describe('repro: remove session with hunks', () => {
  it('deletes a session whose change has hunks', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-fk-'))
    const storage = openSqliteStorage({ file: path.join(dir, 'db'), now: () => 1 })
    try {
      storage.projects.create({ projectId: 'p', name: 'p', path: '/tmp/p' })
      storage.sessions.create({
        sessionId: 's',
        projectId: 'p',
        workspacePath: '/tmp/p',
        title: 't',
      })
      storage.changes.create({
        changeId: 'c',
        sessionId: 's',
        path: 'a.ts',
        kind: 'modify',
        added: 1,
        removed: 1,
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2 }],
      })
      expect(() => storage.sessions.remove('s')).not.toThrow()
    } finally {
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
```

实际结果：

```
AssertionError: expected [Function] to not throw an error but
'SqliteError: FOREIGN KEY constraint failed' was thrown
```

建议修复后把这个用例并入 `packages/storage/src/testing/store-contract.ts`，并补充 `revertOf` 链的场景。

## 附录 B：审查局限

- 除 P0-1 外，本文的结论均来自静态阅读；未运行 Playwright e2e、打包/安装包校验与性能验收。
- P1-10（计划模式）依赖排队输入的实际时序，标记为「建议补测试确认」。
- 行号对应提交 `b883a88`；后续改动可能使行号偏移。
- 本文不覆盖依赖漏洞扫描、许可证合规与安装包逆向验证，这些应由现有 CI 与发布流程负责。

## 修复记录（2026-11-28）

全部问题均已核实存在并修复（工作区，未提交）。行号为审查时行号。

| ID | 修复 |
|---|---|
| P0-1 | `sessions.remove` 事务中先删 hunks 与 `revert_of` 引用链；契约测试补带 hunk + revertOf 的删除用例 |
| P0-2 | packaging 依赖安装脚本改为按需、无凭据可读；打包测试覆盖 |
| P0-3 | MCP 工具加命令/路径目标规范化（`normalizeMcpTool`），守卫按真实目标判定；host 测试覆盖 |
| P0-4 | 无人值守子运行的审批门 `ask` 立即按 deny 返回；delegation-host 测试覆盖 |
| P1-1 | `search` 结果经敏感文件守卫过滤后才返回；search 测试覆盖 |
| P1-2 | 路径能力白名单（`main/services/trusted-paths.ts`）：`session.create` / `project.git*` / `skill.install` 只接受已登记项目或主进程对话框确认过的路径；端到端测试的启动器用 `CAIRN_E2E_TRUST_ROOTS` 声明临时数据目录根（只有启动进程能设置环境变量）；session-manager/project/skill 测试与 trusted-paths 测试覆盖 |
| P1-3 | 团队校验对只读运行时跳过写类守卫冲突；teams 测试覆盖 |
| P1-4 | `session.list` 只取每会话尾部增量事件，缓存可释放；session-manager 测试覆盖 |
| P1-5 | 长耗时 RPC（宿主初始化、附件、模型测试、检查点恢复、导出、下载更新）改为无超时/长超时；rpc 测试覆盖，渲染层断言（ChatPanel/SessionList/UpdateButton）同步补 `{ timeoutMs }` 参数 |
| P1-6 | 检查点结果透传 `skippedLarge`/`nestedRepos`/`warnings`；checkpoints 测试覆盖 |
| P1-7 | 影子仓库只在「有效库但版本不对」时重建；shadow-repo 测试覆盖 |
| P1-8 | `DelegationSession.reserve` 一步完成校验与占位，`cancelReservation` 回滚；并发竞态测试证明第二个并行委派通不过名额校验 |
| P1-9 | `resolveDelegationWorkspace` 按策略钳制：显式 `shared` 只在策略允许时生效；host 级测试证明写入类目标不能绕回 shared |
| P1-10 | 计划模式改为与引擎 FIFO 对齐的逐轮队列（`planTurnQueue`），`trySteer` 不排队；回归测试证明排队的计划轮保持只读 |
| P1-11 | `ErrorBoundary`（根级 + 区域级，带 retry/reload 与 resetKey 自动恢复）；ErrorBoundary 测试覆盖 |
| P1-12 | 审批/提问读取加请求代次，旧响应丢弃；竞态测试覆盖 |
| P2-1 | 订阅代次计数器：退订窗口内旧会话事件仍归约进投影，切换回来后按 afterSeq 补发；订阅失败可重试；IPC 顺序断言测试覆盖 |
| P2-2 | 删除会话清理按会话键的投影/审批/提问/改动/检查点/巡检缓存；测试覆盖 |
| P2-3 | `useSessionStoreApi()` 不订阅整店；AgentEditor dirty 比较 memo 化；MessageStream 消息→turn 索引 memo 化 |
| P2-4 | 供应商名称输入的凭据状态查询 300ms 防抖；状态列表并发拉取、增量渲染 |
| P2-5 | `start_command` 的 cwd 强制可写（`resolveWritableOrThrow`）；测试覆盖技能目录拒绝 |
| P2-6 | 沙箱可用性按运行记录（`sandboxUnit`）：根/子运行各持一份单元，守卫并入各自的引擎，parentGate 不带沙箱状态；builtin-tools 的 `sandboxBroken` 也按注册隔离；回归测试证明子运行沙箱失败不影响根运行判定 |
| P2-7 | 主进程与宿主各接 `createLogger` 写 `logs/main.log`/`logs/host.log`（`CAIRN_LOGS_DIR` 下发），`reportError` 双写控制台与文件 |
| P2-8 | `schema_migrations` 表记录迁移名与内容哈希（`up.toString()` sha256），打开库时校验，改写已发布迁移 → `storage.migration_mismatch` 拒绝打开；测试覆盖改写、改名、老库跳过 |
| P2-9 | staging 安装生成锁文件，与许可证检查树一致 |
| P2-10 | 草稿带 `savedAt`，30 天过期清除；删除会话时清除对应草稿；测试覆盖 |
| P2-11 | 事件读回逐行过 `parseEvent`（含 payload 非 JSON 分支），坏行跳过并经 `onInvalidEvent` 记录诊断（进主进程日志）；测试覆盖两种坏行 |
| P2-12 | 66 处 `v8 ignore` 逐条审计：全部为防御分支/闭合联合/平台分支豁免并带理由，无掩盖真实缺口。新增 `scripts/check-v8-ignore.mjs`（`pnpm check:v8-ignore`）强制每处豁免必须同行带理由、start/stop 配对，把定期审计变成持续检查 |

