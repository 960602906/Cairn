/**
 * 自动记忆提取的纯逻辑（M10-02，ADR-0062 §5.2）。
 *
 * 只做「给模型什么提示词」与「怎么解析、过滤、去重」：真正的模型调用在
 * `apps/desktop/src/main/services/memory-extract-service.ts`，落库仍走记忆服务与 propose/auto 闸门。
 *
 * 过滤在解析阶段完成，任何一条命中下列规则就整条丢弃：
 * - 密钥、令牌、凭据（`containsSecret`，与日志脱敏同一套规则）；
 * - 敏感个人属性（邮箱、手机号、证件号、银行卡号）；除非用户显式允许；
 * - 与已有记忆近重复的内容，避免每轮刷出同一张卡片。
 * 每次最多返回 3 条；范围不在 Agent 允许范围内时退到允许的最窄范围。
 */
import { MEMORY_CONTENT_MAX, type MemoryScope } from '@cairn/protocol'
import { extractJsonValue } from './json-extract.js'
import { containsSecret } from './redact.js'

/** 每轮最多提议的条数（ADR-0062）。 */
export const MEMORY_EXTRACT_MAX_ITEMS = 3

/**
 * 提取器系统提示词。首行标记语也被端到端测试的 mock 用来识别这次请求。
 */
export const MEMORY_EXTRACT_SYSTEM_PROMPT = [
  'You extract durable memory from a coding session.',
  'Return only a JSON array of at most 3 items, each shaped as {"scope":"project|global","content":"..."}.',
  'Only extract cross-session durable knowledge: project conventions, constraints, architecture decisions, or user-wide preferences.',
  'Do not record transient session-only context, one-off task details, assistant guesses, plans, transient command output, or unconfirmed facts.',
  'If Known memory already covers an item, skip it unless the user contradicted or updated it — in that case, output the corrected version so it can replace the old note.',
  'Never include API keys, tokens, passwords, credentials, ID numbers, phone numbers or email addresses.',
  'Choose project when tied to this repository or project, or global for user-wide preferences.',
  'Write each note in the user language as one short self-contained sentence.',
  'Good example: {"scope":"project","content":"Run tests with pnpm test:unit, not npm test."}',
  'Bad example: {"scope":"project","content":"Checked src/foo.ts and saw 2 errors."} (transient observation, not a durable rule).',
  'If nothing durable was stated, return []. Output JSON only.',
].join('\n')

const SENSITIVE_ALLOWANCE =
  'The user allowed sensitive personal attributes to be remembered; record them only when they are durable preferences, and still never include secrets or credentials.'

export interface ExistingMemory {
  readonly scope: MemoryScope
  readonly content: string
  readonly memoryId?: string
}

export interface MemoryExtractRequestInput {
  readonly userText: string
  readonly assistantText: string
  readonly existing?: readonly ExistingMemory[]
}

export interface MemoryExtractCandidate {
  readonly scope: MemoryScope
  readonly content: string
  /** 近重复时作为更正提议，取代这条已有记忆。 */
  readonly correctsMemoryId?: string
}

export interface ParseMemoryExtractOptions {
  /** 用户在设置里打开「允许敏感个人属性」；默认关闭。 */
  readonly allowSensitive?: boolean
  /** Agent 可以写入的范围；省略时三个范围都允许。空数组表示不能写。 */
  readonly scopes?: readonly MemoryScope[]
  /** 已存在（active 或 proposed）的记忆，用于跳过近重复。 */
  readonly existing?: readonly ExistingMemory[]
  /** 本进程已知的真实密钥原文。 */
  readonly knownSecrets?: readonly string[]
  /** 单次最多返回多少条；默认 3。 */
  readonly max?: number
}

const SCOPE_ORDER: readonly MemoryScope[] = ['session', 'project', 'global']

/** 送给提取模型的这一轮对话与已有记忆。 */
export function memoryExtractRequest(input: MemoryExtractRequestInput): string {
  const existing = (input.existing ?? [])
    .slice(-20)
    .map((item) => `- [${item.scope}] ${clip(item.content)}`)
  return [
    `User:\n${clip(input.userText)}`,
    `Assistant:\n${clip(input.assistantText)}`,
    existing.length > 0 ? `Known memory:\n${existing.join('\n')}` : 'Known memory:\n(none)',
  ].join('\n\n')
}

/** 提取器可用的系统提示词；允许敏感属性时追加一句说明。 */
export function memoryExtractSystemPrompt(allowSensitive = false): string {
  return allowSensitive
    ? `${MEMORY_EXTRACT_SYSTEM_PROMPT}\n${SENSITIVE_ALLOWANCE}`
    : MEMORY_EXTRACT_SYSTEM_PROMPT
}

