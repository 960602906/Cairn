/**
 * 从模型回复里抽出 JSON：支持整段 JSON、夹在说明文字中的 ```json 围栏，
 * 以及前置/后置自然语言后的平衡 `{…}` / `[…]` 片段。
 */

/** 取出文本里第一段完整、可 JSON.parse 的对象或数组。 */
export function extractBalancedJson(text: string): unknown | undefined {
  const start = text.search(/[{[]/)
  if (start < 0) return undefined
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escape = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escape) escape = false
      else if (ch === '\\') escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1))
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}

/** 收集正文里所有 fenced ``` / ```json 代码块内容（按出现顺序）。 */
export function extractFencedBlocks(text: string): string[] {
  const blocks: string[] = []
  const re = /```(?:json)?\s*([\s\S]*?)\s*```/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const body = match[1]?.trim()
    if (body) blocks.push(body)
  }
  return blocks
}

/**
 * 从可能夹杂说明文字的回复中解析 JSON。
 * 优先整段 parse → 各围栏块 → 平衡括号抢救。
 */
export function extractJsonValue(text: string): unknown | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    // 继续尝试围栏与平衡片段。
  }
  for (const block of extractFencedBlocks(trimmed)) {
    try {
      return JSON.parse(block)
    } catch {
      const salvaged = extractBalancedJson(block)
      if (salvaged !== undefined) return salvaged
    }
  }
  return extractBalancedJson(trimmed)
}

const STRUCTURED_KEY_RE = /"(?:status|summary|output|verdict|findings|issues|gradedFindings)"\s*:/

/**
 * 判断文本是否（正在）输出结构化信封 / 审查 JSON。
 * 用于流式阶段折叠原始 JSON 墙；闭合后由 `extractJsonValue` 正式解析。
 */
export function looksLikeStructuredJson(text: string): boolean {
  const trimmed = text.trimStart()
  if (trimmed === '') return false
  if (/^```(?:json)?\b/i.test(trimmed)) {
    const body = trimmed.replace(/^```(?:json)?\s*/i, '')
    if (body.trimStart() === '' || body.trimStart().startsWith('{')) return true
    return STRUCTURED_KEY_RE.test(body)
  }
  if (trimmed.startsWith('{')) {
    if (/^\{[\s\n]*$/.test(trimmed) || /^\{[\s\n]*"/.test(trimmed)) return true
    return STRUCTURED_KEY_RE.test(trimmed)
  }
  // 前置说明后出现结构化对象
  const brace = trimmed.search(/[{]/)
  if (brace < 0) return false
  return STRUCTURED_KEY_RE.test(trimmed.slice(brace))
}

/** 从未闭合 / 残缺 JSON 里窥探字符串字段（如 summary），供流式占位与抢救使用。 */
export function peekJsonStringField(text: string, field: string): string | undefined {
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`"${escaped}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`)
  const match = re.exec(text)
  if (!match?.[1]) return undefined
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    const normalized = match[1].replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
    try {
      return JSON.parse(`"${normalized}"`) as string
    } catch {
      return match[1]
    }
  }
}

export interface SalvagedEnvelope {
  readonly status?: string
  readonly summary: string
  readonly output?: unknown
  readonly question?: string
}

function stripOuterFence(trimmed: string): string {
  if (!/^```(?:json)?\b/i.test(trimmed)) return trimmed
  return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
}

function extractRawOutputSlice(body: string): unknown | undefined {
  const match = /"output"\s*:\s*/.exec(body)
  if (!match) return undefined
  let rest = body.slice(match.index + match[0].length).trim()
  if (rest === '' || /^null(?:\s*[,}]|\s*$)/.test(rest)) return undefined
  const parsed = extractBalancedJson(rest)
  if (parsed !== undefined) return coerceMaybeJsonString(parsed)
  if (rest.endsWith('}')) rest = rest.slice(0, -1).trimEnd()
  return rest === '' ? undefined : rest
}

/**
 * 当模型输出的结构化 JSON 信封因截断或局部未转义引号导致 `JSON.parse` 失败时，
 * 抢救出可读的 `summary` 与可选 `status`/`question`/`output`，避免界面退化成整墙原始 JSON。
 */
export function salvageStructuredEnvelope(text: string): SalvagedEnvelope | undefined {
  if (!looksLikeStructuredJson(text)) return undefined
  const body = stripOuterFence(text.trim())
  if (!/"(?:status|output|verdict|findings|issues|gradedFindings)"\s*:/.test(body)) {
    return undefined
  }
  const rawSummary = peekJsonStringField(body, 'summary') ?? peekJsonStringField(body, 'feedback')
  const summary = rawSummary?.trim()
  if (summary === undefined || summary === '') return undefined
  const status = peekJsonStringField(body, 'status')?.trim()
  const question = peekJsonStringField(body, 'question')
  const output = extractRawOutputSlice(body)
  return {
    ...(status !== undefined && status !== '' ? { status } : {}),
    summary,
    ...(output !== undefined ? { output } : {}),
    ...(question !== undefined ? { question } : {}),
  }
}

/**
 * 去掉可选字段上的 JSON `null`（模型常写 `"question":null`），避免 Zod `.optional()` 拒收整封。
 */
export function coerceJsonNullFields(
  value: unknown,
  keys: readonly string[] = ['question', 'status'],
): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const record = value as Record<string, unknown>
  let changed = false
  const next: Record<string, unknown> = { ...record }
  for (const key of keys) {
    if (next[key] === null) {
      delete next[key]
      changed = true
    }
  }
  return changed ? next : value
}

/**
 * 模型常把 `output` 再 JSON.stringify 成字符串。若是对象/数组字面量则解析回来，否则原样返回。
 */
export function coerceMaybeJsonString(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return value
  try {
    return JSON.parse(trimmed)
  } catch {
    return extractJsonValue(trimmed) ?? value
  }
}

/** 对信封记录做 null 清理，并把字符串化的 `output`（及可选字段）还原成对象。 */
export function coerceEnvelopeRecord(value: unknown): unknown {
  const withoutNulls = coerceJsonNullFields(value)
  if (typeof withoutNulls !== 'object' || withoutNulls === null || Array.isArray(withoutNulls)) {
    return withoutNulls
  }
  const record = { ...(withoutNulls as Record<string, unknown>) }
  let changed = false
  for (const key of ['output', 'result', 'data'] as const) {
    if (!(key in record)) continue
    const coerced = coerceMaybeJsonString(record[key])
    if (coerced !== record[key]) {
      record[key] = coerced
      changed = true
    }
  }
  return changed ? record : withoutNulls
}
