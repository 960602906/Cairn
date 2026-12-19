/** 评测任务与结果类型（M11-04）。 */

export interface EvalTask {
  readonly id: string
  readonly title: string
  readonly prompt: string
  /** 英文 prompt；`--lang en` 时使用。 */
  readonly promptEn?: string | undefined
  readonly language: 'typescript' | 'javascript' | 'python' | 'go' | 'rust' | 'java'
  readonly category: string
  readonly timeoutSec: number
  readonly maxTurns: number
  readonly check: { readonly command: string; readonly cwd?: string | undefined }
  readonly repoDir: string
  readonly hiddenDir?: string | undefined
}

export interface ToolFailure {
  readonly code: string
  readonly count: number
}

export interface TaskRunResult {
  readonly taskId: string
  readonly title: string
  readonly language: string
  readonly category: string
  readonly repetition: number
  readonly passed: boolean
  readonly durationMs: number
  readonly turns: number
  readonly toolCalls: Readonly<Record<string, number>>
  readonly editFileFailures: readonly ToolFailure[]
  readonly inputTokens: number
  readonly outputTokens: number
  readonly diff: string
  readonly checkCommand: string
  readonly checkOutput: string
  readonly error?: string | undefined
}

export interface EvalReport {
  readonly generatedAt: string
  readonly model: string
  readonly runtime: string
  readonly repeats: number
  readonly results: readonly TaskRunResult[]
  readonly summary: readonly TaskSummary[]
}

export interface TaskSummary {
  readonly taskId: string
  readonly title: string
  readonly category: string
  readonly runs: number
  readonly passed: number
  readonly passRate: number
  readonly medianDurationMs: number
  readonly inputTokens: number
  readonly outputTokens: number
}
