# M12-07 性能与评测质量报告

> 状态：**任务集、`read_file` 概览与真实模型 `--repeat 3` 已跑完；`session-list.large` 在 Windows CI（及不稳定的 macOS CI）仍高于 100 ms 产品目标，所有者尚未批准新的可达目标 — M12-07 未全部收口。**
> 关联：[M12 计划](m12.md) §4 M12-07、[M11 性能基线](m11-baseline.md)、[M11 评测基线](m11-eval-baseline.md)。
> 源码提交：`17ef8a3904af0b84ad0794361e7449243e6640b7`（评测与三平台 CI 数据以此为准）。

## 1. `session-list.large` 性能（M12-07.1）

### 1.1 产品目标与当前门禁

| 环境 | 产品目标（M12 §3） | 当前 CI 门禁 (`scripts/perf-baseline.json`) | 所有者批准放宽 |
|---|---:|---:|---|
| Linux | ≤ 100 ms | `targetMs` 100 | 不适用（Linux CI 五项均 ≤ 100） |
| macOS | ≤ 100 ms | `targetMs` 200 | **未批准** |
| Windows | ≤ 100 ms | `targetMs` 210 | **未批准** |

CI 绿灯仅表示通过 **darwin 200 ms / win32 210 ms** 等门禁，**不**表示三平台稳定 ≤ 100 ms。

### 1.2 本地实测（非 CI）

| 环境 | 日期 | 命令 | 中位数 | p95 | 说明 |
|---|---|---|---:|---:|---|
| macOS arm64 | 2026-12-15 | `CAIRN_PERF=1 pnpm vitest run apps/desktop/src/main/services/session-list.perf.test.ts` | **58.5 ms** | **60.4 ms** | 开发机；仍有效 |
| Linux x86_64（云代理） | 2026-12-15 | 同上，提交 `17ef8a39`，5 次各跑 5 样本 | **66.3 ms**（五次中位数的中位数） | **73.1 ms**（合并 25 样本最近秩 p95） | 非 macOS/Windows CI；样本范围 59.6–74.4 ms |

### 1.3 三平台 GitHub Actions（5 次成功 `main` 构建，各 1 次 perf 步骤）

每次 workflow 只跑一轮 `session-list.large`，下表为五次独立构建的中位数 / p95（非单任务内重复 5 次）。

**Linux** `ubuntu-26.04`，门禁 100 ms — 五次中位数：**54.0、77.4、81.4、84.6、84.7** → 中位数的中位数 **81.4 ms**；**全部 ≤ 100 ms**。

**macOS** `macos-26-arm64`，门禁 200 ms — 五次中位数：**60.1、77.0、81.8、112.5、117.2** → 中位数的中位数 **81.8 ms**；**2/5 超过 100 ms**（含最新 `17ef8a39` 的 **117.2 ms**）。

**Windows** `windows-2025-vs2026`，门禁 210 ms — 五次中位数：**103.7、120.3、140.8、150.7、185.4** → 中位数的中位数 **140.8 ms**；**5/5 超过 100 ms**。

对应 workflow：`17ef8a39` #510 / `d2cb4fc1` #508 / `f3e427c9` #505 / `31c3e922` #497 / `467f789a` #502。

### 1.4 优化前后（代码路径）

| 阶段 | Linux 本地 / CI | macOS / Windows CI | 说明 |
|---|---|---|---|
| M11 收尾前 | N+1 全量 `readTypes` + `JSON.parse` | CI 约 149 / 196 ms（门禁暂 200 / 210） | 见 [m11-baseline.md](m11-baseline.md) §7 |
| M11-09 批量 `readSessionListHeads` | Linux 门禁收紧到 100 ms | 同上 relaxed 门禁 | `events_by_session_type` + SQL `json_extract` |
| M12-07 文档记录的小实验 | 本地 macOS **58.5 → 58.3 ms** | 未验证 | 去掉 `json_valid`/`json_extract` 违背坏 JSON 跳过契约，已回退 |
| **本 PR** | 开发盒上 perf 约 **60–68 ms**（同量级） | **未验证**（待 CI） | 见 §1.5 |

### 1.5 瓶颈调查与本轮实现改动

