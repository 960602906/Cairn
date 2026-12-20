/**
 * 输入框提示建议（参考 Claude Code 的提示建议）：
 * 当前会话顶层轮次正常结束后，输入框为空时在后台用辅助模型预测下一条提示，以灰色文字叠在输入框上显示。
 *
 * 只在轮次完成且输入框可用时请求；按 `sessionId + turnId` 缓存并保留 dismissed / settled 状态，
 * 用户输入、发送、停止、关闭设置或进入 plan mode 时丢弃并取消进行中的请求。晚到的结果按
 * 请求 id 与会话校验丢弃，不会落到已变化的输入框或别的会话上。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { rootRun, type SessionView } from '@cairn/core'
import type { ContentPart } from '@cairn/protocol'
import { getMainApi } from '../api.js'
import {
  dismissPromptSuggestion,
  readPromptSuggestion,
  writePromptSuggestion,
} from './prompt-suggestion-cache.js'

/** 界面侧等待上限略大于主进程的 8 秒超时。 */
const REQUEST_TIMEOUT_MS = 12_000
const MIN_ASSISTANT_REPLIES = 2

let requestSequence = 0
const nextRequestId = (): string => {
  requestSequence += 1
  return `suggestion-${Date.now()}-${requestSequence}`
}

const cancelRequest = (requestId: string): void => {
  const api = getMainApi()
  if (api === undefined) return
  void api.request('session.suggestPrompt.cancel', { requestId }).catch(() => undefined)
}

function textOf(content: readonly ContentPart[]): string {
  return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
}

function isEligibleView(view: SessionView, turnId: string): boolean {
  if (view.plans.some((plan) => plan.turnId === turnId)) return false
  let assistants = 0
  for (const message of view.messages) {
    if (message.role !== 'assistant' || message.incomplete) continue
    if (textOf(message.content).trim() === '') continue
    assistants += 1
  }
  return assistants >= MIN_ASSISTANT_REPLIES
}

function initialSuggestion(sessionId: string, view: SessionView | undefined): string | null {
  const turn = view === undefined ? undefined : rootRun(view)?.turn
  if (turn === undefined || turn.status !== 'completed') return null
  const cached = readPromptSuggestion(sessionId)
  return cached !== undefined && cached.turnId === turn.turnId && !cached.dismissed
    ? cached.text
    : null
}

export interface UsePromptSuggestionOptions {
  readonly sessionId: string
  readonly view: SessionView | undefined
  readonly enabled: boolean
  /** 输入框有内容/附件、会话运行中、发送中、计划模式、命令面板或提及菜单打开等。 */
  readonly blocked: boolean
  readonly setText: (text: string) => void
  readonly textarea: RefObject<HTMLTextAreaElement | null>
}

export interface PromptSuggestionState {
  readonly suggestion: string | null
  /** 把建议填入输入框（不发送）并把光标放到末尾。 */
  readonly accept: () => void
  /** 丢弃建议并取消进行中的请求（用户输入、发送、停止或关闭设置）。 */
  readonly dismiss: () => void
}

export function usePromptSuggestion({
  sessionId,
  view,
  enabled,
  blocked,
  setText,
  textarea,
}: UsePromptSuggestionOptions): PromptSuggestionState {
  const [suggestion, setSuggestion] = useState<string | null>(() =>
    initialSuggestion(sessionId, view),
  )
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const blockedRef = useRef(blocked)
  blockedRef.current = blocked
  const requestRef = useRef<string | null>(null)
  const handledRef = useRef<string | null>(null)

  const dismiss = useCallback(() => {
    const pending = requestRef.current
    requestRef.current = null
    if (pending !== null) cancelRequest(pending)
    dismissPromptSuggestion(sessionRef.current)
    setSuggestion(null)
  }, [])

  // 卸载（包括切换会话导致 Composer 重建）时取消进行中的请求；保留缓存以便切回时复用或重试。
  useEffect(() => {
    return () => {
      const pending = requestRef.current
      requestRef.current = null
      if (pending !== null) cancelRequest(pending)
    }
  }, [])

  useEffect(() => {
    if (!enabled || blocked) dismiss()
  }, [enabled, blocked, dismiss])

  useEffect(() => {
    const turn = view === undefined ? undefined : rootRun(view)?.turn
    if (view === undefined || turn === undefined || turn.status !== 'completed') {
      setSuggestion(null)
      return
    }
    const turnId = turn.turnId
    const key = `${sessionId}\u0000${turnId}`
    if (handledRef.current === key) return
    handledRef.current = key
    if (!enabled || blocked || !isEligibleView(view, turnId)) {
      writePromptSuggestion(sessionId, { turnId, text: null, settled: true, dismissed: true })
      setSuggestion(null)
      return
    }
    const cached = readPromptSuggestion(sessionId)
    if (cached?.turnId === turnId) {
      if (cached.dismissed) {
        setSuggestion(null)
        return
      }
      if (cached.text !== null) {
        setSuggestion(cached.text)
        return
      }
      if (cached.settled) {
        setSuggestion(null)
        return
      }
    }
    const requestId = nextRequestId()
    requestRef.current = requestId
    writePromptSuggestion(sessionId, { turnId, text: null, settled: false, dismissed: false })
    setSuggestion(null)
    const api = getMainApi()
    if (api === undefined) {
      writePromptSuggestion(sessionId, { turnId, text: null, settled: true, dismissed: false })
      return
    }
    void api
      .request(
        'session.suggestPrompt',
        { sessionId, requestId, turnId },
        { timeoutMs: REQUEST_TIMEOUT_MS },
      )
      .then((result) => {
        if (requestRef.current !== requestId || sessionRef.current !== sessionId) return
        requestRef.current = null
        const text = typeof result?.suggestion === 'string' ? result.suggestion : null
        writePromptSuggestion(sessionId, { turnId, text, settled: true, dismissed: false })
        if (!blockedRef.current && text !== null) setSuggestion(text)
      })
      .catch(() => {
        if (requestRef.current !== requestId || sessionRef.current !== sessionId) return
        requestRef.current = null
        cancelRequest(requestId)
        writePromptSuggestion(sessionId, { turnId, text: null, settled: true, dismissed: false })
      })
  }, [sessionId, view, enabled, blocked])

  const accept = useCallback(() => {
    if (suggestion === null) return
    const value = suggestion
    setText(value)
    dismiss()
    requestAnimationFrame(() => {
      const element = textarea.current
      if (element === null) return
      element.focus()
      element.setSelectionRange(value.length, value.length)
    })
  }, [suggestion, setText, textarea, dismiss])

  return { suggestion, accept, dismiss }
}
