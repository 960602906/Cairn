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
