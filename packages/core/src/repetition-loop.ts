/**
 * 模型正文陷入重复循环时的检测与清理（代理停止或本地启发式）。
 *
 * 循环内容常以 incomplete 助手消息或很长的 completed 正文进入会话投影；
 * 运行引擎据此停止重试、不落库垃圾正文，并在有工具调用时只保留工具侧信息。
 */
import type { ContentPart } from '@cairn/protocol'

/** 与 `runtime-pi` / `RunEngine` 共用的错误码；界面使用通用模型失败文案。 */
export const REPETITION_LOOP_CODE = 'model.repetition_loop' as const

/** 代理 / 提供方在错误说明里表明正文循环（Magpie、WorkBuddy 等）。 */
const LOOP_ERROR_MARKERS =
  /陷入了循环|正文.*循环|repetition loop|repeating the same content|stuck in a loop/i

const MIN_LOOP_CHARS = 400
const MIN_UNIT_CHARS = 3
const MIN_SUFFIX_REPEATS = 8

/** 排除单字符涂抹或同一字符填满的“单元”（如 perf 夹具里的 `x`.repeat(3000)）。 */
function isTrivialRepeatingUnit(unit: string): boolean {
  const compact = unit.replace(/\s+/g, '')
  if (compact.length < MIN_UNIT_CHARS) return true
  const first = compact[0]
  return [...compact].every((char) => char === first)
}

export function isRepetitionLoopErrorMessage(text: string): boolean {
  return LOOP_ERROR_MARKERS.test(text)
}

/** 从文本末尾检测同一短语是否连续重复很多次。 */
export function isRepetitionLoopInText(text: string): boolean {
  const trimmed = text.trimEnd()
  if (trimmed.length < MIN_LOOP_CHARS) return false
  const maxUnit = Math.min(240, Math.floor(trimmed.length / MIN_SUFFIX_REPEATS))
  for (let unitLen = MIN_UNIT_CHARS; unitLen <= maxUnit; unitLen++) {
    const unit = trimmed.slice(-unitLen)
    if (unit.trim().length < MIN_UNIT_CHARS || isTrivialRepeatingUnit(unit)) continue
    let repeats = 0
    let pos = trimmed.length
    while (pos >= unitLen) {
      if (trimmed.slice(pos - unitLen, pos) !== unit) break
      repeats += 1
      pos -= unitLen
    }
    if (repeats >= MIN_SUFFIX_REPEATS && repeats * unitLen >= MIN_LOOP_CHARS) return true
  }
  return false
}

export function textFromContentParts(content: readonly ContentPart[]): string {
  return content
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('')
}

/** 循环正文归零；未判定为循环时原文返回。 */
export function sanitizeRepetitionLoopText(text: string): string {
  return isRepetitionLoopInText(text) ? '' : text
}

export function sanitizeRepetitionLoopContent(content: readonly ContentPart[]): ContentPart[] {
  const next: ContentPart[] = []
  for (const part of content) {
    if (part.type !== 'text') {
      next.push(part)
      continue
    }
    const text = sanitizeRepetitionLoopText(part.text)
    if (text !== '') next.push({ type: 'text', text })
  }
  return next
}
