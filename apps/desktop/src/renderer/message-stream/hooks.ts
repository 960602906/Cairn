/**
 * 消息流的两个小组件 hook：稳定回调包装与入场动画集合（M11-02 从 `MessageStream.tsx` 拆出）。
 */
import { useLayoutEffect, useMemo, useRef } from 'react'
import type { LiveMessageView, MessageView } from '@cairn/core'

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

/** 父组件每次渲染都传入新的回调时，换成引用稳定的包装（调用最新的回调），不打断子组件的 memo。 */
export function useStableCallback<A extends unknown[], R>(
  fn: ((...args: A) => R) | undefined,
): ((...args: A) => R) | undefined {
  const ref = useRef(fn)
  useLayoutEffect(() => {
    ref.current = fn
  })
  const defined = fn !== undefined
  return useMemo(() => (defined ? (...args: A) => ref.current!(...args) : undefined), [defined])
}

/** 本次会话挂载时不播动画；之后新出现的消息才淡入。 */
export function useEnteringIds(
  messages: readonly MessageView[],
  live: readonly LiveMessageView[],
): ReadonlySet<string> {
  const initial = useRef<ReadonlySet<string> | null>(null)
  if (initial.current === null) {
    const seed = new Set<string>()
    for (const message of messages) seed.add(message.messageId)
    for (const message of live) seed.add(message.messageId)
    initial.current = seed
  }
  return useMemo(() => {
    const base = initial.current!
    let entering: Set<string> | undefined
    for (const message of messages) {
      if (!base.has(message.messageId)) {
        entering ??= new Set()
        entering.add(message.messageId)
      }
    }
    for (const message of live) {
      if (!base.has(message.messageId)) {
        entering ??= new Set()
        entering.add(message.messageId)
      }
    }
    return entering ?? EMPTY_STRING_SET
  }, [messages, live])
}
