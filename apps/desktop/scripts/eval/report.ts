/** 评测结果汇总与比较（M11-04）：纯函数，便于单测。 */
import type { EvalReport, TaskRunResult, TaskSummary } from './types.js'

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? Math.round((sorted[middle - 1]! + sorted[middle]!) / 2)
    : sorted[middle]!
}

export function summarize(results: readonly TaskRunResult[]): TaskSummary[] {
  const groups = new Map<string, TaskRunResult[]>()
  for (const result of results) {
    const list = groups.get(result.taskId)
    if (list === undefined) groups.set(result.taskId, [result])
    else list.push(result)
  }
  return [...groups.values()]
    .map((runs) => {
      const first = runs[0]!
      return {
        taskId: first.taskId,
        title: first.title,
        category: first.category,
        runs: runs.length,
        passed: runs.filter((run) => run.passed).length,
        passRate: runs.filter((run) => run.passed).length / runs.length,
        medianDurationMs: median(runs.map((run) => run.durationMs)),
        inputTokens: runs.reduce((total, run) => total + run.inputTokens, 0),
        outputTokens: runs.reduce((total, run) => total + run.outputTokens, 0),
      }
    })
    .sort((a, b) => a.taskId.localeCompare(b.taskId))
}

export function buildReport(input: {
  readonly model: string
  readonly runtime: string
  readonly repeats: number
  readonly results: readonly TaskRunResult[]
  readonly now?: () => Date
}): EvalReport {
  return {
    generatedAt: (input.now?.() ?? new Date()).toISOString(),
    model: input.model,
    runtime: input.runtime,
    repeats: input.repeats,
    results: [...input.results],
    summary: summarize(input.results),
  }
}

export interface ReportComparison {
  readonly newlyPassing: readonly string[]
  readonly newlyFailing: readonly string[]
  readonly tokenDelta: readonly {
    readonly taskId: string
    readonly input: number
    readonly output: number
  }[]
}

export function compareReports(before: EvalReport, after: EvalReport): ReportComparison {
  const old = new Map(before.summary.map((task) => [task.taskId, task]))
  const newlyPassing: string[] = []
  const newlyFailing: string[] = []
  const tokenDelta: { taskId: string; input: number; output: number }[] = []
  for (const task of after.summary) {
    const previous = old.get(task.taskId)
    if (previous === undefined) continue
    if (previous.passRate < 1 && task.passRate === 1) newlyPassing.push(task.taskId)
    if (previous.passRate === 1 && task.passRate < 1) newlyFailing.push(task.taskId)
    tokenDelta.push({
      taskId: task.taskId,
      input: task.inputTokens - previous.inputTokens,
      output: task.outputTokens - previous.outputTokens,
    })
  }
  return { newlyPassing, newlyFailing, tokenDelta }
}

export function markdownReport(report: EvalReport): string {
  const lines = [
    `# 编码能力评测报告`,
    '',
    `- 时间：${report.generatedAt}`,
    `- 模型：${report.model}`,
    `- 运行时：${report.runtime}`,
    `- 每个任务重复：${report.repeats}`,
    '',
    '| 任务 | 类别 | 通过 | 通过率 | 中位耗时 (ms) | 输入 token | 输出 token |',
    '|---|---|---|---|---|---|---|',
  ]
  for (const task of report.summary) {
    lines.push(
      `| ${task.taskId} | ${task.category} | ${task.passed}/${task.runs} | ${(task.passRate * 100).toFixed(0)}% | ${task.medianDurationMs} | ${task.inputTokens} | ${task.outputTokens} |`,
    )
  }
  const failed = report.results.filter((result) => !result.passed)
  if (failed.length > 0) {
    lines.push('', '## 失败任务', '')
    for (const result of failed) {
      lines.push(
        `### ${result.taskId} · 第 ${result.repetition} 次`,
        '',
        `- 类别：${result.category}`,
        `- 错误：${result.error ?? 'check failed'}`,
        `- 轮数：${result.turns}`,
        `- 工具：${
          Object.entries(result.toolCalls)
            .map(([name, count]) => `${name}×${count}`)
            .join(', ') || '无'
        }`,
        '',
        '```text',
        result.checkOutput.slice(0, 2_000),
        '```',
        '',
      )
    }
  }
  return `${lines.join('\n')}\n`
}
