/**
 * 用户生命周期 Hooks（ADR-0069，M13-04 + M14 H-01）：配置解析、匹配、判定与脱敏的纯逻辑。
 *
 * 本模块不执行 Shell；实际执行由主进程/宿主注入 `HookRunner`（受 SandboxRunner / 超时 / AbortSignal 约束）。
 * 权限引擎的判定始终优先：Hook 只能在权限与审批之后进一步拒绝，不能把 deny/ask 变成 allow。
 */
import {
  DEFAULT_STOP_HOOK_MAX_BLOCKS,
  HOOK_EVENTS,
  HookConfigSchema,
  MAX_STOP_HOOK_BLOCKS,
  type HookConfig,
  type HookDecision,
  type HookEvent,
  type HookMatcher,
  type HookMatcherObject,
  type HookScope,
  type HookSource,
  type HookTrustStatus,
} from '@cairn/protocol'
import type { AbortSignalLike } from './runtime.js'
import { redact, type RedactOptions } from './redact.js'

export { DEFAULT_STOP_HOOK_MAX_BLOCKS, HOOK_EVENTS, HookConfigSchema, MAX_STOP_HOOK_BLOCKS }
export type {
  HookConfig,
  HookDecision,
  HookEvent,
  HookMatcher,
  HookMatcherObject,
  HookScope,
  HookSource,
  HookTrustStatus,
}

const EVENT_ALIASES: Readonly<Record<string, HookEvent>> = {
  beforeToolCall: 'beforeToolCall',
  afterToolCall: 'afterToolCall',
  beforeTurn: 'beforeTurn',
  afterTurn: 'afterTurn',
  stop: 'stop',
  sessionStart: 'sessionStart',
  PreToolUse: 'beforeToolCall',
  PostToolUse: 'afterToolCall',
  Stop: 'stop',
  SessionStart: 'sessionStart',
}

function normalizeEventName(raw: unknown): HookEvent | undefined {
  return typeof raw === 'string' ? EVENT_ALIASES[raw] : undefined
}

function parseEntry(entry: unknown, fallbackEvent?: HookEvent): HookConfig | undefined {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return undefined
  const record = entry as Record<string, unknown>
  const normalizedEvent = normalizeEventName(record.event) ?? fallbackEvent
  if (normalizedEvent === undefined) return undefined
  const result = HookConfigSchema.safeParse({ ...record, event: normalizedEvent })
  return result.success ? result.data : undefined
}

/**
 * 解析全局 / 项目 `hooks.json`：
 * - 数组格式：`[{ event, command, ... }]`
 * - 包装数组：`{ version?: 1, hooks: [...] }`
 * - 按事件分组映射：`{ version?: 1, hooks: { PreToolUse: [...], Stop: [...] } }`
 *
 * 未知 `version`（非 `1`）整份拒绝；其余非法条目跳过，不影响有效条目。
 */
export function parseHookConfigs(text: string | undefined): HookConfig[] {
  if (text === undefined || text.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  if (Array.isArray(parsed)) {
    return parsed.flatMap((entry) => {
      const item = parseEntry(entry)
      return item === undefined ? [] : [item]
    })
  }
  if (parsed === null || typeof parsed !== 'object') return []
  const root = parsed as { version?: unknown; hooks?: unknown }
  if (root.version !== undefined && root.version !== 1) return []
  if (Array.isArray(root.hooks)) {
    return root.hooks.flatMap((entry) => {
      const item = parseEntry(entry)
      return item === undefined ? [] : [item]
    })
  }
  if (root.hooks !== null && typeof root.hooks === 'object') {
    const out: HookConfig[] = []
    for (const [key, list] of Object.entries(root.hooks as Record<string, unknown>)) {
      const event = normalizeEventName(key)
      if (event === undefined || !Array.isArray(list)) continue
      for (const entry of list) {
        const item = parseEntry(entry, event)
        if (item !== undefined) out.push(item)
      }
    }
    return out
  }
  return []
}

export interface HookContext {
  readonly sessionId: string
  readonly workspacePath: string
  readonly turnId?: string
  readonly toolCallId?: string
  readonly toolName?: string
  readonly filePath?: string
  readonly commandText?: string
  readonly isChildRun?: boolean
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

export interface HookStopGate {
  readonly action: 'allow' | 'block'
  readonly reason?: string
  readonly maxBlocksPerTurn: number
  readonly notes: readonly string[]
}

export interface HookNotes {
  readonly notes: readonly string[]
}

export interface HookLifecycleStarted {
  readonly kind: 'started'
  readonly hookExecutionId: string
  readonly hookId: string
  readonly eventName: HookEvent
  readonly scope: HookScope
  readonly toolCallId?: string
  readonly toolName?: string
}

export interface HookLifecycleFinished {
  readonly kind: 'finished'
  readonly hookExecutionId: string
  readonly hookId: string
  readonly eventName: HookEvent
  readonly scope: HookScope
  readonly decision: HookDecision
  readonly durationMs: number
  readonly exitCode?: number
  readonly reasonSummary?: string
  readonly toolCallId?: string
  readonly toolName?: string
}

export type HookLifecycleEvent = HookLifecycleStarted | HookLifecycleFinished

export interface HookBus {
  configs(): readonly HookConfig[]
  /** 运行中替换配置（设置页或管理写操作之后由宿主刷新）。 */
  setConfigs(configs: readonly HookConfig[]): void
  beforeToolCall(context: HookContext, signal: AbortSignalLike): Promise<HookGate>
  afterToolCall(context: HookContext, signal: AbortSignalLike): Promise<HookNotes>
  beforeTurn(context: HookContext, signal: AbortSignalLike): Promise<HookNotes>
  afterTurn(context: HookContext, signal: AbortSignalLike): Promise<HookNotes>
  stop(context: HookContext, signal: AbortSignalLike): Promise<HookStopGate>
  sessionStart(context: HookContext, signal: AbortSignalLike): Promise<HookNotes>
}

function normalizePosixPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '')
}

