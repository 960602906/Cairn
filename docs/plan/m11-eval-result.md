# M11-05 编码链路改进结果

> 状态：**已实施 3 项低风险改进；真实模型前后对比待补（缺少 `DEEPSEEK_API_KEY`）。**
> 日期：2026-12-10
> 基线：[m11-eval-baseline.md](m11-eval-baseline.md)（当前为运行器冒烟，真实基线待补）

## 1. 失败分类

M11-05 约定把基线失败分为 `edit-mismatch`、`context-miss`、`no-verify`、`loop`、
`tool-output-overflow`、`premature-stop`、`other`。由于当前环境没有真实模型基线，**没有可归类的
失败样本**；下表只记录本次改动针对的类型与验证方式，不伪造前后通过率。

| 改动 | 针对类型 | 数据依据 | 验证 |
|---|---|---|---|
| `edit_file` 宽松匹配时返回实际原文片段 | `edit-mismatch` | 现有错误只给行号，模型往往还要再读一次文件 | `packages/tools/src/write-tools.test.ts`：断言错误包含实际片段 |
| 连续 2 次 `edit_file` 失败后提示重新读取或改用 `write_file` | `edit-mismatch`、`loop` | 工具层能观察到连续失败，但模型看不到跨调用状态 | `packages/core/src/tool-pipeline.test.ts`：第二次失败附加提示 |
| 同名同参数连续 3 次调用时提示换方法 | `loop` | 重复调用通常意味着模型没有吸收上一次结果 | 同上：第三次调用附加提示 |
| 系统提示词要求「改完运行相关测试/检查，失败继续修」 | `no-verify`、`premature-stop` | 内置 coder 的提示词原先没有验证步骤 | `packages/core/src/system-prompt.test.ts` 快照更新 |

## 2. 改动细节

1. **`edit_file` 的 `no_match` 提示**（`packages/tools/src/write-tools.ts`）：
   宽松匹配命中时，错误消息现在包含该位置的实际文本（最多 2 000 字符），模型可以直接复制，
   少一次 `read_file`。数组/重复片段场景仍提示 `replaceAll` 与更多上下文。
2. **工具管线的跨调用提示**（`packages/core/src/tool-pipeline.ts`）：
   每个运行维护连续 `edit_file` 失败数与「同名同参数」连续次数；命中阈值时在工具结果末尾追加
   一条纯文本提示。不改变工具 schema、事件或权限行为，历史会话仍可重放。
3. **系统提示词**（`packages/core/src/system-prompt.ts`）：
   在 Working style 增加「修改后运行相关测试/检查，失败继续修」；中英文资源未受影响（该段是
   英文系统提示词，不经过 i18n）。

## 3. 前后对比（待补）

有 Key 后执行：

```bash
# 旧版本（main 或上一个提交）
git worktree add /tmp/cairn-before <before-sha>
cd /tmp/cairn-before && DEEPSEEK_API_KEY=... pnpm eval:agent --out /tmp/eval-before

# 当前版本
cd <repo> && DEEPSEEK_API_KEY=... pnpm eval:agent --out /tmp/eval-after \
  --compare /tmp/eval-before/report.json
```

报告 `report.md` 与 `docs/plan/m11-eval-result.md` 需补：

- 总通过率与每类任务的通过率变化；
- 新通过 / 新失败任务；
- token 变化（门槛：不显著增加，≤ 10%）；
- 如果没有提升，撤回对应改动，不保留「看起来合理」的提示。

**合入状态**：3 项改动均有单测并通过全量质量门槛；在真实对比完成前，不应宣称通过率已提升。
