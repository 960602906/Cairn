# M12-07 性能与评测质量报告

> 状态：**代码与任务集已完成；真实模型 `--repeat 3` 评测待带 API Key 的环境执行。**
> 关联：[M12 计划](m12.md) §4 M12-07、[M11 性能基线](m11-baseline.md)、[M11 评测结果](m11-eval-result.md)。

## 1. `session-list.large` 性能分析（M12-07.1）

- **本地实测**（macOS arm64，2026-12-15，`CAIRN_PERF=1 pnpm vitest run apps/desktop/src/main/services/session-list.perf.test.ts`）：
  - **58.5 ms** 中位数，**60.4 ms** p95（500 会话 / ~20 万事件，已远低于 100 ms 目标）。
- **瓶颈说明**：
  - M11-09 的 `readSessionListHeads` 已消除 500 会话的 N+1 查询，主查询走 `events_by_session_type` 索引。
  - 尝试在 SQL 查询中按事件类型跳过 `json_valid(payload) = 1` 与 `json_extract`，实测本地中位数仅从 58.5 ms 降至 58.3 ms，且违背 [storage.test.ts](../../packages/storage/src/sqlite/storage.test.ts) 对所有头事件均跳过坏 JSON 的契约，已回退。
  - macOS / Windows CI runner（149.2 ms / 195.7 ms）的耗时差异主要来自共享 runner CPU 与冷磁盘 I/O；如需调整 CI 阈值需结合真实三平台 `test:perf` 数据由所有者确认，不在代码里静默放宽门禁。

## 2. `read_file` 大文件结构概览（M12-07.3）

- **实现**：[read-file-outline.ts](../../packages/tools/src/read-file-outline.ts)、[read-file.ts](../../packages/tools/src/read-file.ts)。
- **行为**：
  - 未显式传入 `offset` / `limit` 且文件超过 **2000 行**或 **200 KB** 时，提取顶层声明、导出、类与函数位置（最多 120 条）并附带分段读取提示。
  - 无明显结构的纯文本/日志大文件自动退回常规分段读取；显式传入 `offset` / `limit` 时行为保持不变；工具 schema 完全向后兼容。
- **验证**：[read-tools.test.ts](../../packages/tools/src/read-tools.test.ts) 25/25 通过，覆盖大代码文件、>200 KB 文件、>120 声明截断、超长声明行、非法 UTF-8、无结构大文件、二进制与显式范围读取。

## 3. 评测任务覆盖（M12-07.2）

`fixtures/eval/` 从 18 个任务补齐至 **22 个任务**，4 个原单任务类别均已补足到至少 2 个：

| 类别 | 原任务 | 新增任务 |
|---|---|---|
| `edit-matching` | `js-edit-exact` | `ts-edit-config` |
| `large-file` | `js-large-file` | `ts-large-file` |
| `test-driven` | `js-test-fix` | `python-test-fix` |
| `unfamiliar-code` | `js-unfamiliar` | `js-unfamiliar-cache` |

- **真实模型对比**：未在本环境运行（需要外部模型 API Key）；待在配置好 API Key 的环境执行 `pnpm eval:agent --repeat 3` 并与 [m11-eval-result.md](m11-eval-result.md) 基线（49/54，90.7%）用 `--compare` 对比。
- **不公开保留任务**：按 M12-07.2 约定由执行者在 `.gitignore` 本地目录维护，不写入仓库。
