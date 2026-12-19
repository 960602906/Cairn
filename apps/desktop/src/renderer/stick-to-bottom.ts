/**
 * 对话列贴底滚动（M2-05）：内容变高时（新消息、流式输出、审批卡片出现），如果之前停在底部附近，就跟着滚到
 * 最底下，让最新的内容（例如审批卡片）完整地停在输入框上方；用户往上翻看时不打扰。切换会话时回到底部。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** 离底部不超过这个距离（px）算“停在底部”。 */
const THRESHOLD = 48

/** 距底部超过这个距离（px，或矮窗口下可视高度的一半）才显示“回到底部”按钮，避免轻触上滑就弹出遮挡内容。 */
const JUMP_THRESHOLD = 240

function isBeyondJumpThreshold(el: HTMLElement, top = el.scrollTop): boolean {
  if (el.clientHeight <= 0) return false
  const threshold = Math.min(JUMP_THRESHOLD, el.clientHeight * 0.5)
  return el.scrollHeight - top - el.clientHeight > threshold
}

/** 每个会话/子运行离开时的滚动位置；ChatPanel 会按 activeSessionId 重新挂载，用模块级缓存跨挂载恢复。 */
const scrollPositions = new Map<string, number>()

export function rememberScrollPosition(key: string, top: number): void {
  if (top <= 0) scrollPositions.delete(key)
  else scrollPositions.set(key, top)
}

export function recallScrollPosition(key: string): number | undefined {
  return scrollPositions.get(key)
}

export function clearScrollPositionMemory(): void {
  scrollPositions.clear()
}

/** 一帧内长高超过这个像素就缓动过去（大约两行）：更小的增长是流式输出，直接贴底。 */
const SMOOTH_GROWTH = 40

function overflowScrollableY(style: CSSStyleDeclaration): boolean {
  const oy = style.overflowY
  return oy === 'auto' || oy === 'scroll' || oy === 'overlay'
}

/**
 * 嵌套滚动区（计划任务列表、折叠思考、长 diff 等）里的滚轮会冒泡到对话列；
 * 只要内层还能在该方向滚动，就不应解除主列贴底。
 */
export function wheelConsumedByNestedScroller(
  event: Pick<WheelEvent, 'target' | 'deltaY'>,
  boundary: HTMLElement,
): boolean {
  let node: Node | null = event.target as Node | null
  while (node && node !== boundary) {
    if (node instanceof HTMLElement) {
      const style = getComputedStyle(node)
      if (overflowScrollableY(style)) {
        const maxScroll = node.scrollHeight - node.clientHeight
        if (maxScroll > 1) {
          if (event.deltaY < 0 && node.scrollTop > 0) return true
          if (event.deltaY > 0 && node.scrollTop < maxScroll - 1) return true
        }
      }
    }
    node = node.parentNode
  }
  return false
}

export interface StickToBottomResult {
  readonly isPinned: boolean
  readonly showScrollToBottom: boolean
  readonly scrollToBottom: (smooth?: boolean) => void
}

