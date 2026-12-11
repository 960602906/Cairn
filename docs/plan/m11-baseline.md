# M11 性能基线（M11-01）

> 测量日期：2026-12-09
> 代码版本：`f36ffb25`（M11 计划合入后、M11-01 改动前）＋ M11-01 的夹具与门禁改动
> 机器：macOS 26.5.2（25F84），Apple M1，8 GB RAM
> 运行时：Node 24.22.3（`.npmrc` 的 `use-node-version`），pnpm 10.28.0
> 门禁数据：[`scripts/perf-baseline.json`](../../scripts/perf-baseline.json)

本文件记录 M11-01 的实测值，作为 M11-02 / M11-03 / M11-05 的对照。M11-01 只建立度量与门禁，
**不优化**；达标项与未达标项都在下表列出，优化后由对应任务的 PR 更新「优化后」列。

## 1. 测量命令

```bash
# 主进程 / 存储 / 归约（Vitest，输出 test-results/perf/*.json）
CAIRN_PERF=1 pnpm test:perf

# 冷启动（空库 + large 夹具），需要先 pnpm build
cd apps/desktop
CAIRN_STARTUP_TRACE=1 CAIRN_PERF=1 pnpm exec playwright test -c e2e/playwright.config.ts startup-trace.spec.ts

# 长会话打开与滚动（2000 轮 / 约 3 万事件）
CAIRN_PERF=1 pnpm exec playwright test -c e2e/playwright.config.ts long-session-perf.spec.ts

# 空闲 IPC（默认 60 秒，可用 CAIRN_IDLE_IPC_SECONDS 缩短）
CAIRN_PERF=1 CAIRN_IDLE_IPC_SECONDS=60 pnpm exec playwright test -c e2e/playwright.config.ts idle-ipc.spec.ts
```

`test:perf` 使用 `--no-file-parallelism`，避免多个 perf 文件互相抢 CPU 影响中位数；末尾的
`scripts/check-perf-baseline.mjs` 按「基线 × 1.5」检查中位数（低于 10 ms 的指标以 10 ms 为门槛）。

## 2. 实测结果

| 指标 | 测量方式 | 目标 | 实测（macOS / M1） | 结论 |
|---|---|---|---|---|
| 冷启动到首屏可输入（空库） | `startup-trace.spec.ts`，`data-cairn-ready` | ≤ 1500 ms（CI） | **175 ms** | 达标 |
| 冷启动（大库：500 会话 / 20 万事件） | 同上，`large` 夹具 | 比空库多 ≤ 300 ms | **3315 ms（+3140 ms）** | 未达标，需 M11-02/启动优化 |
| `session.list`（500 会话） | `session-list.perf.test.ts` | ≤ 100 ms | **133.1 ms**（p95 608.9 ms；复测中位数 85.0 ms） | 波动较大，接近目标 |
| 打开 2000 轮会话到首屏渲染 | `long-session-perf.spec.ts` | ≤ 800 ms | **40 261 ms** | 未达标（无虚拟滚动） |
| 打开 2000 轮会话的主进程耗时（读事件 + 归约） | `session-view.perf.test.ts` + `events.perf.test.ts` | ≤ 200 ms（有快照时） | **5789 ms**（归约，复测 5540 ms）＋ **155 ms**（读事件） | 未达标（无快照） |
| 长会话滚动 long task | `long-session-perf.spec.ts` | 单个 ≤ 100 ms，总计 ≤ 1 s | **单个最大 414 ms，总计 2009 ms**（14 个 long task） | 未达标 |
| 长会话渲染 DOM 节点数 | 同上 | ≤ 5000 | **517 127** | 未达标（2000 轮全部渲染） |
| 空闲 10 分钟内存增长 | `runtime-metrics` 采样 | ≤ 20 MB | 未测量（需要 10 分钟采样，留给 M11-03 验收） | 待测 |
| 空闲时 IPC 调用次数 | `idle-ipc.spec.ts`，窗口无操作 60 秒 | 0 次 | **0 次**（计数只含渲染→主请求） | 达标 |
| 编码评测通过率 | `pnpm eval:agent`（M11-04） | 提升 ≥ 15 个百分点或 ≥ 80% | 基线由 M11-04 建立 | 待测 |

补充数据：

- 长会话夹具：1 个会话、2000 轮、32 512 个事件；打开后渲染 2000 个轮次节点，DOM 约 51.7 万节点。
- `large` 夹具：500 个会话、约 20 万个事件；生成（含建库、迁移、写事件）约 5.5 秒。
- 长会话滚动采样：14 个 long task，最大 414 ms，总计 2009 ms。
- 第二次完整 `test:perf`：归约 5539.8 ms、`session.list` 85.0 ms、读全部事件 146.9 ms、
  读尾部 1.9 ms；中位数波动主要来自 macOS 后台负载与首次 JIT，门禁使用 1.5 倍宽门槛。
- 大库冷启动的主进程打点：`storage_open` 83 ms、`git_located` 278 ms、`window_created` 946 ms、
  `recovery_done` 3601 ms、`renderer_ready` 3315 ms——主要增量在恢复阶段（500 个会话的启动恢复）。