**结论（调查）**

1. **无 Windows 专用分支**：`session.list` → `sessions.list` + `readSessionListHeads` 在 darwin/linux/win32 走同一套 SQLite 语句与 JS 归约（`session-manager-commands.ts`、`packages/storage/src/sqlite/repositories/events.ts`）。
2. **主要耗时在「事件头」批量读取与归约**，而非 500 行会话表扫描：
   - SQL：`INDEXED BY events_by_session_type`，对约 **1.3 万** 条头事件做 `json_valid` + `json_extract`（契约要求跳过坏 JSON，见 `storage.test.ts`）。
   - 原先 `CHUNK = 400` 对 500 会话会 **拆成 2 条** prepared 查询（SQLite 绑定上限 999，实际可容纳 500+6）。
   - 主进程原先把批量行 **按会话攒数组** 再对 500 个会话各调一次 `extractRunStates`，CPU 与分配在慢核 / Windows runner 上放大。
3. **CI 方差**：macOS 五次 60–117 ms、Windows 始终 >100 ms，与 GitHub 共享 runner 的 CPU、冷缓存与 NTFS I/O 一致；Linux runner 同提交可低至 54 ms，说明 **非功能回退** 而是环境与目标差距。
4. **不可做而未做的快捷**：不把门禁悄悄当成产品目标；所有者 **未** 书面批准将 darwin/win32 可达目标长期停留在 200 / 210 ms。

**本轮代码（待 CI 验证是否缩短 Windows/macOS 中位数）**

- `events.ts`：按 `999 - typeCount` 计算分块，**500 会话单次查询**（原 2 次）。
- `session-manager-list-head.ts`：按 `session_id, seq` **流式增量归约**列表头，避免物化上万条中间事件与 500 次 `extractRunStates`。

### 1.6 M12-07.1 验收状态

| 验收项 | 状态 |
|---|---|
| 三平台 CI 中位数 ≤ 100 ms | **未满足**（Windows 5/5、macOS 2/5 高于 100 ms） |
| 或所有者批准的可达目标 + 书面理由 | **未满足**（未批准） |
| 瓶颈与数据写入报告 | **已满足**（本节） |

---

## 2. 评测任务覆盖（M12-07.2）

`fixtures/eval/` **22 个公开任务**（原 18 + 4）；四类单任务类别均已 ≥ 2：

| 类别 | 原任务 | 新增任务 |
|---|---|---|
| `edit-matching` | `js-edit-exact` | `ts-edit-config` |
| `large-file` | `js-large-file` | `ts-large-file` |
| `test-driven` | `js-test-fix` | `python-test-fix` |
| `unfamiliar-code` | `js-unfamiliar` | `js-unfamiliar-cache` |

**不公开保留任务**：4 个，仅本地 `.gitignore` 目录维护；仓库内 **只记录汇总**（§5），不写入题目、文件或失败堆栈。

**运行确认**：`pnpm eval:agent --repeat 3`（`deepseek-flash`、`pi`）已于 2026-12-15 跑通公开集与保留集。

---

## 3. `read_file` 大文件结构概览（M12-07.3）

- **实现**：[read-file-outline.ts](../../packages/tools/src/read-file-outline.ts)、[read-file.ts](../../packages/tools/src/read-file.ts)。
- **阈值**：无显式 `offset`/`limit` 且文件超过 **2000 行**或 **200 KB** 时返回结构概览（最多 120 条声明）+ 分段提示。
- **夹具**：
  - `js-large-file` → `repo/large.mjs`：**2004 行**，可触发按行阈值。
  - `ts-large-file` → `repo/registry.ts`：**127 行**，未达阈值；本轮 **未** 扩大夹具（不在请求范围）。
- **单测**：[read-tools.test.ts](../../packages/tools/src/read-tools.test.ts) 覆盖大文件、>200 KB、截断、无结构、二进制与显式范围。
- **评测 large-file 任务前后 `--compare`**：**未验证**（M11 未保存真实模型 `report.json`，见 §4.3）。

---

## 4. 真实模型评测（M12-07.2 / 7.4）

### 4.1 运行条件

