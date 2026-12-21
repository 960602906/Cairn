/**
 * hooks.json 的读写与稳定条目定位（设置页与 Agent 管理共用）。
 *
 * 保留文件的数组 / `{ hooks: [...] }` 外层结构与其它顶层字段；非法条目原样保留，只读解析时标为 skipped。
 */
import { HookConfigSchema, type HookConfig } from '@cairn/protocol'

export type HookFileShape = 'array' | 'object'

export interface HookFileSkippedEntry {
  /** 在文件数组中的 1-based 序号（含合法与非法条目）。 */
  readonly index: number
  readonly reason: string
  /** 原始 JSON 值，写入时原样保留。 */
  readonly raw: unknown
}

export interface HookFileParsedEntry {
  readonly index: number
  readonly config: HookConfig
  readonly raw: unknown
}

export type HookFileEntry =
  | {
      readonly kind: 'valid'
      readonly index: number
      readonly config: HookConfig
      readonly raw: unknown
    }
  | {
      readonly kind: 'skipped'
      readonly index: number
      readonly reason: string
      readonly raw: unknown
    }

export interface HookFileDocument {
  readonly shape: HookFileShape
  /** 当 shape 为 object 时，除 `hooks` 外需要保留的顶层字段。 */
  readonly extraTopLevel?: Readonly<Record<string, unknown>>
  readonly entries: readonly HookFileEntry[]
}

export type HookScope = 'global' | 'project'

export function formatHookId(scope: HookScope, index: number): string {
  return `${scope}:${index}`
}

export function parseHookId(hookId: string): { scope: HookScope; index: number } | undefined {
  const match = /^(global|project):(\d+)$/.exec(hookId.trim())
  if (match === null) return undefined
  const index = Number(match[2])
  if (!Number.isInteger(index) || index < 1) return undefined
  return { scope: match[1] as HookScope, index }
}

function describeHookValidationError(entry: unknown): string {
  const result = HookConfigSchema.safeParse(entry)
  if (result.success) return ''
  const issues = result.error.issues
  const missingCommand = issues.some(
    (issue) => issue.path.length === 1 && issue.path[0] === 'command',
  )
  if (missingCommand) return 'missing command'
  const eventIssue = issues.find((issue) => issue.path[0] === 'event')
  if (eventIssue) return `invalid event (${String(eventIssue.message)})`
  return issues[0]?.message ?? 'invalid hook entry'
}

function entryFromRaw(index: number, raw: unknown): HookFileEntry {
  const parsed = HookConfigSchema.safeParse(raw)
  if (parsed.success) {
    return { kind: 'valid', index, config: parsed.data, raw }
  }
  return { kind: 'skipped', index, reason: describeHookValidationError(raw), raw }
}

/** 解析 hooks.json 文本；无法解析为 JSON 时返回 undefined。 */
export function parseHookFileDocument(text: string | undefined): HookFileDocument | undefined {
  if (text === undefined || text.trim() === '') {
    return { shape: 'array', entries: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (Array.isArray(parsed)) {
    return {
      shape: 'array',
      entries: parsed.map((raw, offset) => entryFromRaw(offset + 1, raw)),
    }
  }
  if (typeof parsed === 'object' && parsed !== null) {
    const hooks = (parsed as { hooks?: unknown }).hooks
    const entries = Array.isArray(hooks)
      ? hooks.map((raw, offset) => entryFromRaw(offset + 1, raw))
      : []
    const extraTopLevel: Record<string, unknown> = { ...(parsed as Record<string, unknown>) }
    delete extraTopLevel.hooks
    return {
      shape: 'object',
      ...(Object.keys(extraTopLevel).length > 0 ? { extraTopLevel } : {}),
      entries,
    }
  }
  return undefined
}

export function hookConfigsFromDocument(document: HookFileDocument): HookConfig[] {
  return document.entries.flatMap((entry) => (entry.kind === 'valid' ? [entry.config] : []))
}

function rawEntries(document: HookFileDocument): unknown[] {
  return document.entries.map((entry) => entry.raw)
}

function serializeDocument(document: HookFileDocument): string {
  const items = rawEntries(document)
  if (document.shape === 'array') {
    return `${JSON.stringify(items, null, 2)}\n`
  }
  const payload: Record<string, unknown> = {
    ...(document.extraTopLevel ?? {}),
    hooks: items,
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

export function setHookEnabledInDocument(
  document: HookFileDocument,
  index: number,
  enabled: boolean,
): HookFileDocument | undefined {
  const entry = document.entries.find((item) => item.index === index)
  if (entry === undefined || entry.kind !== 'valid') return undefined
  const nextRaw =
    typeof entry.raw === 'object' && entry.raw !== null && !Array.isArray(entry.raw)
      ? { ...(entry.raw as Record<string, unknown>), enabled }
      : { ...entry.config, enabled }
  return replaceEntry(document, index, nextRaw)
}

export function addHookToDocument(
  document: HookFileDocument,
  config: HookConfig,
): HookFileDocument {
  const index = document.entries.length + 1
  const entry = entryFromRaw(index, config)
  return {
    ...document,
    entries: [...document.entries, entry],
  }
}

export function updateHookInDocument(
  document: HookFileDocument,
  index: number,
  patch: Partial<HookConfig>,
): HookFileDocument | undefined {
  const entry = document.entries.find((item) => item.index === index)
  if (entry === undefined || entry.kind !== 'valid') return undefined
  const merged = { ...entry.config, ...patch }
  const validated = HookConfigSchema.safeParse(
    typeof entry.raw === 'object' && entry.raw !== null && !Array.isArray(entry.raw)
      ? { ...(entry.raw as Record<string, unknown>), ...patch }
      : merged,
  )
  if (!validated.success) return undefined
  return replaceEntry(document, index, validated.data)
}

export function deleteHookFromDocument(
  document: HookFileDocument,
  index: number,
): HookFileDocument | undefined {
  if (!document.entries.some((entry) => entry.index === index)) return undefined
  const remaining = document.entries.filter((entry) => entry.index !== index)
  return {
    ...document,
    entries: remaining.map((entry, offset) => ({
      ...entry,
      index: offset + 1,
      raw: entry.raw,
    })),
  }
}

function replaceEntry(document: HookFileDocument, index: number, raw: unknown): HookFileDocument {
  return {
    ...document,
    entries: document.entries.map((entry) =>
      entry.index === index ? entryFromRaw(index, raw) : entry,
    ),
  }
}

export function serializeHookFileDocument(document: HookFileDocument): string {
  return serializeDocument(document)
}

/** 用于校验 hookId 是否仍指向同一文件条目（对外部编辑敏感）。 */
export function stableHookEntryPayload(raw: unknown): string {
  return JSON.stringify(raw)
}
