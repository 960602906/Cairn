/** 无界面评测执行器（M11-04）：在临时目录里用真实宿主运行一个任务。 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { rgPath } from '@vscode/ripgrep'
import { BUILTIN_CODER_ID, presetRules, resolveModel } from '@cairn/core'
import {
  createEndpoint,
  MainForHost,
  HostForMain,
  type RpcChannel,
  type UnsequencedEvent,
} from '@cairn/protocol'
import { PiRuntime } from '@cairn/runtime-pi'
import { createAgentHost } from '../../src/agent-host/host.js'
import { createBuiltinTools } from '../../src/agent-host/builtin-tools.js'
import { createFakeHostRuntime } from '../../src/agent-host/fake-model.js'
import type { EvalTask, TaskRunResult } from './types.js'

export interface RuntimeConfig {
  readonly kind: 'pi' | 'fake'
  readonly modelId: string
  readonly apiKey?: string | undefined
  readonly baseUrl?: string | undefined
}

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com'

function channelPair(): [RpcChannel, RpcChannel] {
  const listeners: [Set<(m: unknown) => void>, Set<(m: unknown) => void>] = [new Set(), new Set()]
  const make = (self: 0 | 1): RpcChannel => ({
    post(message) {
      const copy = structuredClone(message)
      queueMicrotask(() => listeners[self === 0 ? 1 : 0].forEach((listener) => listener(copy)))
    },
    onMessage(listener) {
      listeners[self].add(listener)
      return () => listeners[self].delete(listener)
    },
  })
  return [make(0), make(1)]
}

const TERMINAL = new Set(['turn.completed', 'turn.failed', 'turn.aborted', 'turn.limit_reached'])

function git(workspace: string, args: readonly string[]): string {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' })
  return result.status === 0 ? result.stdout : ''
}

function prepareGit(workspace: string): void {
  git(workspace, ['init'])
  git(workspace, ['config', 'user.email', 'eval@cairn.local'])
  git(workspace, ['config', 'user.name', 'Cairn Eval'])
  git(workspace, ['add', '-A'])
  git(workspace, ['commit', '-m', 'baseline'])
}

export function runtimeConfig(input: {
  readonly runtime: 'pi' | 'fake'
  readonly model: string
  readonly apiKey?: string | undefined
  readonly baseUrl?: string | undefined
}): RuntimeConfig {
  return {
    kind: input.runtime,
    modelId: input.model,
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
  }
}

async function runOnce(
  task: EvalTask,
  repetition: number,
  runtime: RuntimeConfig,
  language: 'zh' | 'en',
): Promise<TaskRunResult> {
  const root = mkdtempSync(join(tmpdir(), `cairn-eval-${task.id}-`))
  const workspace = join(root, 'repo')
  cpSync(task.repoDir, workspace, { recursive: true })
  prepareGit(workspace)

  const events: UnsequencedEvent[] = []
  const startedAt = Date.now()
  const [mainSide, hostSide] = channelPair()
  createAgentHost({
    channel: hostSide,
    createRuntime: (ref, credential, config) => {
      if (runtime.kind === 'fake') return createFakeHostRuntime(ref)
      if (config === undefined) throw new Error('model config is required for the pi runtime')
      const apiKey = credential?.apiKey ?? runtime.apiKey
      return { runtime: new PiRuntime(), model: resolveModel(ref, config, apiKey) }
    },
    exit: () => {},
    createId: randomUUID,
    registerTools: createBuiltinTools({ binDir: dirname(rgPath) }),
    caseInsensitive: process.platform === 'win32',
    onError: (error) => events.push({ ...errorEvent(error) }),
  })
  const main = createEndpoint(mainSide, { local: MainForHost, remote: HostForMain })
  main.on('host.event', ({ event }) => events.push(event))

  const model = { providerId: 'deepseek', modelId: runtime.modelId }
  const modelConfig = {
    kind: 'openai' as const,
    baseUrl: runtime.baseUrl ?? DEEPSEEK_BASE_URL,
    profile: {
      id: runtime.modelId,
      contextWindow: 1_000_000,
      maxOutputTokens: 384_000,
      supportsTools: true,
      supportsParallelToolCalls: true,
      supportsReasoning: false,
    },
  }

  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await main.request('host.init', {
      sessionId: `eval-${task.id}`,
      runId: `eval-${task.id}-${repetition}`,
      workspacePath: workspace,
      agent: { id: BUILTIN_CODER_ID, version: 1 },
      model,
      mode: 'unattended',
      limits: {
        maxStepsPerTurn: task.maxTurns,
        maxTurnDurationMs: task.timeoutSec * 1_000,
        maxConsecutiveToolErrors: 5,
      },
      history: [],
      permissionMode: 'full-access',
      permissionRules: presetRules('full-access'),
      modelConfig,
    })
    const done = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        resolve()
      }, task.timeoutSec * 1_000)
      const listener = ({ event }: { event: UnsequencedEvent }) => {
        if (TERMINAL.has(event.type)) {
          clearTimeout(timer)
          resolve()
        }
      }
      main.on('host.event', listener)
    })
    await main.request('host.prompt', {
      messageId: randomUUID(),
      content: [
        { type: 'text', text: language === 'en' ? (task.promptEn ?? task.prompt) : task.prompt },
      ],
    })
    await done
  } catch (error) {
    events.push(errorEvent(error))
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    try {
      await main.request('host.shutdown', {})
    } catch {
      // 宿主已退出或握手失败；继续收集结果。
    }
    main.close()
  }

  let checkOutput = ''
  let passed = false
  let error: string | undefined
  if (timedOut) {
    error = `timeout after ${task.timeoutSec}s`
  } else {
    if (task.hiddenDir !== undefined) cpSync(task.hiddenDir, workspace, { recursive: true })
    const check = spawnSync(task.check.command, {
      cwd: task.check.cwd === undefined ? workspace : join(workspace, task.check.cwd),
      shell: true,
      encoding: 'utf8',
      timeout: Math.max(30_000, task.timeoutSec * 1_000),
    })
    passed = check.status === 0
    checkOutput = `${check.stdout ?? ''}${check.stderr ?? ''}`.slice(-4_000)
    if (!passed) error = `check exited with ${check.status ?? 'signal'}`
  }

  const diff = git(workspace, ['diff', '--no-color', '--', '.']).slice(0, 20_000)
  const toolCalls: Record<string, number> = {}
  const editFailures = new Map<string, number>()
  let turns = 0
  let inputTokens = 0
  let outputTokens = 0
  for (const event of events) {
    if (event.type === 'turn.started') turns += 1
    if (event.type === 'tool.requested') {
      const name = String((event.payload as { name?: unknown }).name ?? 'unknown')
      toolCalls[name] = (toolCalls[name] ?? 0) + 1
    }
    if (event.type === 'tool.failed') {
      const code = String(
        (event.payload as { error?: { code?: unknown } }).error?.code ?? 'unknown',
      )
      if (code.includes('edit') || code === 'tool.not_found' || code === 'tool.ambiguous') {
        editFailures.set(code, (editFailures.get(code) ?? 0) + 1)
      }
    }
    if (event.type === 'usage.reported') {
      const usage = (event.payload as { usage?: { inputTokens?: number; outputTokens?: number } })
        .usage
      inputTokens += usage?.inputTokens ?? 0
      outputTokens += usage?.outputTokens ?? 0
    }
  }

  rmSync(root, { recursive: true, force: true })
  return {
    taskId: task.id,
    title: task.title,
    language: task.language,
    category: task.category,
    repetition,
    passed,
    durationMs: Date.now() - startedAt,
    turns,
    toolCalls,
    editFileFailures: [...editFailures].map(([code, count]) => ({ code, count })),
    inputTokens,
    outputTokens,
    diff,
    checkCommand: task.check.command,
    checkOutput,
    ...(error === undefined ? {} : { error }),
  }
}

function errorEvent(error: unknown): UnsequencedEvent {
  return {
    v: 1,
    sessionId: 'eval',
    runId: 'eval',
    ts: Date.now(),
    type: 'turn.failed',
    payload: {
      error: {
        code: 'eval.error',
        message: error instanceof Error ? error.message : String(error),
      },
      retryable: false,
    },
  } as UnsequencedEvent
}

/** 每个任务重复 `repeats` 次；并发由外层的简单 worker 池控制。 */
export async function runTask(
  task: EvalTask,
  options: {
    readonly repeats: number
    readonly runtime: RuntimeConfig
    readonly language: 'zh' | 'en'
    readonly concurrency: number
    readonly onResult?: ((result: TaskRunResult) => void) | undefined
  },
): Promise<TaskRunResult[]> {
  const jobs = Array.from({ length: options.repeats }, (_, index) => index + 1)
  const results: TaskRunResult[] = []
  let next = 0
  const worker = async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= jobs.length) return
      const result = await runOnce(task, jobs[index]!, options.runtime, options.language)
      results.push(result)
      options.onResult?.(result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(options.concurrency, jobs.length) }, worker))
  return results.sort((a, b) => a.repetition - b.repetition)
}
