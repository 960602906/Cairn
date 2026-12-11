/** `pnpm eval:agent` 的实现（在 vitest 里运行，见 run.test.ts 与 scripts/eval-agent.mjs）。 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_TASKS_DIR, loadTasks } from './loader.js'
import { buildReport, compareReports, markdownReport } from './report.js'
import { runTask, runtimeConfig, type RuntimeConfig } from './run.js'
import type { EvalReport, TaskRunResult } from './types.js'

export interface EvalArgs {
  readonly tasks?: string
  readonly repeat: number
  readonly concurrency: number
  readonly out?: string
  readonly compare?: string
  readonly model: string
  readonly runtime: 'pi' | 'fake'
  readonly lang: 'zh' | 'en'
  readonly baseUrl?: string
  readonly tasksDir?: string
}

export const DEFAULT_MODEL = 'deepseek-flash'

export function parseArgs(argv: readonly string[]): EvalArgs {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (!arg.startsWith('--')) throw new Error(`unknown argument: ${arg}`)
    const [name, inline] = arg.slice(2).split('=', 2)
    if (name === 'help') {
      values.set('help', '1')
      continue
    }
    const value = inline ?? argv[index + 1]
    if (value === undefined || (inline === undefined && value.startsWith('--'))) {
      throw new Error(`missing value for --${name}`)
    }
    if (inline === undefined) index += 1
    values.set(name!, value)
  }
  if (values.has('help')) {
    return {
      repeat: 3,
      concurrency: 2,
      model: DEFAULT_MODEL,
      runtime: 'pi',
      lang: 'zh',
      tasks: '__help__',
    }
  }
  const repeat = Number(values.get('repeat') ?? 3)
  const concurrency = Number(values.get('concurrency') ?? 2)
  if (!Number.isInteger(repeat) || repeat < 1)
    throw new Error('--repeat must be a positive integer')
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error('--concurrency must be a positive integer')
  }
  const runtime = values.get('runtime') ?? 'pi'
  if (runtime !== 'pi' && runtime !== 'fake') throw new Error('--runtime must be pi or fake')
  const lang = values.get('lang') ?? 'zh'
  if (lang !== 'zh' && lang !== 'en') throw new Error('--lang must be zh or en')
  return {
    ...(values.has('tasks') ? { tasks: values.get('tasks')! } : {}),
    repeat,
    concurrency,
    ...(values.has('out') ? { out: values.get('out')! } : {}),
    ...(values.has('compare') ? { compare: values.get('compare')! } : {}),
    model: values.get('model') ?? DEFAULT_MODEL,
    runtime,
    lang,
    ...(values.has('base-url') ? { baseUrl: values.get('base-url')! } : {}),
  }
}

export const HELP = `Usage: pnpm eval:agent [options]

  --tasks <glob>        只运行匹配的任务（逗号分隔，支持 * 与 ?）
  --repeat <n>          每个任务重复次数（默认 3）
  --concurrency <n>     同一任务并发运行数（默认 2）
  --out <dir>           输出目录（默认 eval-results/<timestamp>）
  --compare <report>    与旧 report.json 比较
  --model <id>          模型 id（默认 ${DEFAULT_MODEL}）
  --runtime <pi|fake>   运行时（默认 pi；fake 仅用于验证运行器）
  --lang <zh|en>        prompt 语言（默认 zh）
  --base-url <url>      OpenAI 兼容服务地址（默认 https://api.deepseek.com）
`

export function apiKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env['CAIRN_EVAL_API_KEY'] ?? env['DEEPSEEK_API_KEY']
}

export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const args = parseArgs(argv)
  if (args.tasks === '__help__') {
    process.stdout.write(HELP)
    return 0
  }
  const tasks = loadTasks(args.tasksDir ?? DEFAULT_TASKS_DIR, args.tasks)
  if (tasks.length === 0) throw new Error('no eval tasks matched')
  const apiKey = apiKeyFromEnv(env)
  if (args.runtime === 'pi' && apiKey === undefined) {
    throw new Error('DEEPSEEK_API_KEY (or CAIRN_EVAL_API_KEY) is required for --runtime pi')
  }
  const runtime: RuntimeConfig = runtimeConfig({
    runtime: args.runtime,
    model: args.model,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(args.baseUrl === undefined ? {} : { baseUrl: args.baseUrl }),
  })

  const results: TaskRunResult[] = []
  for (const task of tasks) {
    process.stdout.write(`▶ ${task.id} (${task.category})\n`)
    const runs = await runTask(task, {
      repeats: args.repeat,
      runtime,
      language: args.lang,
      concurrency: args.concurrency,
      onResult: (result) => {
        results.push(result)
        process.stdout.write(`  ${result.passed ? '✓' : '✗'} run ${result.repetition}\n`)
      },
    })
    const passed = runs.filter((run) => run.passed).length
    process.stdout.write(`  ${passed}/${runs.length} passed\n`)
  }

  const report = buildReport({
    model: args.model,
    runtime: args.runtime,
    repeats: args.repeat,
    results,
  })
  const outDir =
    args.out ??
    join(
      process.cwd(),
      'eval-results',
      report.generatedAt.replaceAll(':', '-').replace(/\..*$/, ''),
    )
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(join(outDir, 'report.md'), markdownReport(report))
  process.stdout.write(`\n报告：${join(outDir, 'report.md')}\n`)

  if (args.compare !== undefined) {
    const previous = JSON.parse(readFileSync(args.compare, 'utf8')) as EvalReport
    const comparison = compareReports(previous, report)
    process.stdout.write(
      `新增通过：${comparison.newlyPassing.join(', ') || '无'}\n` +
        `新增失败：${comparison.newlyFailing.join(', ') || '无'}\n`,
    )
  }
  const total = report.summary.reduce((sum, task) => sum + task.passed, 0)
  const runs = report.summary.reduce((sum, task) => sum + task.runs, 0)
  process.stdout.write(`总通过率：${total}/${runs} (${((total / runs) * 100).toFixed(1)}%)\n`)
  return 0
}