- PR #455 的 CI 实测：Ubuntu 归约 7129.0 ms、列表 121.2 ms、读全部 203.4 ms、读尾 2.5 ms；
  Windows 归约 8677.3 ms、列表 215.4 ms、读全部 235.3 ms、读尾 3.1 ms。
- macOS CI 波动最大：两次运行归约 8147.7 / 11348.3 ms、列表 170.7 / 341.4 ms。基线取较慢的
  一次（归约 11348.3 ms、列表 341.4 ms），避免共享 runner 的磁盘/负载波动造成误报；
  Linux / Windows 首次实测与这里一致，后续连续误报再统一收紧。

## 3. 测量中发现的问题

1. **事件写入的全文索引是 O(n²)**。`SqliteStorage.events.append` 原来每写一条可搜索消息就
   upsert 一次 `session_search_text`，FTS5 触发器会重新索引整个会话的正文。用 `long-session`
   夹具写库时：800 轮 76 秒、2000 轮超过 5 分钟。M11-01 改为在**一次 append 内按会话合并**
   后再写一次，最终搜索正文不变；同一夹具 800 轮降到 0.28 秒，2000 轮约 1.5 秒。
   这也是夹具能在 CI 里可接受地生成的前提。
2. **长会话没有虚拟滚动**：2000 轮全部进 DOM，打开 40 秒、51.7 万节点。M11-02 PR 1 处理。
3. **归约与快照**：32 512 个事件的完整归约 5.8 秒；M11-02 PR 2 的投影快照需要把打开成本降到
   200 ms 量级。
4. **启动恢复随会话数线性增长**：500 个会话让 `recovery_done` 增加约 2.7 秒；M11-02 / M11-03
   需要确认恢复阶段是否在重放完整历史。
5. **`session.list` 略慢于目标**：500 会话 133 ms（p95 首轮 609 ms），主要成本是每个会话的
   `readTypes` 轻量头部读取；M11-02 完成后复测，必要时加索引或批量读取。

## 4. 门禁

`scripts/perf-baseline.json` 按平台记录基线（`darwin` / `linux` / `win32` 均为 CI 实测）；
缺失时退回 `default`。
`pnpm test:perf` 末尾执行 `scripts/check-perf-baseline.mjs`：

- 任一指标中位数 > `max(基线 × 1.5, 10 ms)` → 失败。
- 设置了 `CAIRN_PERF=1` 但缺少某个基线指标的结果文件 → 失败（防止测试被跳过）。
- 没有结果文件（例如本地忘了设置 `CAIRN_PERF`）→ 只警告，不阻断。

e2e 度量（启动、长会话、空闲 IPC）当前只写入测试附件与日志，不拦截；M11-02 完成后再把
§2 的目标设为拦截。

## 5. M11-02 实施后复测（2026-12-11）

代码版本：`b7a2ac01` 之后（虚拟滚动与投影快照已合入）。机器：Linux cloud agent VM，Node 24.22.3。

### 5.1 `pnpm test:perf`（`CAIRN_PERF=1`）

| 指标 | 本次中位数 (linux) | M11-01 对照 (linux) | 目标 | 结论 |
|---|---:|---:|---:|---|
| `session-view.reduce-long-session` | **7809.0 ms** | 7129.0 ms | ≤ 200 ms（有快照） | 未达标；Vitest 仍做全量归约，快照未参与本测试 |
| `session.list`（500 会话） | **90.2 ms** | 121.2 ms | ≤ 100 ms | 达标 |
| 读长会话全部事件 | **208.3 ms** | 203.4 ms | — | 与基线接近 |
| 读长会话尾部 | **2.7 ms** | 2.5 ms | — | 达标 |

命令：`CAIRN_PERF=1 pnpm test:perf`（输出见 `test-results/perf/*.json`）。

### 5.2 `long-session-perf.spec.ts`（`CAIRN_PERF=1`）

在 `apps/desktop` 目录先 `pnpm build`（Linux 需 `packages/shell/native/linux-sandbox/build.sh`），
再执行：

```bash
cd apps/desktop
CAIRN_PERF=1 pnpm exec playwright test -c e2e/playwright.config.ts long-session-perf.spec.ts
```

Playwright 附件 JSON（单次运行）：

| 字段 | 实测 | 目标 | 结论 |
|---|---:|---:|---|
| `firstScreenMs` | **31055** | ≤ 800 ms | 未达标 |
| `readyMs` | 6436 | — | — |
| `renderedTurns` | **7** | — | 虚拟滚动生效（不再渲染 2000 轮） |
| `domNodes` | **6811** | ≤ 5000 | 略超目标（由原 517127 大幅下降） |
| `maxLongTaskMs` / `totalLongTaskMs` | **0** / **0** | 单个 ≤ 100 ms，总计 ≤ 1 s | 本次滚动采样未捕获 long task（与 M11-01 的 14 个 long task 不同）；需在 macOS 或更长滚动路径上再验证 |

**小结**：渲染侧 DOM 与虚拟滚动已明显改善；打开首屏仍受主进程读事件 + 归约 + 首屏投影影响，§3 的「打开 ≤ 800 ms」与「主进程 ≤ 200 ms」尚未在 e2e / 单测中同时达标。
