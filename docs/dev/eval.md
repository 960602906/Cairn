# 编码能力评测（M11-04）

`pnpm eval:agent` 在无界面的 Node 进程里直接装配 `createAgentHost`，把
`fixtures/eval/<task-id>/repo` 复制到临时目录，用真实模型完成一个任务，再复制隐藏测试并运行
`check.command`。它回答的是「这次改动让 Cairn 写代码更好还是更差」，不是单元测试。

## 运行

```bash
# 真实模型：DeepSeek V4.1 Flash（默认）
DEEPSEEK_API_KEY=sk-... pnpm eval:agent

# 只跑指定任务，重复 3 次
pnpm eval:agent --tasks 'js-*,python-*' --repeat 3

# 与上次报告比较（新增通过 / 新增失败 / token 变化）
pnpm eval:agent --compare eval-results/2026-12-10T15-00-00/report.json

# 验证运行器本身（不调用模型；FakeRuntime 不会修改文件，因此通过率应为 0）
pnpm eval:agent --runtime fake --repeat 1 --tasks js-sum-loop
```

参数：`--model`（默认 `deepseek-flash`）、`--tasks`（逗号分隔，支持 `*` / `?`）、
`--repeat`（默认 3）、`--concurrency`（同一任务并发，默认 2）、`--out`、`--compare`、
`--runtime pi|fake`、`--lang zh|en`、`--base-url`。Key 也可以放在 `CAIRN_EVAL_API_KEY`。

输出：`eval-results/<timestamp>/report.json` 与 `report.md`。每个任务记录是否通过、轮数、
按工具名分组的调用次数、`edit_file` 失败码、输入/输出 token、耗时、最终 diff 和检查命令输出。

## 不进 CI

真实模型只在本地或手动流水线运行（架构 §23）。`scripts/eval-agent.mjs` 调用 vitest 里的
`run.test.ts`；全量单测默认跳过，只有 `CAIRN_EVAL=1` 才执行。

## 新增任务

目录结构：

```
fixtures/eval/<task-id>/
  task.json
  repo/        # 初始工作区，复制到临时目录
  hidden/      # 运行结束后才复制进工作区的测试
```

`task.json`：

```json
{
  "id": "js-sum-loop",
  "title": "修复求和的循环起点",
  "prompt": "中文任务描述",
  "promptEn": "English task description",
  "language": "javascript",
  "category": "bug-fix",
  "timeoutSec": 180,
  "maxTurns": 30,
  "check": { "command": "node --test sum.test.mjs" }
}
```

约定：

- `id` 必须与目录名一致；`category` 取 `bug-fix`、`refactor`、`feature`、`unfamiliar-code`、
  `test-driven`、`edit-matching`、`large-file` 之一。
- `repo/` 不依赖网络；Node 任务用内置 `node:test`，Python 任务用 `unittest`。
  TypeScript 用 `node --experimental-strip-types --test`（仓库固定 Node 24）。
- `hidden/` 里的测试在 Agent 结束后才出现，避免模型「看答案」。隐藏测试必须在初始仓库上失败，
  否则任务没有区分度。
- 不针对某个任务写提示词特殊处理；需要过拟合检查时，把保留任务放在不提交的目录里用
  `--tasks` 指定。

## 基线

真实模型基线见 [m11-eval-baseline.md](../plan/m11-eval-baseline.md)。当前仓库在没有
`DEEPSEEK_API_KEY` 的环境里只验证了运行器（`--runtime fake`）；有 key 后补跑并更新报告。
