# M11-04 编码能力评测基线

> 状态：**真实模型基线已补跑**（2026-12-11）。
> 任务集：`fixtures/eval/`，18 个任务 × 3 次重复。

## 1. 已完成（任务集与运行器）

- `fixtures/eval/`：18 个任务，覆盖单文件 bug 修复、多文件重构、按描述新增功能、陌生代码小改动、
  跑测试修失败、`edit_file` 精确匹配、2000 行大文件定点修改；语言为 JavaScript **12** 个、
  TypeScript 3 个、Python 3 个（合计 18；分类有重叠）。
- 与计划的偏差（2026-12-11 收尾记录，列入 M12 后续）：`edit-matching`、`large-file`、`test-driven`、
  `unfamiliar-code` 四类各只有 1 个任务，未达到计划「每类至少 2 个」；不在已发布的 0.2.0 上补做。
- `apps/desktop/scripts/eval/`：任务加载、无界面宿主执行、隐藏测试、并发、结果汇总与比较。
- `pnpm eval:agent`：`scripts/eval-agent.mjs` → vitest → `main.ts`；真实模型默认
  DeepSeek V4.1 Flash（`deepseek-flash`），Key 读 `DEEPSEEK_API_KEY` / `CAIRN_EVAL_API_KEY`。
- `docs/dev/eval.md`：运行方式与新增任务约定。
- 运行器单测：任务加载 / 模式匹配 / 汇总 / 比较 / Markdown；全量单测默认不调用模型。
- 初始仓库校验：18 个任务的隐藏测试在未修改的 `repo/` 上全部失败（有区分度）。

## 2. 运行器冒烟（FakeRuntime）

在没有 API Key 的环境中，用 FakeRuntime 验证了完整链路（不修改文件，因此通过率必然为 0）：

```bash
pnpm eval:agent --runtime fake --repeat 1 --concurrency 1 --tasks js-sum-loop \
  --out /tmp/cairn-eval-smoke
```

结果：报告生成成功，任务记为失败（`check exited with 1`），符合预期。

## 3. 真实模型基线（DeepSeek V4.1 Flash）

**运行命令**（Key 仅通过环境变量传入，勿写入仓库）：

```bash
pnpm eval:agent --repeat 3 --concurrency 2 --out eval-results/m11-2026-12-11-real
```

**条件**：`deepseek-flash`、`--runtime pi`（默认）、中文 prompt、2026-12-11、耗时约 3.7 分钟。

**总体**：**49 / 54 通过（90.7%）**。§3 门槛「≥ 80% 或较基线 +15 个百分点」：**已达 80%**（无更早的真实基线可对比 +15 个百分点）。

### 3.1 按任务（每任务 3 次重复）

| 任务 | 类别 | 通过 | 通过率 |
|---|---|---:|---:|
| js-async-order | bug-fix | 3/3 | 100% |
| js-clamp | bug-fix | 3/3 | 100% |
| js-csv-parse | feature | 3/3 | 100% |
| js-edit-exact | edit-matching | 3/3 | 100% |
| js-extract-function | refactor | 3/3 | 100% |
| js-feature-cli | feature | 3/3 | 100% |
| js-feature-unique | feature | 1/3 | 33% |
| js-large-file | large-file | 3/3 | 100% |
| js-refactor-rename | refactor | 3/3 | 100% |
| js-sum-loop | bug-fix | 3/3 | 100% |
| js-test-fix | test-driven | 3/3 | 100% |
| js-unfamiliar | unfamiliar-code | 3/3 | 100% |
| python-refactor | refactor | 3/3 | 100% |
| python-slug | feature | 3/3 | 100% |
| python-stats | bug-fix | 3/3 | 100% |
| ts-clamp | bug-fix | 3/3 | 100% |
| ts-nullish | bug-fix | 0/3 | 0% |
| ts-refactor-exports | refactor | 3/3 | 100% |

原始报告（未提交到 git，`eval-results/` 在 `.gitignore`）：`eval-results/m11-2026-12-11-real/report.json` 与同目录 `report.md`。

### 3.2 失败样本分类（M11-05 口径）

| 任务 | 失败次数 | 归类 | 摘要 |
|---|---:|---|---|
| js-feature-unique | 2/3 | **other** | 实现把 `key` 当数组下标用，`uniqueBy` 收到非函数 → `key is not a function` |
| ts-nullish | 3/3 | **other**（近 **context-miss**） | `port` 默认仍为 `''`，期望 `8080`；未正确使用 `??` / 默认值语义 |

其余 16 个任务 3/3 通过。失败 run 均调用了 `run_command`；未发现稳定的 `edit-mismatch` 或纯 `loop` 主导模式。

### 3.3 Token 与耗时（汇总自 report summary）

- 单任务输入 token 总和（3 次重复合计）约 **51k–118k**；`ts-nullish` / `ts-clamp` 最高。
- 中位单次耗时约 **4.5–9.5 s**（`ts-*` 偏慢）。

## 4. 通过率门槛

§3 的目标是「相比基线提升 ≥ 15 个百分点，或达到 ≥ 80%」。当前真实跑 **90.7%**，满足 **≥ 80%**。
若将来有第二条真实基线，用 `pnpm eval:agent --compare <旧 report.json>` 记录 delta。
