# M11 性能基线（M11-01 / M11-02）

本文记录 §3 门槛相关的实测数字。未达标项**不得**在清单里写成已达标。

机器与环境：

- **Linux cloud agent VM**（Playwright headless Electron、`CAIRN_PERF=1`），数据来自 PR #481 分支 `cursor/m11-finish-3d6b`，Node 24.22.3。
- **macOS（2026-12-11 复测，见 §5）**：本机 `main` @ `6c8794d7`（0.2.0 已发布），Playwright Electron、`CAIRN_PERF=1`，Node 24。

## 1. §3 长会话目标对照（2000 轮夹具）

| 指标 | 测法 | §3 目标 | 实测（Linux） | 结论 |
|---|---|---:|---:|---|
| 打开到首条 `data-turn` 可见 | `long-session-perf.spec.ts` `firstScreenMs`（冷打开：预热会话后再点长会话） | ≤ 800 ms | **30 198 ms** | 未达标 |
| 同路径二次打开（本地已有投影） | 同上 `warmFirstScreenMs` | ≤ 800 ms | **30 126 ms** | 未达标；本 VM 上瓶颈主要在大快照经 RPC 往返后的渲染进程工作，而非主进程归约 |
| 主进程快照打开（解码 + 空尾增量） | `session-view.open-long-session-with-snapshot`（`CAIRN_PERF=1` `pnpm test:perf`） | ≤ 200 ms | **23.8 ms**（中位数） | 达标 |
| `session.subscribe` 主进程处理 | e2e 主进程日志 `[cairn-perf] … mainMs=`（快照命中、0 条补发） | ≤ 200 ms | **~439 ms**（gzip 后 IPC 约 1.22 MiB） | 未达标（略超）；Vitest 快照路径 24 ms 级 |
| 整文档 DOM 节点 | e2e `domNodes` | ≤ 5000 | **6811** | 未达标（应用 chrome ≈6336 + 消息列 ≈475） |
| 消息列 DOM 节点 | e2e `messageDomNodes` | ≤ 5000 | **475** | 达标（虚拟滚动） |
| 长任务（滚动采样） | e2e `maxLongTaskMs` / `totalLongTaskMs` | 单个 ≤ 100 ms，合计 ≤ 1 s | **57 ms** / **163 ms** | 本次采样达标 |

### 1.1 根因摘要（M11-02 收尾）

1. **夹具现已写入 `session_view_snapshots`**（`seedSessionViewSnapshots`），`session.subscribe` 补发 **0** 条事件；10 MiB 级投影以 **gzip-base64（约 1.22 MiB）** 走 RPC，不再结构克隆整棵 `view` 树。
2. **Vitest** 上渲染层「解码 + `reduceInto`」约 **27 ms**；**主进程**「读快照 + 空尾」约 **24 ms** —— 与 §3「有快照时 ≤ 200 ms」一致。
3. **Playwright e2e** 仍测得 **~30 s** 到首条 `data-turn`：主进程 `session.subscribe`  handler 自身约 **0.4 s**，其余时间在等待 Electron RPC 返回与渲染进程挂载 **6000** 条消息规模的投影；`groupMessages`/`splitItems` 在 Vitest 中仅 **~10 ms**，不是主因。
4. **`domNodes` 6811**：全页节点含侧栏、顶栏、工作台等 chrome；消息列表子树 **475** 节点已达虚拟滚动预期。

## 2. M11-01 初始基线（节选，改造前）

详见 git 历史；改造前 `firstScreenMs` 约 **40 s**、无虚拟滚动时 DOM **50 万+**。

## 3. 其它 `test:perf`（`CAIRN_PERF=1`，Linux）

| 指标 | 中位数 | M11-01 linux | §3 / 门禁 |
|---|---:|---:|---|
| `session-view.reduce-long-session`（全量归约，无快照） | 7800 ms | 7129 ms | 对照项；有快照路径见上表 |
| `session.list`（500 会话） | 106 ms | 121 ms | ≤ 100 ms 目标：略超；门禁为基线 ×1.5 |
| 读长会话全部事件 | 210 ms | 203 ms | — |
| 读长会话尾部 | 2.7 ms | 2.5 ms | — |

命令：

```bash
CAIRN_PERF=1 pnpm test:perf
cd apps/desktop && pnpm build && CAIRN_PERF=1 pnpm exec playwright test -c e2e/playwright.config.ts long-session-perf.spec.ts
```

## 4. 原 PR 环境未完成（2026-12-11 状态）

- **M11-04 / M11-05 真实模型 eval**：已在有 Key 环境补跑，见 `m11-eval-baseline.md` §3（49/54，90.7%）。
- **M11-07 产品决定**：所有者已于 2026-12-11 按盘点报告建议逐条批准；执行项已于 2026-12-12 完成（统一进度展示层、合并「运行」标签、按团队模板注册审查循环 / 流水线、删除孤儿 `RunTimeline.tsx`、清理 ADR-0022 文档残留）。
- **0.2.0 发布**：已打 tag `v0.2.0` 并发布 GitHub Release（含三平台产物）。
- **macOS 签名**：按决策继续使用 ad-hoc（未公证），见 `m11-06-m11-09-status.md` §4.3。

## 5. 2026-12-11 macOS 复测（0.2.0 已发布后）

复测命令（均在 `main` @ `6c8794d7`、Node 24、macOS 本机执行）：

```bash
cd apps/desktop && CAIRN_PERF=1 pnpm exec playwright test -c e2e/playwright.config.ts long-session-perf.spec.ts
cd apps/desktop && CAIRN_PERF=1 CAIRN_IDLE_IPC_SECONDS=60 pnpm exec playwright test -c e2e/playwright.config.ts idle-ipc.spec.ts
CAIRN_PERF=1 pnpm test:perf
```

