/**
 * 用户生命周期 Hooks（ADR-0069，M13-04）：配置解析、匹配、判定与脱敏的纯逻辑。
 *
 * 本模块不执行 Shell；实际执行由主进程注入 `HookRunner`（受 SandboxRunner / 超时 / AbortSignal 约束）。
 * 权限引擎的判定始终优先：Hook 只能在权限与审批之后进一步拒绝，不能把 deny/ask 变成 allow。
 */
import {
  HOOK_EVENTS,
  HookConfigSchema,
  type HookConfig,
  type HookEvent,
  type HookSource,
} from '@cairn/protocol'
import type { AbortSignalLike } from './runtime.js'
import { redact, type RedactOptions } from './redact.js'

export { HOOK_EVENTS, HookConfigSchema }
export type { HookConfig, HookEvent, HookSource }

/** 解析全局 / 项目 hooks.json（数组或 `{ hooks: [...] }`），跳过非法条目。 */
export function parseHookConfigs(text: string | undefined): HookConfig[] {
  if (text === undefined || text.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const entries = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' &&
        parsed !== null &&
        Array.isArray((parsed as { hooks?: unknown }).hooks)
      ? (parsed as { hooks: unknown[] }).hooks
      : []
  return entries.flatMap((entry) => {
    const result = HookConfigSchema.safeParse(entry)
    return result.success ? [result.data] : []
  })
}

export interface HookContext {
  readonly sessionId: string
  readonly workspacePath: string
  readonly turnId?: string
  readonly toolCallId?: string
  readonly toolName?: string
  readonly filePath?: string
  readonly unattended?: boolean
  /** 嵌套深度：>0 时禁止再次触发 Hook，防止递归。 */
  readonly depth?: number
}

export interface HookRunResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
  readonly exitCode?: number
  readonly durationMs: number
  /** 因无人值守或嵌套深度被跳过。 */
  readonly skipped?: boolean
  readonly reason?: string
}

export type HookRunner = (input: {
  readonly config: HookConfig
  readonly event: HookEvent
  readonly context: HookContext
  readonly signal: AbortSignalLike
}) => Promise<HookRunResult>

export interface HookGate {
  readonly action: 'allow' | 'deny'
  readonly reason?: string
  readonly notes: readonly string[]
}

export interface HookNotes {
  readonly notes: readonly string[]
}

export interface HookBus {
  configs(): readonly HookConfig[]
  /** 运行中替换配置（设置页或管理写操作之后由宿主刷新）。 */
  setConfigs(configs: readonly HookConfig[]): void
  beforeToolCall(context: HookContext, signal: AbortSignalLike): Promise<HookGate>
  afterToolCall(context: HookContext, signal: AbortSignalLike): Promise<HookNotes>
  beforeTurn(context: HookContext, signal: AbortSignalLike): Promise<HookNotes>
  afterTurn(context: HookContext, signal: AbortSignalLike): Promise<HookNotes>
}

function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`).test(value)
}

/** matcher：工具名精确匹配或文件路径 glob；`a|b` 表示任一命中。 */
export function hookMatches(config: HookConfig, event: HookEvent, context: HookContext): boolean {
  if (config.enabled === false || config.event !== event) return false
  const matcher = config.matcher?.trim()
  if (matcher === undefined || matcher === '') return true
  if (event === 'beforeTurn' || event === 'afterTurn') return false
  const targets = [context.toolName, context.filePath].filter(
    (value): value is string => value !== undefined,
  )
  return matcher
    .split('|')
    .some((token) => targets.some((target) => globMatch(token.trim(), target)))
}

function parseDecision(stdout: string): { action?: 'allow' | 'deny'; reason?: string } {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed: unknown = JSON.parse(lines[index]!)
      if (parsed === null || typeof parsed !== 'object') continue
      const action = (parsed as { action?: unknown }).action
      const reason = (parsed as { reason?: unknown }).reason
      return {
        ...(action === 'allow' || action === 'deny' ? { action } : {}),
        ...(typeof reason === 'string' ? { reason } : {}),
      }
    } catch {
      // 普通文本输出不是结构化判定，继续看上一行。
    }
  }
  return {}
}

export interface HookBusOptions {
  readonly configs: readonly HookConfig[]
  readonly runner: HookRunner
  readonly redactOptions?: RedactOptions
}

/** 解码写后 Hook 返回的字节；优先用运行时 TextDecoder，缺失时退化为逐字节解码。 */
export function decodeHookBytes(bytes: Uint8Array): string {
  const Decoder = (
    globalThis as unknown as {
      TextDecoder?: new () => { decode(input: Uint8Array): string }
    }
  ).TextDecoder
  return Decoder !== undefined ? new Decoder().decode(bytes) : String.fromCharCode(...bytes)
}

export function createHookBus(options: HookBusOptions): HookBus {
  let configs = [...options.configs]
  const { runner } = options
  const sanitize = (value: string): string => String(redact(value, options.redactOptions ?? {}))

  const runMatching = async (
    event: HookEvent,
    context: HookContext,
    signal: AbortSignalLike,
  ): Promise<{ notes: string[]; denial?: string }> => {
    const notes: string[] = []
    for (const config of configs) {
      if (!hookMatches(config, event, context)) continue
      if (context.unattended === true && config.allowUnattended !== true) continue
      if ((context.depth ?? 0) > 0) continue
      let result: HookRunResult
      try {
        result = await runner({ config, event, context, signal })
      } catch (error) {
        result = {
          ok: false,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
          durationMs: 0,
        }
      }
      if (result.skipped === true) continue
      if (result.ok === false || (result.exitCode !== undefined && result.exitCode !== 0)) {
        const reason = sanitize(result.stderr || result.stdout || `Hook failed (${config.event}).`)
        notes.push(`${config.event}: ${reason}`)
        if (event === 'beforeToolCall') return { notes, denial: reason }
        continue
      }
      const decision = parseDecision(result.stdout)
      if (decision.action === 'allow') continue
      if (decision.action === 'deny' && event === 'beforeToolCall') {
        const reason = sanitize(decision.reason ?? 'Hook denied this tool call.')
        notes.push(`${config.event}: ${reason}`)
        return { notes, denial: reason }
      }
      const summary = sanitize(result.stderr || result.stdout || config.command).trim()
      if (summary !== '') notes.push(`${config.event}: ${summary}`)
    }
    return { notes }
  }

  return {
    configs: () => configs,
    setConfigs(next) {
      configs = [...next]
    },
    async beforeToolCall(context, signal) {
      const { notes, denial } = await runMatching('beforeToolCall', context, signal)
      return denial === undefined
        ? { action: 'allow', notes }
        : { action: 'deny', reason: denial, notes }
    },
    async afterToolCall(context, signal) {
      return { notes: (await runMatching('afterToolCall', context, signal)).notes }
    },
    async beforeTurn(context, signal) {
      return { notes: (await runMatching('beforeTurn', context, signal)).notes }
    },
    async afterTurn(context, signal) {
      return { notes: (await runMatching('afterTurn', context, signal)).notes }
    },
  }
}