function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`).test(value)
}

function matchObject(matcher: HookMatcherObject, context: HookContext): boolean {
  if (matcher.tool !== undefined && matcher.tool.length > 0) {
    if (context.toolName === undefined) return false
    if (!matcher.tool.some((pattern) => globMatch(pattern.trim(), context.toolName!))) return false
  }
  if (matcher.path !== undefined && matcher.path.length > 0) {
    if (context.filePath === undefined) return false
    const normalized = normalizePosixPath(context.filePath)
    if (
      !matcher.path.some((pattern) => globMatch(normalizePosixPath(pattern.trim()), normalized))
    ) {
      return false
    }
  }
  if (matcher.command !== undefined && matcher.command.length > 0) {
    if (context.commandText === undefined) return false
    if (!matcher.command.some((pattern) => globMatch(pattern.trim(), context.commandText!))) {
      return false
    }
  }
  return true
}

/** matcher：工具名精确匹配、文件路径 glob（`a|b` 任一命中）或结构化 `{ tool, path, command }`。 */
export function hookMatches(config: HookConfig, event: HookEvent, context: HookContext): boolean {
  if (config.enabled === false || config.event !== event) return false
  if (event === 'stop' && context.isChildRun === true && config.applyToChildRuns !== true) {
    return false
  }
  const matcher = config.matcher
  if (matcher === undefined) return true
  if (typeof matcher === 'string') {
    const trimmed = matcher.trim()
    if (trimmed === '') return true
    if (
      event === 'beforeTurn' ||
      event === 'afterTurn' ||
      event === 'stop' ||
      event === 'sessionStart'
    ) {
      return false
    }
    const targets = [
      context.toolName,
      context.filePath === undefined ? undefined : normalizePosixPath(context.filePath),
    ].filter((value): value is string => value !== undefined)
    return trimmed
      .split('|')
      .some((token) =>
        targets.some((target) => globMatch(normalizePosixPath(token.trim()), target)),
      )
  }
  if (
    event === 'beforeTurn' ||
    event === 'afterTurn' ||
    event === 'stop' ||
    event === 'sessionStart'
  ) {
    return false
  }
  return matchObject(matcher, context)
}

interface ParsedHookDecision {
  readonly action?: 'allow' | 'deny'
  readonly reason?: string
  readonly additionalContext?: string
}

function parseDecision(stdout: string): ParsedHookDecision {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed: unknown = JSON.parse(lines[index]!)
      if (parsed === null || typeof parsed !== 'object') continue
      const record = parsed as {
        action?: unknown
        decision?: unknown
        reason?: unknown
        additionalContext?: unknown
      }
      const rawDecision = record.action ?? record.decision
      const action =
        rawDecision === 'allow'
          ? 'allow'
          : rawDecision === 'deny' || rawDecision === 'block'
            ? 'deny'
            : undefined
      const reason = typeof record.reason === 'string' ? record.reason : undefined
      const additionalContext =
        typeof record.additionalContext === 'string' ? record.additionalContext : undefined
      return {
        ...(action === undefined ? {} : { action }),
        ...(reason === undefined ? {} : { reason }),
        ...(additionalContext === undefined ? {} : { additionalContext }),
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
  readonly onEvent?: (event: HookLifecycleEvent) => void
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

function truncateReason(value: string, max = 4_096): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

export function createHookBus(options: HookBusOptions): HookBus {
  let configs = [...options.configs]
  const { runner, onEvent } = options
  const sanitize = (value: string): string => String(redact(value, options.redactOptions ?? {}))
  let execCounter = 0

  const runMatching = async (
    event: HookEvent,
    context: HookContext,
    signal: AbortSignalLike,
  ): Promise<{ notes: string[]; denial?: string; maxBlocksPerTurn?: number }> => {
    const notes: string[] = []
    for (let index = 0; index < configs.length; index += 1) {
      const config = configs[index]!
      if (!hookMatches(config, event, context)) continue
      if (context.unattended === true && config.allowUnattended !== true) continue
      if ((context.depth ?? 0) > 0) continue

      const hookExecutionId = `hook-${++execCounter}`
      const hookId = config.id ?? `${event}#${index + 1}`
      const scope: HookScope = config.scope ?? 'global'
      onEvent?.({
        kind: 'started',
        hookExecutionId,
        hookId,
        eventName: event,
        scope,
        ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
        ...(context.toolName === undefined ? {} : { toolName: context.toolName }),
      })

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

      const emitFinished = (decision: HookDecision, reasonSummary?: string) => {
        onEvent?.({
          kind: 'finished',
          hookExecutionId,
          hookId,
          eventName: event,
          scope,
          decision,
          durationMs: result.durationMs,
          ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
          ...(reasonSummary === undefined ? {} : { reasonSummary: truncateReason(reasonSummary) }),
          ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
          ...(context.toolName === undefined ? {} : { toolName: context.toolName }),
        })
      }

      if (result.skipped === true) {
        emitFinished('skipped', result.reason)
        continue
      }

      // 退出码 2：确定性业务阻断（对 beforeToolCall 与 stop 生效）
      if (result.exitCode === 2) {
        const defaultMsg =
          event === 'beforeToolCall' || event === 'stop'
            ? `Hook blocked (${config.event}).`
            : `Hook failed (${config.event}).`
        const reason = sanitize(result.stderr || result.stdout || defaultMsg)
        notes.push(`${config.event}: ${reason}`)
        emitFinished('block', reason)
        if (event === 'beforeToolCall' || event === 'stop') {
          return {
            notes,
            denial: reason,
            maxBlocksPerTurn: Math.min(
              config.maxBlocksPerTurn ?? DEFAULT_STOP_HOOK_MAX_BLOCKS,
              MAX_STOP_HOOK_BLOCKS,
            ),
          }
        }
        continue
      }

      // 其他非 0 或执行异常
      if (result.ok === false || (result.exitCode !== undefined && result.exitCode !== 0)) {
        const reason = sanitize(result.stderr || result.stdout || `Hook failed (${config.event}).`)
        notes.push(`${config.event}: ${reason}`)
        const shouldBlock =
          event === 'beforeToolCall'
            ? config.onError !== 'continue'
            : event === 'stop'
              ? config.onError === 'block'
              : false
        emitFinished(shouldBlock ? 'block' : 'error', reason)
        if (shouldBlock) {
          return {
            notes,
            denial: reason,
            maxBlocksPerTurn: Math.min(
              config.maxBlocksPerTurn ?? DEFAULT_STOP_HOOK_MAX_BLOCKS,
              MAX_STOP_HOOK_BLOCKS,
            ),
          }
        }
        continue
      }

      const decision = parseDecision(result.stdout)
      if (decision.action === 'allow') {
        if (decision.additionalContext !== undefined && decision.additionalContext.trim() !== '') {
          const ctxNote = sanitize(decision.additionalContext).trim()
          notes.push(`${config.event}: ${ctxNote}`)
          emitFinished('allow', ctxNote)
        } else {
          emitFinished('allow')
        }
        continue
      }
      if (decision.action === 'deny' && (event === 'beforeToolCall' || event === 'stop')) {
        const reason = sanitize(decision.reason ?? 'Hook denied this tool call.')
        notes.push(`${config.event}: ${reason}`)
        emitFinished('block', reason)
        return {
          notes,
          denial: reason,
          maxBlocksPerTurn: Math.min(
            config.maxBlocksPerTurn ?? DEFAULT_STOP_HOOK_MAX_BLOCKS,
            MAX_STOP_HOOK_BLOCKS,
          ),
        }
      }
      const summary = sanitize(
        decision.additionalContext ?? (result.stderr || result.stdout || config.command),
      ).trim()
      if (summary !== '') notes.push(`${config.event}: ${summary}`)
      emitFinished('allow', summary === '' ? undefined : summary)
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
    async stop(context, signal) {
      const { notes, denial, maxBlocksPerTurn } = await runMatching('stop', context, signal)
      return denial === undefined
        ? { action: 'allow', maxBlocksPerTurn: DEFAULT_STOP_HOOK_MAX_BLOCKS, notes }
        : {
            action: 'block',
            reason: denial,
            maxBlocksPerTurn: maxBlocksPerTurn ?? DEFAULT_STOP_HOOK_MAX_BLOCKS,
            notes,
          }
    },
    async sessionStart(context, signal) {
      return { notes: (await runMatching('sessionStart', context, signal)).notes }
    },
  }
}
