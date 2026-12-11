# M11-04 编码能力评测基线

> 状态：**运行器与任务集已完成；真实模型基线待有 Key 的环境补跑。**
> 日期：2026-12-10
> 任务集：`fixtures/eval/`，18 个任务。

## 1. 已完成

- `fixtures/eval/`：18 个任务，覆盖单文件 bug 修复、多文件重构、按描述新增功能、陌生代码小改动、
  跑测试修失败、`edit_file` 精确匹配、2000 行大文件定点修改；语言为 JavaScript 13 个、
  TypeScript 3 个、Python 3 个（分类有重叠）。
- `apps/desktop/scripts/eval/`：任务加载、无界面宿主执行、隐藏测试、并发、结果汇总与比较。
- `pnpm eval:agent`：`scripts/eval-agent.mjs` → vitest → `main.ts`；真实模型默认
  DeepSeek V4.1 Flash（`deepseek-flash`），Key 读 `DEEPSEEK_API_KEY` / `CAIRN_EVAL_API_KEY`。
- `docs/dev/eval.md`：运行方式与新增任务约定。
- 运行器单测：任务加载 / 模式匹配 / 汇总 / 比较 / Markdown；全量单测默认不调用模型。
- 初始仓库校验：18 个任务的隐藏测试在未修改的 `repo/` 上全部失败（有区分度）。

## 2. 运行器冒烟

在没有 API Key 的环境中，用 FakeRuntime 验证了完整链路（不修改文件，因此通过率必然为 0）：

```bash
pnpm eval:agent --runtime fake --repeat 1 --concurrency 1 --tasks js-sum-loop \
  --out /tmp/cairn-eval-smoke
```

结果：报告生成成功，任务记为失败（`check exited with 1`），符合预期。

## 3. 真实模型基线（待补）

**阻塞原因**：当前执行环境未设置 `DEEPSEEK_API_KEY`，无法调用真实模型；不伪造数据。

有 Key 后执行：

```bash
DEEPSEEK_API_KEY=... pnpm eval:agent --repeat 3 --concurrency 2
```

把生成的 `report.json` / `report.md` 复制到 `docs/plan/m11-eval-baseline.md`（或附在 PR 里），
并按 M11-05 的分类标注失败任务：

- `edit-mismatch`：`edit_file` 反复匹配失败
- `context-miss`：没读相关文件就改，或读取被截断
- `no-verify`：改完没跑测试
- `loop`：重复相同的工具调用
- `tool-output-overflow`：工具输出挤占上下文
- `premature-stop`：没做完就宣布完成
- `other`：写明原因

## 4. 通过率门槛

§3 的目标是「相比基线提升 ≥ 15 个百分点，或达到 ≥ 80%」。基线填入后，M11-05 的每项改动都要
附 `--compare` 前后对比表，只有通过率提升或持平且 token 不显著增加（≤ 10%）才合入。
