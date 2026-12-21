/**
 * 无污染旁路提问（M15-01 `/btw`）状态与 RPC 调用钩子。
 *
 * 状态只保留在界面内存，切换会话或卸载时自动取消尚未完成的请求，绝不写入会话草稿或主对话事件。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { getMainApi, type MainApi } from '../api.js'

export type SideQuestionStatus = 'idle' | 'loading' | 'done' | 'error'
export type SideQuestionErrorCode = 'no_model' | 'failed'

export interface SideQuestionState {
  readonly open: boolean
  readonly question: string
  readonly answer: string | null
  readonly status: SideQuestionStatus
  readonly errorCode: SideQuestionErrorCode | null
  readonly openPopover: () => void
  readonly ask: (question: string) => Promise<void>
  readonly cancel: () => void
  readonly close: () => void
}

let sideQuestionSeq = 0
function nextSideQuestionId(): string {
  sideQuestionSeq += 1
  return `btw-${Date.now()}-${sideQuestionSeq}`
}

export function useSideQuestion(sessionId: string, api?: MainApi): SideQuestionState {
  const apiRef = useRef(api)
  apiRef.current = api
  const resolveClient = () => apiRef.current ?? getMainApi()
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<string | null>(null)
  const [status, setStatus] = useState<SideQuestionStatus>('idle')
  const [errorCode, setErrorCode] = useState<SideQuestionErrorCode | null>(null)
  const activeRequestRef = useRef<{ requestId: string; sessionId: string } | null>(null)

  const sendCancel = (requestId: string) => {
    const client = resolveClient()
    if (client !== undefined) {
      void client.request('session.sideQuestion.cancel', { requestId }).catch(() => undefined)
    }
  }

  const cancelInFlight = useCallback(() => {
    const active = activeRequestRef.current
    if (active === null) return
    activeRequestRef.current = null
    sendCancel(active.requestId)
  }, [])

  // 切换会话或卸载时重置弹层并取消旧请求
  useEffect(() => {
    setOpen(false)
    setQuestion('')
    setAnswer(null)
    setStatus('idle')
    setErrorCode(null)
    return () => {
      const active = activeRequestRef.current
      activeRequestRef.current = null
      if (active !== null) sendCancel(active.requestId)
    }
  }, [sessionId])

  const openPopover = useCallback(() => {
    setOpen(true)
  }, [])

  const cancel = useCallback(() => {
    cancelInFlight()
    setStatus((current) => (current === 'loading' ? 'idle' : current))
  }, [cancelInFlight])

  const close = useCallback(() => {
    cancelInFlight()
    setOpen(false)
    setStatus('idle')
    setErrorCode(null)
  }, [cancelInFlight])

  const ask = useCallback(
    async (rawQuestion: string) => {
      const trimmed = rawQuestion.trim()
      if (trimmed === '') {
        setOpen(true)
        return
      }
      cancelInFlight()
      setOpen(true)
      setQuestion(trimmed)
      setAnswer(null)
      setErrorCode(null)

      const client = resolveClient()
      if (client === undefined) {
        setStatus('error')
        setErrorCode('no_model')
        return
      }

      const requestId = nextSideQuestionId()
      activeRequestRef.current = { requestId, sessionId }
      setStatus('loading')

      try {
        const result = await client.request('session.sideQuestion', {
          sessionId,
          requestId,
          question: trimmed,
        })
        if (activeRequestRef.current?.requestId !== requestId) return
        activeRequestRef.current = null
        if (result.status === 'ok') {
          setAnswer(result.answer)
          setStatus('done')
          return
        }
        if (result.status === 'cancelled') {
          setStatus('idle')
          return
        }
        setErrorCode(result.code)
        setStatus('error')
      } catch {
        if (activeRequestRef.current?.requestId !== requestId) return
        activeRequestRef.current = null
        setErrorCode('failed')
        setStatus('error')
      }
    },
    [cancelInFlight, sessionId],
  )

  return {
    open,
    question,
    answer,
    status,
    errorCode,
    openPopover,
    ask,
    cancel,
    close,
  }
}