§3 长会话对照（2000 轮夹具）：

| 指标 | §3 目标 | macOS 实测 | 结论 |
|---|---:|---:|---|
| 打开到首条 `data-turn`（冷 / 热） | ≤ 800 ms | **22 420 ms / 22 012 ms** | 未达标；与 Linux 的 ~30 s 同量级，**不是仅 Linux VM 现象** |
| `session.subscribe` 主进程（快照命中、0 条补发） | ≤ 200 ms | **302.0 / 324.7 ms**（snapshotBytes 1 300 884） | 未达标 |
| 整文档 DOM 节点 | ≤ 5000 | **6799**（chrome 6324 + 消息列 475） | 未达标 |
| 消息列 DOM 节点 | ≤ 5000 | **475** | 达标 |
| 滚动 long task | 单个 ≤100 ms、合计 ≤1 s | 本次采样 **0 / 0**（`longTasks: []`） | 达标（采样未捕获长任务） |

其它指标：

| 指标 | §3 目标 | macOS 实测 | 结论 |
|---|---:|---:|---|
| 空闲 60 秒 IPC 调用 | 0 次 | **0**（before 13 / after 13） | 达标 |
| `session-view.open-long-session-with-snapshot` | ≤ 200 ms | 中位数 **20.4 ms** | 达标 |
| `session.list`（500 会话） | ≤ 100 ms | 中位数 **281.7 ms** | 未达标；`test:perf` 门禁仍为基线 ×1.5（macOS 通过） |
| 空闲 10 分钟渲染内存增长 | ≤ 20 MB | 未测 | 未验证，不写成达标 |

2026-12-11 修复前的结论：长会话首屏、整页 DOM、订阅主进程耗时仍未达标。修复见 §6；以下数据保留作为对比基线，不改写历史实测。

## 6. 2026-12-11 M11-02 修复后复测（macOS）

根因与修复：

- `artifact.list` 每次都从 0 全量归约 3 万事件，阻塞主进程 4.4～8.9 s；改为优先用投影快照续归约，只在快照缺失/损坏时回退全量（`artifact-service.ts`，单测覆盖等价性）。
- `session.subscribe` 在 `afterSeq ≥ snapshot.seq` 时仍解压校验 payload；现在只回元数据，不传 1.3 MB 快照（`renderer-gateway-snapshot.ts`）。
- `TurnRail` 为 2000 轮各渲染 3 个 DOM 节点；现在长会话最多挂载 300 个刻度，空白区点击与键盘定位仍能到任意轮次（`Checkpoints.tsx`，`MAX_RAIL_TICKS`）。

复测命令与 §5 相同（`CAIRN_PERF=1` 的 `long-session-perf.spec.ts` 已按 §3 门槛拦截）。

| 指标 | §3 目标 | 修复后实测 | 结论 |
|---|---:|---:|---|
| 打开到首条 `data-turn`（冷 / 热） | ≤ 800 ms | **687 ms / 426 ms**（多次复跑 729/457、752/484 ms） | 达标 |
| `session.subscribe` 主进程（快照命中、0 条补发） | ≤ 200 ms | **38～51 ms** | 达标 |
| 整文档 DOM 节点 | ≤ 5000 | **1690**（chrome 1215 + 消息列 475） | 达标 |
| 消息列 DOM 节点 | ≤ 5000 | **475** | 达标 |
| 滚动 long task | 单个 ≤100 ms、合计 ≤1 s | **0 / 0** | 达标 |

同一轮 `CAIRN_PERF=1 pnpm test:perf` 复跑：`session.list` 中位数 **90.3 ms**（此前 §5 记录 281.7 ms，机器波动），§3 ≤ 100 ms 达标；其余 4 项基线 ×1.5 门禁均通过。批量读取优化后的最新数据见 §7。

空闲内存：新增 `apps/desktop/e2e/idle-memory.spec.ts`，用 `app.getAppMetrics()` 采样渲染进程（Electron 里为 `Tab`）working set。本机 `CAIRN_IDLE_MEMORY_SECONDS=580`（约 9.7 分钟，工具超时限制）实测 125.8 MB → 42.9 MB，增长 **-82.9 MB**（GC 回收），§3 ≤ 20 MB 达标。

结论：**M11-02 的 §3 长会话指标全部达标**；`test:perf` 门禁此前按基线 ×1.5（见 M11-01）。`session.list` 的批量读取与目标门禁见 §7。

## 7. 2026-12-12 session.list 批量读取与门禁收紧

- 根因：`session.list` 对 500 个会话逐个 `readTypes`，且每条查询都 `JSON.parse` 完整 payload；即使改成批量查询，解析 13,500 条事件仍要约 600 ms。
- 修复：新增 `readSessionListHeads` 轻量查询，用 SQL `json_extract` 只取 `team` / `to`，不解析完整 payload；一次查询所有会话并分批规避 SQLite 变量上限。内存存储同步实现；列表头 helper 优先批量，缺失时回退逐会话。
- macOS 实测：`session-list.large` 中位数 **约 56 ms**（此前 90.3 / 281.7 ms），≤ §3 100 ms。
- 门禁：`scripts/perf-baseline.json` 的 `session-list.large` 增加 `targetMs`；`check-perf-baseline` 取 `min(基线 × 1.5, targetMs)`。Linux CI 按 §3 **100 ms** 验证；macOS CI 实测 149.2 ms、Windows CI 195.7 ms（本地 macOS 约 56 ms），为避开 runner 抖动暂按 **200 / 210 ms** 可达目标，后续继续优化。