- 命令：`pnpm eval:agent --repeat 3`
- 模型：`deepseek-flash`；运行时：`pi`
- 时间：`2026-12-15T07:24:50.910Z`
- 公开任务：**22**；汇总 **61/66（92.4%）**
- Token：输入 **1,590,084**，输出 **34,393**

### 4.2 按任务（每任务 3 次）

| 任务 | 类别 | 通过 |
|---|---|---|
| js-async-order | bug-fix | 3/3 |
| js-clamp | bug-fix | 3/3 |
| js-csv-parse | feature | 3/3 |
| js-edit-exact | edit-matching | 3/3 |
| js-extract-function | refactor | 3/3 |
| js-feature-cli | feature | 3/3 |
| js-feature-unique | feature | 1/3 |
| js-large-file | large-file | 3/3 |
| js-refactor-rename | refactor | 3/3 |
| js-sum-loop | bug-fix | 3/3 |
| js-test-fix | test-driven | 3/3 |
| js-unfamiliar | unfamiliar-code | 3/3 |
| js-unfamiliar-cache | unfamiliar-code | 3/3 |
| python-refactor | refactor | 3/3 |
| python-slug | feature | 3/3 |
| python-stats | bug-fix | 3/3 |
| python-test-fix | test-driven | 3/3 |
| ts-clamp | bug-fix | 3/3 |
| ts-edit-config | edit-matching | 3/3 |
| ts-large-file | large-file | 3/3 |
| ts-nullish | bug-fix | 0/3 |
| ts-refactor-exports | refactor | 3/3 |

### 4.3 按类别

| 类别 | 通过 |
|---|---|
| bug-fix | 15/18 |
| edit-matching | 6/6 |
| feature | 10/12 |
| large-file | 6/6 |
| refactor | 12/12 |
| test-driven | 6/6 |
| unfamiliar-code | 6/6 |

### 4.4 与 M11 文档基线对比（非 `report.json --compare`）

M11 真实模型 **`report.json` 未入库**，**未** 执行文件级 `--compare`。下表仅对照 [m11-eval-baseline.md](m11-eval-baseline.md) §3 已记录的 M11 数字：

| 范围 | M11 文档基线 | M12（本次） | Δ |
|---|---|---|---|
| 原 18 个任务合计 | 49/54（**90.7%**） | 49/54（**90.7%**） | **0**（逐任务结果一致） |
| 新增 4 个任务 | — | 12/12 | 仅 M12 |
| 公开 22 任务 | — | 61/66（92.4%） | — |

**失败形态（与 M11 相同）**：`js-feature-unique` 间歇 `key is not a function`；`ts-nullish` 稳定 `'' !== '8080'`。

### 4.5 `read_file` 对 large-file 评测的贡献

| 对比 | 状态 |
|---|---|
| M11-05 前真实 large-file 通过率 | **未验证** |
| M12 `read_file` 合入后 large-file 通过率 | `js-large-file` 3/3，`ts-large-file` 3/3 |
| 归因 delta | **未验证**（无前后 report 文件） |

---

## 5. 保留任务汇总（M12-07.2）

- 数量：**4**（不公开）
- 重复：**3**
- 汇总：**9/12（75%）**
- 按类别：**edit-matching 3/3**，**bug-fix 3/3**，**feature 3/3**，**refactor 0/3**
- Token：输入 333,432，输出 9,499
- 生成时间：`2026-12-15T07:26:05.205Z`

（无任务 id、题干、路径或失败日志。）

---

## 6. M12-07 收口清单

| 子项 | 状态 |
|---|---|
| 7.1 三平台 ≤ 100 ms 或批准可达目标 | **阻塞** — Windows 全高于 100 ms；macOS CI 波动；未批准放宽 |
| 7.2 22 公开任务 + 保留汇总 | **完成** |
| 7.3 `read_file` 概览 + 单测 | **完成**；large-file `--compare` **未验证** |
| 7.4 本报告 | **已更新**（本节） |

**发布前仍需**：Windows（必选）与 macOS CI 上验证 `session-list.large` 优化收益；若仍无法稳定 ≤ 100 ms，由所有者批准可达目标并同步 `m11-baseline.md` / 门禁 — 不得静默改门禁冒充产品目标。