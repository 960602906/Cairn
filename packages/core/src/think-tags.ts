/**
 * 从助手正文文本中分离 `<think>...</think>`、`<thought>...</thought>`、`<thinking>...</thinking>`、
 * `<reasoning>...</reasoning>`（含缺少开头标签、仅含闭合标签的情形）到推理（reasoning）内容中。
 *
 * - 只识别处于 Markdown 围栏代码块（``` / ~~~）与行内反引号（`...`）之外的标签，
 *   避免误伤“在讨论或代码示例中提到标签”的正文。
 * - 同时提供批量提取（`extractThinkContent`）与流式增量拆分（`ThinkStreamSplitter`）。
 */

const TAG_NAMES = ['think', 'thought', 'thinking', 'reasoning'] as const
const OPEN_TAGS = TAG_NAMES.map((name) => `<${name}>`)
const CLOSE_TAGS = TAG_NAMES.map((name) => `</${name}>`)
const ALL_TAGS = [...OPEN_TAGS, ...CLOSE_TAGS]
const ANY_THINK_TAG_RE = /<\/?(?:think|thought|thinking|reasoning)>/i

/** 快速判断文本中是否包含推理标签（用于避免无标签消息的额外解析开销）。 */
export const hasThinkTag = (text: string): boolean => ANY_THINK_TAG_RE.test(text)

/**
 * 追踪当前扫描位置是否处于 Markdown 代码块或行内反引号内。
 * 只在 `<think>` 之外用于避免误判正文里的代码/反引号示例。
 */
class CodeContext {
  #fenceMarker: '`' | '~' | undefined
  #fenceLen = 0
  #inlineLen = 0
  #pendingTicks = 0
  #lineStart = true
  #lineStr = ''
  #consecutiveNewlines = 0

  reset(): void {
    this.#fenceMarker = undefined
    this.#fenceLen = 0
    this.#inlineLen = 0
    this.#pendingTicks = 0
    this.#lineStart = true
    this.#lineStr = ''
    this.#consecutiveNewlines = 0
  }

