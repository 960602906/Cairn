/**
 * 终端查找的纯函数（从 TerminalPanel 拆出，保持面板文件低于体积门禁）。
 */
import type { Terminal } from '@xterm/xterm'

const MAX_SEARCH_MATCHES = 1000

export interface TerminalSearchMatch {
  readonly row: number
  readonly col: number
  readonly length: number
}

/** 在 xterm 活动缓冲区中按大小写不敏感查找全部非重叠命中。 */
export function findTerminalBufferMatches(
  term: Pick<Terminal, 'buffer'> | null,
  query: string,
): readonly TerminalSearchMatch[] {
  const needle = query.toLocaleLowerCase()
  if (!term || needle === '') return []
  const activeBuffer = term.buffer?.active
  if (!activeBuffer) return []
  const matches: TerminalSearchMatch[] = []
  for (let row = 0; row < activeBuffer.length; row += 1) {
    const line = activeBuffer.getLine(row)?.translateToString(false) ?? ''
    if (line === '') continue
    const lower = line.toLocaleLowerCase()
    let cursor = 0
    while (cursor <= lower.length - needle.length) {
      const idx = lower.indexOf(needle, cursor)
      if (idx === -1) break
      matches.push({ row, col: idx, length: query.length })
      if (matches.length >= MAX_SEARCH_MATCHES) return matches
      cursor = idx + needle.length
    }
  }
  return matches
}
