/**
 * 输入框提示建议的会话级内存缓存：切换会话时 Composer 会重建，
 * 用这里保留上一次的结果、是否已丢弃以及是否已结算，避免切回时重复请求或显示旧建议。
 */
export interface PromptSuggestionCacheEntry {
  readonly turnId: string
  readonly text: string | null
  /** true 表示请求已成功或已失败结束；false 表示请求仍在途中（或被取消后等待重试）。 */
  readonly settled: boolean
  /** 用户输入、发送、停止或关闭设置后丢弃；之后不再显示这条建议。 */
  readonly dismissed: boolean
}

const entries = new Map<string, PromptSuggestionCacheEntry>()

export function readPromptSuggestion(sessionId: string): PromptSuggestionCacheEntry | undefined {
  return entries.get(sessionId)
}

export function writePromptSuggestion(sessionId: string, entry: PromptSuggestionCacheEntry): void {
  entries.set(sessionId, entry)
}

export function dismissPromptSuggestion(sessionId: string): void {
  const current = entries.get(sessionId)
  if (current === undefined || current.dismissed) return
  entries.set(sessionId, { ...current, dismissed: true })
}

/** 测试用：清空缓存。 */
export function resetPromptSuggestionCache(): void {
  entries.clear()
}
