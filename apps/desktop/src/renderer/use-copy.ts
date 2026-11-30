/** 复制到剪贴板并在短暂提示后自动复位。 */
import { useEffect, useState } from 'react'

export const COPIED_MS = 1600

export function useCopyFeedback(durationMs = COPIED_MS) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), durationMs)
    return () => clearTimeout(timer)
  }, [copied, durationMs])

  const copy = async (text: string | (() => string)) => {
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text)
      setCopied(true)
    } catch {
      // 剪贴板不可用时不提示
    }
  }

  return { copied, copy }
}