export function useStickToBottom(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  key: string,
): StickToBottomResult {
  const pinned = useRef(true)
  const markAdjustingRef = useRef<() => void>(() => undefined)
  const followBottomRef = useRef<(() => void) | null>(null)
  const [isPinned, setIsPinned] = useState(true)
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)

  const updatePinned = useCallback((next: boolean) => {
    pinned.current = next
    setIsPinned(next)
  }, [])

  const updateJumpVisible = useCallback((next: boolean) => {
    setShowScrollToBottom((current) => (current === next ? current : next))
  }, [])

  const scrollToBottom = useCallback(
    (smooth = true) => {
      const el = scroller.current
      if (!el) return
      updatePinned(true)
      updateJumpVisible(false)
      // 新消息可能紧跟着提交；把这一次滚动同样视为布局调整，避免内容变高后的滚动事件
      // 把刚恢复的贴底又解除掉。
      markAdjustingRef.current()
      // 用自身的 rAF 缓动追底，避免原生 smooth 滚动中途触发 scroll 把 pinned 翻回 false，
      // 也能在虚拟列表边滚边挂载/重测高度时持续追到最新的 scrollHeight。
      if (smooth && followBottomRef.current !== null) {
        followBottomRef.current()
      } else {
        el.scrollTop = el.scrollHeight
      }
    },
    [scroller, updateJumpVisible, updatePinned],
  )

  useEffect(() => {
    const el = scroller.current
    const inner = content.current
    if (!el || !inner) return
    let lastTop = el.scrollTop
    const toBottom = () => {
      el.scrollTop = el.scrollHeight
      lastTop = el.scrollTop
    }
    const savedTop = recallScrollPosition(key)
    let pendingTop = savedTop
    const applyRestore = (top: number): boolean => {
      const maxScroll = el.scrollHeight - el.clientHeight
      if (maxScroll < top) return false
      el.scrollTop = Math.min(top, maxScroll)
      pendingTop = undefined
      lastTop = el.scrollTop
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= THRESHOLD
      updatePinned(atBottom)
      updateJumpVisible(isBeyondJumpThreshold(el, el.scrollTop))
      return true
    }
    if (savedTop === undefined) {
      updatePinned(true)
      updateJumpVisible(false)
      toBottom()
    } else {
      updatePinned(false)
      updateJumpVisible(false)
      applyRestore(savedTop)
    }

    // 整块内容（失败提示、审批卡片）一次出现时内容会连着长几次，直接跳到底会让人眼前一花：
    // 用自适应缓动逐帧追到底部。滚动仍由我们自己驱动，不受浏览器平滑滚动被重排打断的影响。
    let following = false
    let frame = 0
    let lastHeight = el.scrollHeight
    // 虚拟列表在条目变高时会主动补偿 scrollTop；这属于布局调整，不是用户上滚。
    let adjusting = false
    let adjustingFrame = 0
    const markAdjusting = () => {
      adjusting = true
      if (adjustingFrame !== 0) cancelAnimationFrame(adjustingFrame)
      adjustingFrame = requestAnimationFrame(() => {
        adjustingFrame = requestAnimationFrame(() => {
          adjusting = false
          adjustingFrame = 0
        })
      })
    }
    markAdjustingRef.current = markAdjusting
    const step = () => {
      // 能滚到的最远处是内容高度减去可视高度；直接拿 scrollHeight 算差值会一步冲过头
      const target = el.scrollHeight - el.clientHeight
      const gap = target - el.scrollTop
      if (gap <= 1) {
        following = false
        frame = 0
        toBottom()
        return
      }
      // 每帧收掉一部分距离，还差得多就多走一点，收尾时不至于一顿一顿
      el.scrollTop += Math.max(gap * 0.4, 4)
      lastTop = el.scrollTop
      frame = requestAnimationFrame(step)
    }
    const stopFollowing = () => {
      following = false
      if (frame !== 0) cancelAnimationFrame(frame)
      frame = 0
    }
    const followBottom = () => {
      following = true
      if (frame === 0) frame = requestAnimationFrame(step)
    }
    followBottomRef.current = followBottom

    const onScroll = () => {
      const top = el.scrollTop
      // 缓动期间的中间位置离底部很远，那不是用户在往上翻；但位置往回退就是（拖滚动条也算）。
      if (following && top < lastTop) stopFollowing()
      lastTop = top
      if (following) return
      // 条目高度变化引起的滚动补偿：保持原来的贴底状态，等布局稳定后再判断。
      if (adjusting && pinned.current) return
      const atBottom = el.scrollHeight - top - el.clientHeight <= THRESHOLD
      if (pinned.current !== atBottom) {
        updatePinned(atBottom)
      }
      updateJumpVisible(isBeyondJumpThreshold(el, top))
    }

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY >= 0 || !pinned.current) return
      if (wheelConsumedByNestedScroller(event, el)) return
      // 内容不足一屏时滚轮并不会真的滚动，不应因此解除贴底（否则会冒出一个无处可去的“回到底部”按钮）。
      if (el.scrollHeight - el.clientHeight <= THRESHOLD) return
      // 向上滚动时立即解除贴底，防止流式输出频繁重绘与用户抢滚轮
      stopFollowing()
      updatePinned(false)
    }

    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })

    const cleanup = () => {
      stopFollowing()
      rememberScrollPosition(key, el.scrollTop)
      followBottomRef.current = null
      markAdjustingRef.current = () => undefined
      if (adjustingFrame !== 0) cancelAnimationFrame(adjustingFrame)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
    }

    if (typeof ResizeObserver === 'undefined') return cleanup

    const observer = new ResizeObserver(() => {
      if (pendingTop !== undefined) {
        const restored = applyRestore(pendingTop)
        if (!restored) {
          lastHeight = el.scrollHeight
          markAdjusting()
          return
        }
      }
      const growth = el.scrollHeight - lastHeight
      lastHeight = el.scrollHeight
      markAdjusting()
      if (pinned.current) {
        // 一次长了一大块，或者正在缓动（这一串增长还没追完）：缓动过去；
        // 流式输出每帧只涨几个像素，仍然即时贴底。
        if (following || growth >= SMOOTH_GROWTH) followBottom()
        else toBottom()
        updateJumpVisible(false)
      } else if (el.scrollHeight - el.clientHeight <= THRESHOLD) {
        // 内容缩到不足一屏（例如切换/删除消息）时已经没有可滚的余地，重新贴底。
        updatePinned(true)
        updateJumpVisible(false)
      } else {
        updateJumpVisible(isBeyondJumpThreshold(el))
      }
    })
    observer.observe(inner)
    observer.observe(el)

    return () => {
      cleanup()
      observer.disconnect()
    }
  }, [scroller, content, key, updateJumpVisible, updatePinned])

  return { isPinned, showScrollToBottom, scrollToBottom }
}
