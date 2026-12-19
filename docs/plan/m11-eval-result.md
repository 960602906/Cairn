# M11-05 编码链路改进结果

> 状态：**3 项改动已合入；真实模型评测已补跑（2026-12-11）。**
> 基线：[m11-eval-baseline.md](m11-eval-baseline.md) §3

## 1. 失败分类（真实样本）

本次 real run（`deepseek-flash`，54 次）仅有 **js-feature-unique**、**ts-nullish** 两个任务出现失败：

| 任务 | 归类 | 说明 |
|---|---|---|
| js-feature-unique（2 次失败） | `other` | API 用法错误（`key` 非函数），非 `edit_file` 匹配问题 |
| ts-nullish（3 次失败） | `other` / 近 `context-miss` | 未修好 nullish/default，测试仍得 `''` 而非 `8080` |

M11-05 针对的 **`edit-mismatch` / `loop` / `no-verify`** 在本次 49 次成功样本中未表现为主要失败模式；失败样本过少，**不能**据此声称「分类占比已下降 X%」。

## 2. 改动细节（unchanged）

1. **`edit_file` 的 `no_match` 提示**（`packages/tools/src/write-tools.ts`）
2. **工具管线的跨调用提示**（`packages/core/src/tool-pipeline.ts`）
3. **系统提示词**（`packages/core/src/system-prompt.ts`）

单测与全量质量门槛在合入时已通过。

## 3. 前后对比

**无法做严格的改进前 / 改进后对比**：仓库内从未保存过「M11-05 之前、同一任务集、真实模型」的 `report.json`；若在旧提交上补跑需要额外时间与 API 用量，本次未执行。

**当前仅此一条真实曲线**（已含 M11-05 三项改动后的代码）：

| 指标 | 数值 |
|---|---:|
| 总通过率 | **49 / 54（90.7%）** |
| §3 ≥ 80% | **达标** |
| 命令 | `pnpm eval:agent --repeat 3 --concurrency 2`（Key 仅环境变量） |

若要验证 M11-05 单项贡献，需在指定 `git` 提交上各跑一次 `--out` 并用 `--compare`；不在此伪造 delta。

## 4. 合入结论

- 三项提示/工具改动：**保留**（行为受单测约束，且本次 eval 总通过率已 ≥ 80%）。
- **ts-nullish**、**js-feature-unique** 仍不稳定：可作为后续提示或任务表述改进的输入，但不属本次 M11 必须修完的阻塞项。

## 5. 与计划的偏差（2026-12-11 收尾记录）

- 计划要求对比 `edit-mismatch` 等分类占比前后变化，但仓库内没有 M11-05 之前的同任务集真实模型 `report.json`；§3 已如实写明未做 `--compare`，不补造 delta。
- 计划列的可选改进中「`read_file` 大文件结构概览」未实现（当前仍是分段读取提示）；实际第三项改动是系统提示词的「修改后运行测试」指引。
- 上述偏差列入 M12 后续；不在已发布的 0.2.0 上改动工具行为。