/** 解析模型输出并按规则过滤；解析失败或没有可用条目时返回空数组。 */
export function parseMemoryExtract(
  text: string,
  options: ParseMemoryExtractOptions = {},
): MemoryExtractCandidate[] {
  const allowed = options.scopes ?? SCOPE_ORDER
  if (allowed.length === 0) return []
  const max = Math.max(
    0,
    Math.min(options.max ?? MEMORY_EXTRACT_MAX_ITEMS, MEMORY_EXTRACT_MAX_ITEMS),
  )
  const raw = extractJsonValue(text)
  const items = itemsOf(raw)
  const existing = options.existing ?? []
  const accepted: MemoryExtractCandidate[] = []
  for (const item of items) {
    if (accepted.length >= max) break
    if (typeof item !== 'object' || item === null) continue
    const record = item as { scope?: unknown; content?: unknown }
    if (typeof record.content !== 'string') continue
    const content = normalizeContent(record.content)
    if (content === '' || content.length > MEMORY_CONTENT_MAX) continue
    // 密钥一律丢弃，与用户是否允许敏感属性无关。
    if (containsSecret(content, options.knownSecrets)) continue
    if (options.allowSensitive !== true && containsSensitivePersonalData(content)) continue
    const scope = narrowestScope(record.scope, allowed)
    const duplicate = existing.find((entry) => isNearDuplicate(entry.content, content))
    if (duplicate !== undefined && duplicate.memoryId !== undefined) {
      if (contentKey(content) === contentKey(duplicate.content)) continue
      const candidate = { scope, content, correctsMemoryId: duplicate.memoryId }
      if (accepted.some((entry) => isNearDuplicate(entry.content, content))) continue
      accepted.push(candidate)
      continue
    }
    const candidate = { scope, content }
    if (existing.some((entry) => isNearDuplicate(entry.content, content))) continue
    if (accepted.some((entry) => isNearDuplicate(entry.content, content))) continue
    accepted.push(candidate)
  }
  return accepted
}

/** 模型可能直接给数组，也可能包一层 `{ memories: [...] }` 或单个对象。 */
function itemsOf(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (typeof raw !== 'object' || raw === null) return []
  const record = raw as { memories?: unknown; items?: unknown; scope?: unknown; content?: unknown }
  if (Array.isArray(record.memories)) return record.memories
  if (Array.isArray(record.items)) return record.items
  if (typeof record.content === 'string') return [record]
  return []
}

function narrowestScope(value: unknown, allowed: readonly MemoryScope[]): MemoryScope {
  if (typeof value === 'string' && (SCOPE_ORDER as readonly string[]).includes(value)) {
    const scope = value as MemoryScope
    if (allowed.includes(scope)) return scope
  }
  // 范围缺失、拼错或不被允许时，选允许范围内最窄的一层（调用方保证 allowed 非空）。
  return SCOPE_ORDER.find((scope) => allowed.includes(scope))!
}

/** 折叠空白后的正文；与存储和注入的去重规则一致。 */
function normalizeContent(content: string): string {
  return content.trim().replace(/\s+/g, ' ')
}

/** 去掉标点与大小写差异，用于近重复判断与拒绝墓碑。 */
export function memoryContentFingerprint(content: string): string {
  return normalizeContent(content)
    .toLocaleLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

function contentKey(content: string): string {
  return memoryContentFingerprint(content)
}

/**
 * 两条记忆是否近重复：完全相同、短内容被另一条包含，或字符二元组重合度 ≥ 0.8。
 * 用于跳过模型每轮重复提取的同一约定。
 */
export function isNearDuplicate(left: string, right: string): boolean {
  const a = contentKey(left)
  const b = contentKey(right)
  if (a === '' || b === '') return false
  if (a === b) return true
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  if (shorter.length >= 6 && longer.includes(shorter)) return true
  if (a.length < 8 || b.length < 8) return false
  return bigramSimilarity(a, b) >= 0.7
}

function bigramSimilarity(a: string, b: string): number {
  const grams = (text: string): Set<string> => {
    const set = new Set<string>()
    for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2))
    return set
  }
  const left = grams(a)
  const right = grams(b)
  let shared = 0
  for (const gram of left) if (right.has(gram)) shared += 1
  return shared / (left.size + right.size - shared)
}

/**
 * 敏感个人属性：邮箱、中国大陆手机号、18 位身份证号、带分隔符的银行卡号、`+` 开头的国际号码。
 * 默认不写入记忆；用户在设置里打开「允许敏感个人属性」后才放行。
 */
const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /(?<!\d)1[3-9]\d{9}(?!\d)/,
  /(?<!\d)\d{17}[\dXx](?!\d)/,
  /(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/,
  /\+\d{1,3}(?:[ -]?\d){6,14}(?!\d)/,
]

export function containsSensitivePersonalData(text: string): boolean {
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text))
}

function clip(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > 2_000 ? `${trimmed.slice(0, 2_000)}…` : trimmed
}