  /** 判断当前字符 `ch`（非 `` ` ``、非换行）是否处于代码块或行内代码中。 */
  isInsideCodeBefore(ch: string): boolean {
    if (this.#fenceMarker !== undefined) return true
    if (this.#lineStart && /^[ ]{0,3}~{3,}/.test(this.#lineStr)) return true
    const effectiveInline = this.#effectiveInlineLen()
    if (effectiveInline > 0) return true
    // 刚输入 `` ` `` 后紧跟非反引号字符：pendingTicks 会开启行内代码，已在 effectiveInline 中体现
    void ch
    return false
  }

  advance(ch: string): void {
    if (ch === '\r') return
    if (ch === '\n') {
      if (this.#lineStr !== '') {
        this.#checkFenceLine(this.#lineStr)
        this.#lineStr = ''
      }
      this.#commitPendingTicks()
      this.#lineStart = true
      this.#consecutiveNewlines += 1
      if (this.#consecutiveNewlines >= 2) this.#inlineLen = 0
      return
    }

    this.#consecutiveNewlines = 0
    if (this.#lineStart) {
      this.#lineStr += ch
      if (!this.#couldStillBeFenceLine(this.#lineStr)) {
        this.#lineStart = false
        this.#lineStr = ''
      }
    }

    if (this.#fenceMarker === undefined) {
      if (ch === '`') {
        this.#pendingTicks += 1
      } else {
        this.#commitPendingTicks()
      }
    }
  }

  #effectiveInlineLen(): number {
    if (this.#pendingTicks === 0) return this.#inlineLen
    if (this.#inlineLen === 0) return this.#pendingTicks
    return this.#inlineLen === this.#pendingTicks ? 0 : this.#inlineLen
  }

  #commitPendingTicks(): void {
    if (this.#pendingTicks === 0) return
    this.#inlineLen = this.#effectiveInlineLen()
    this.#pendingTicks = 0
  }

  #couldStillBeFenceLine(line: string): boolean {
    if (line.length > 256) return false
    const spaces = line.match(/^[ ]*/)?.[0].length ?? 0
    if (spaces > 3) return false
    const rest = line.slice(spaces)
    if (rest.length === 0) return true
    const first = rest[0]!
    if (first !== '`' && first !== '~') return false
    if (this.#fenceMarker !== undefined) {
      if (first !== this.#fenceMarker) return false
      return /^(`+|~+)[ \t]*$/.test(rest)
    }
    return true
  }

  #checkFenceLine(line: string): void {
    if (this.#fenceMarker === undefined) {
      const m = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (!m) return
      const marker = m[1]![0] as '`' | '~'
      const info = m[2]!
      if (marker === '`' && info.includes('`')) return
      this.#fenceMarker = marker
      this.#fenceLen = m[1]!.length
      this.#inlineLen = 0
      this.#pendingTicks = 0
      return
    }
    const m = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
    if (!m) return
    if (m[1]![0] === this.#fenceMarker && m[1]!.length >= this.#fenceLen) {
      this.#fenceMarker = undefined
      this.#fenceLen = 0
      this.#inlineLen = 0
      this.#pendingTicks = 0
    }
  }
}

function matchTagAt(text: string, index: number, tag: string): boolean {
  if (index + tag.length > text.length) return false
  return text.slice(index, index + tag.length).toLowerCase() === tag
}

function matchAnyTagAt(text: string, index: number, tags: readonly string[]): number {
  for (let idx = 0; idx < tags.length; idx += 1) {
    if (matchTagAt(text, index, tags[idx]!)) return idx
  }
  return -1
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
}

export interface ExtractedThinkContent {
  readonly reasoning: string
  readonly text: string
}

/**
 * 从完整文本中提取推理标签（`<think>` / `<thought>` / `<thinking>` / `<reasoning>`）及无开头标签的孤立闭合标签前置思考内容。
 */
export function extractThinkContent(rawText: string): ExtractedThinkContent {
  if (!ANY_THINK_TAG_RE.test(rawText)) {
    return { reasoning: '', text: rawText }
  }

  const code = new CodeContext()
  const reasoningParts: string[] = []
  let keptText = ''
  let textStart = 0
  let activeCloseTag: string | undefined
  let thinkStart = 0
  let hasSeenThink = false
  let skipLeadingWs = false
  let i = 0

  const appendKept = (slice: string) => {
    if (slice === '') return
    if (skipLeadingWs) {
      let j = 0
      while (j < slice.length && isWhitespace(slice[j]!)) j += 1
      slice = slice.slice(j)
      if (slice === '') return
      skipLeadingWs = false
    }
    keptText += slice
  }

  while (i < rawText.length) {
    const ch = rawText[i]!
    if (activeCloseTag !== undefined) {
      if (ch === '<' && matchTagAt(rawText, i, activeCloseTag)) {
        const inner = rawText.slice(thinkStart, i).trim()
        if (inner !== '') reasoningParts.push(inner)
        i += activeCloseTag.length
        activeCloseTag = undefined
        textStart = i
        skipLeadingWs = keptText === '' || isWhitespace(keptText[keptText.length - 1]!)
        code.reset()
        continue
      }
      i += 1
      continue
    }

    if (ch === '<' && !code.isInsideCodeBefore(ch)) {
      const openIdx = matchAnyTagAt(rawText, i, OPEN_TAGS)
      if (openIdx !== -1) {
        appendKept(rawText.slice(textStart, i))
        if (keptText.trim() === '') keptText = ''
        hasSeenThink = true
        activeCloseTag = CLOSE_TAGS[openIdx]!
        i += OPEN_TAGS[openIdx]!.length
        thinkStart = i
        skipLeadingWs = false
        continue
      }
      const closeIdx = matchAnyTagAt(rawText, i, CLOSE_TAGS)
      if (closeIdx !== -1) {
        const before = rawText.slice(textStart, i)
        if (!hasSeenThink) {
          // 缺少开头思考标签（常见于推理模板或中转省略开头标签）
          const orphanReasoning = (keptText + before).trim()
          if (orphanReasoning !== '') reasoningParts.push(orphanReasoning)
          keptText = ''
        } else {
          appendKept(before)
        }
        hasSeenThink = true
        i += CLOSE_TAGS[closeIdx]!.length
        textStart = i
        skipLeadingWs = keptText === '' || isWhitespace(keptText[keptText.length - 1]!)
        code.reset()
        continue
      }
    }

    code.advance(ch)
    i += 1
  }

  if (activeCloseTag !== undefined) {
    const inner = rawText.slice(thinkStart).trim()
    if (inner !== '') reasoningParts.push(inner)
  } else {
    appendKept(rawText.slice(textStart))
  }

  if (!hasSeenThink) {
    return { reasoning: '', text: rawText }
  }

  const finalText = keptText.trim() === '' ? '' : keptText.trimEnd()
  return {
    reasoning: reasoningParts.join('\n\n'),
    text: finalText,
  }
}

export interface ThinkStreamChunk {
  readonly kind: 'text' | 'reasoning'
  readonly text: string
}

const MAX_LEADING_WS = 32

/**
 * 流式增量拆分器：在文本流中实时将 `<think>` / `<thought>` / `<thinking>` / `<reasoning>` 转为 `reasoning` 增量，
 * 并在遇到代码块之外的孤立闭合标签时直接剥离标签（最终正文与思考的归位由 `extractThinkContent` 在消息完成时完成）。
 */
export class ThinkStreamSplitter {
  readonly #code = new CodeContext()
  #buffer = ''
  #pendingLeadingWs = ''
  #pendingReasoningWs = ''
  #emittedReasoningInBlock = false
  #activeCloseTag: string | undefined
  #atStart = true
  #skipWhitespaceAfterClose = false
  #lastEmittedEndedWithWs = true

  reset(): void {
    this.#code.reset()
    this.#buffer = ''
    this.#pendingLeadingWs = ''
    this.#pendingReasoningWs = ''
    this.#emittedReasoningInBlock = false
    this.#activeCloseTag = undefined
    this.#atStart = true
    this.#skipWhitespaceAfterClose = false
    this.#lastEmittedEndedWithWs = true
  }

  push(delta: string): ThinkStreamChunk[] {
    if (delta === '') return []
    this.#buffer += delta
    return this.#drain(false)
  }

  flush(): ThinkStreamChunk[] {
    return this.#drain(true)
  }

  #drain(final: boolean): ThinkStreamChunk[] {
    const out: ThinkStreamChunk[] = []
    const emit = (kind: 'text' | 'reasoning', text: string) => {
      if (text === '') return
      if (kind === 'text') {
        this.#lastEmittedEndedWithWs = isWhitespace(text[text.length - 1]!)
      }
      const last = out[out.length - 1]
      if (last && last.kind === kind) {
        out[out.length - 1] = { kind, text: last.text + text }
      } else {
        out.push({ kind, text })
      }
    }

    const emitReasoning = (slice: string) => {
      if (slice === '') return
      if (!this.#emittedReasoningInBlock) {
        if (slice.trim() === '') {
          this.#pendingReasoningWs += slice
          return
        }
        this.#emittedReasoningInBlock = true
        const combined = this.#pendingReasoningWs + slice
        this.#pendingReasoningWs = ''
        emit('reasoning', combined)
        return
      }
      emit('reasoning', slice)
    }

    while (this.#buffer.length > 0) {
      if (this.#activeCloseTag !== undefined) {
        const lower = this.#buffer.toLowerCase()
        const closeIdx = lower.indexOf(this.#activeCloseTag)
        if (closeIdx !== -1) {
          emitReasoning(this.#buffer.slice(0, closeIdx))
          this.#pendingReasoningWs = ''
          this.#emittedReasoningInBlock = false
          this.#buffer = this.#buffer.slice(closeIdx + this.#activeCloseTag.length)
          this.#activeCloseTag = undefined
          this.#skipWhitespaceAfterClose = this.#lastEmittedEndedWithWs
          this.#code.reset()
          continue
        }
        const hold = final ? 0 : suffixPrefixLength(lower, this.#activeCloseTag)
        const ready = this.#buffer.slice(0, this.#buffer.length - hold)
        emitReasoning(ready)
        if (final) {
          this.#pendingReasoningWs = ''
          this.#emittedReasoningInBlock = false
        }
        this.#buffer = this.#buffer.slice(this.#buffer.length - hold)
        break
      }

      // 在思考标签之外
      if (this.#skipWhitespaceAfterClose) {
        let ws = 0
        while (ws < this.#buffer.length && isWhitespace(this.#buffer[ws]!)) ws += 1
        if (ws > 0) {
          this.#buffer = this.#buffer.slice(ws)
        }
        if (this.#buffer.length === 0) break
        this.#skipWhitespaceAfterClose = false
      }

      if (this.#atStart) {
        let ws = 0
        while (ws < this.#buffer.length && isWhitespace(this.#buffer[ws]!)) ws += 1
        if (ws > 0) {
          this.#pendingLeadingWs += this.#buffer.slice(0, ws)
          this.#buffer = this.#buffer.slice(ws)
          if (this.#pendingLeadingWs.length > MAX_LEADING_WS) {
            for (const ch of this.#pendingLeadingWs) this.#code.advance(ch)
            emit('text', this.#pendingLeadingWs)
            this.#pendingLeadingWs = ''
            this.#atStart = false
          }
        }
        if (this.#buffer.length === 0) break
      }

      // 扫描当前 buffer 直到遇到可能的标签或需要保留的后缀
      let scan = 0
      let needMore = false
      while (scan < this.#buffer.length) {
        const ch = this.#buffer[scan]!
        if (ch === '<' && !this.#code.isInsideCodeBefore(ch)) {
          const restLower = this.#buffer.slice(scan).toLowerCase()
          const openIdx = OPEN_TAGS.findIndex((tag) => restLower.startsWith(tag))
          if (openIdx !== -1) {
            if (scan > 0) {
              this.#flushPendingLeadingWs(emit)
              emit('text', this.#buffer.slice(0, scan))
            } else {
              // 开头空白紧接思考标签：丢弃空白
              this.#pendingLeadingWs = ''
            }
            this.#atStart = false
            this.#buffer = this.#buffer.slice(scan + OPEN_TAGS[openIdx]!.length)
            this.#activeCloseTag = CLOSE_TAGS[openIdx]!
            scan = -1
            break
          }
          const closeIdx = CLOSE_TAGS.findIndex((tag) => restLower.startsWith(tag))
          if (closeIdx !== -1) {
            if (scan > 0) {
              this.#flushPendingLeadingWs(emit)
              emit('text', this.#buffer.slice(0, scan))
            } else {
              this.#pendingLeadingWs = ''
            }
            this.#atStart = false
            this.#buffer = this.#buffer.slice(scan + CLOSE_TAGS[closeIdx]!.length)
            this.#skipWhitespaceAfterClose = this.#lastEmittedEndedWithWs
            this.#code.reset()
            scan = -1
            break
          }
          if (
            !final &&
            ALL_TAGS.some((tag) => restLower.length < tag.length && tag.startsWith(restLower))
          ) {
            if (scan > 0) {
              this.#flushPendingLeadingWs(emit)
              this.#atStart = false
              emit('text', this.#buffer.slice(0, scan))
              this.#buffer = this.#buffer.slice(scan)
            }
            needMore = true
            break
          }
        }

        if (this.#atStart) {
          this.#flushPendingLeadingWs(emit)
          this.#atStart = false
        }
        this.#code.advance(ch)
        scan += 1
      }

      if (needMore) break
      if (scan === this.#buffer.length) {
        this.#flushPendingLeadingWs(emit)
        this.#atStart = false
        emit('text', this.#buffer)
        this.#buffer = ''
      }
    }

    if (final && this.#pendingLeadingWs !== '') {
      for (const ch of this.#pendingLeadingWs) this.#code.advance(ch)
      emit('text', this.#pendingLeadingWs)
      this.#pendingLeadingWs = ''
      this.#atStart = false
    }

    return out
  }

  #flushPendingLeadingWs(emit: (kind: 'text' | 'reasoning', text: string) => void): void {
    if (this.#pendingLeadingWs === '') return
    for (const ch of this.#pendingLeadingWs) this.#code.advance(ch)
    emit('text', this.#pendingLeadingWs)
    this.#pendingLeadingWs = ''
  }
}

/** 返回 `str` 末尾有多少字符是 `tag` 的真前缀（最多 `tag.length - 1`）。 */
function suffixPrefixLength(str: string, tag: string): number {
  const max = Math.min(str.length, tag.length - 1)
  for (let len = max; len > 0; len -= 1) {
    if (str.endsWith(tag.slice(0, len))) return len
  }
  return 0
}
