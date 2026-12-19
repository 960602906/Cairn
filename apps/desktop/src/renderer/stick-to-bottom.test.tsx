// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearScrollPositionMemory,
  recallScrollPosition,
  rememberScrollPosition,
  useStickToBottom,
  wheelConsumedByNestedScroller,
} from './stick-to-bottom.js'

afterEach(() => {
  cleanup()
  clearScrollPositionMemory()
  vi.unstubAllGlobals()
})

function Harness({ id }: { readonly id: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useStickToBottom(scroller, content, id)
  return (
    <div data-testid="scroller" ref={scroller}>
      <div ref={content} />
    </div>
  )
}

/** 等贴底的缓动跑完（jsdom 的 requestAnimationFrame 走定时器，约 16ms 一帧）。 */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
  })
}

/** jsdom 没有布局：用可写的尺寸模拟滚动容器。 */
function layout(el: HTMLElement, size: { scrollHeight: number; clientHeight: number }) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => size.scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => size.clientHeight })
}

describe('wheelConsumedByNestedScroller', () => {
  it('returns false when the wheel target is outside the boundary', () => {
    const boundary = document.createElement('div')
    const outside = document.createElement('div')
    document.body.append(boundary, outside)
    const event = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(event, 'deltaY', { value: -10 })
    Object.defineProperty(event, 'target', { value: outside })
    expect(wheelConsumedByNestedScroller(event, boundary)).toBe(false)
    boundary.remove()
    outside.remove()
  })

  it('returns true when an inner overflow list can still scroll on the wheel axis', () => {
    const boundary = document.createElement('div')
    const inner = document.createElement('ol')
    inner.style.overflowY = 'auto'
    Object.defineProperty(inner, 'scrollHeight', { configurable: true, value: 400 })
    Object.defineProperty(inner, 'clientHeight', { configurable: true, value: 120 })
    inner.scrollTop = 80
    const label = document.createTextNode('item')
    inner.append(label)
    boundary.append(inner)
    document.body.append(boundary)

    const scrollOnly = document.createElement('div')
    scrollOnly.style.overflowY = 'scroll'
    Object.defineProperty(scrollOnly, 'scrollHeight', { configurable: true, value: 320 })
    Object.defineProperty(scrollOnly, 'clientHeight', { configurable: true, value: 100 })
    scrollOnly.scrollTop = 50
    boundary.append(scrollOnly)
    const onScrollOnly = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(onScrollOnly, 'deltaY', { value: -10 })
    Object.defineProperty(onScrollOnly, 'target', { value: scrollOnly })
    expect(wheelConsumedByNestedScroller(onScrollOnly, boundary)).toBe(true)

    const up = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(up, 'deltaY', { value: -30 })
    Object.defineProperty(up, 'target', { value: inner })
    expect(wheelConsumedByNestedScroller(up, boundary)).toBe(true)

    const onLabel = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(onLabel, 'deltaY', { value: -30 })
    Object.defineProperty(onLabel, 'target', { value: label })
    expect(wheelConsumedByNestedScroller(onLabel, boundary)).toBe(true)

    inner.scrollTop = 0
    expect(wheelConsumedByNestedScroller(up, boundary)).toBe(false)

    const flat = document.createElement('div')
    flat.style.overflowY = 'scroll'
    Object.defineProperty(flat, 'scrollHeight', { configurable: true, value: 100 })
    Object.defineProperty(flat, 'clientHeight', { configurable: true, value: 100 })
    boundary.append(flat)
    const onFlat = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(onFlat, 'deltaY', { value: -10 })
    Object.defineProperty(onFlat, 'target', { value: flat })
    expect(wheelConsumedByNestedScroller(onFlat, boundary)).toBe(false)

    const down = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(down, 'deltaY', { value: 30 })
    Object.defineProperty(down, 'target', { value: inner })
    expect(wheelConsumedByNestedScroller(down, boundary)).toBe(true)

    inner.scrollTop = 280
    expect(wheelConsumedByNestedScroller(down, boundary)).toBe(false)

    const overlay = document.createElement('div')
    overlay.style.overflowY = 'overlay'
    Object.defineProperty(overlay, 'scrollHeight', { configurable: true, value: 300 })
    Object.defineProperty(overlay, 'clientHeight', { configurable: true, value: 100 })
    overlay.scrollTop = 50
    boundary.append(overlay)
    const onOverlay = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(onOverlay, 'deltaY', { value: -10 })
    Object.defineProperty(onOverlay, 'target', { value: overlay })
    expect(wheelConsumedByNestedScroller(onOverlay, boundary)).toBe(true)

    boundary.remove()
  })
})

describe('useStickToBottom', () => {
  it('remembers positive scroll positions and drops non-positive ones', () => {
    rememberScrollPosition('a', 200)
    expect(recallScrollPosition('a')).toBe(200)
    rememberScrollPosition('a', 0)
    expect(recallScrollPosition('a')).toBeUndefined()
  })

  it('follows growing content while at the bottom, not after scrolling up', async () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    const size = { scrollHeight: 0, clientHeight: 300 }
    const proto = HTMLElement.prototype
    const original = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get: () => size.scrollHeight,
    })
    try {
      const { getByTestId, rerender } = render(<Harness id="a" />)
      const el = getByTestId('scroller')
      layout(el, size)
      const grow = (height: number) => {
        size.scrollHeight = height
        act(() => callbacks.at(-1)!())
      }
      grow(1000)
      // 一次长了一大块：缓动过去，而不是瞬移
      expect(el.scrollTop).toBe(0)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 32))
      })
      // 缓动途中用户把滚动条往回拖，应立刻停止跟随。
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
      await settle()
      expect(el.scrollTop).toBeLessThan(1000)

      // 往上翻看：内容再变高也不动
      el.scrollTop = 200
      el.dispatchEvent(new Event('scroll'))
      grow(1200)
      expect(el.scrollTop).toBe(200)

      // 回到底部附近又会跟随
      el.scrollTop = 1200 - 300 - 20
      el.dispatchEvent(new Event('scroll'))
      grow(1500)
      await settle()
      expect(el.scrollTop).toBe(1500)

      // 切换会话回到底部
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
      rerender(<Harness id="b" />)
      expect(el.scrollTop).toBe(1500)
    } finally {
      if (original) Object.defineProperty(proto, 'scrollHeight', original)
      else delete (proto as { scrollHeight?: number }).scrollHeight
    }
  })

  it('restores each key’s saved scroll position when switching back', () => {
    const { getByTestId, rerender } = render(<Harness id="a" />)
    const el = getByTestId('scroller')
    layout(el, { scrollHeight: 1000, clientHeight: 300 })

    // 上翻到中间位置后切走；切回来时要恢复这个位置，而不是默认回底部。
    el.scrollTop = 200
    act(() => el.dispatchEvent(new Event('scroll')))
    rerender(<Harness id="b" />)
    expect(el.scrollTop).toBe(1000)

    rerender(<Harness id="a" />)
    expect(el.scrollTop).toBe(200)
  })

  it('waits until content is tall enough before restoring a saved position', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    rememberScrollPosition('a', 500)
    const size = { scrollHeight: 100, clientHeight: 300 }
    const { getByTestId } = render(<Harness id="a" />)
    const el = getByTestId('scroller')
    layout(el, size)

    const grow = (height: number) => {
      size.scrollHeight = height
      act(() => callbacks.at(-1)!())
    }

    // 内容还不够高时先不恢复，也不把位置丢到 0。
    grow(100)
    expect(el.scrollTop).toBe(0)

    // 内容长高到足以容纳保存位置后恢复。
    grow(1000)
    expect(el.scrollTop).toBe(500)
  })

  it('keeps pinned when content grows before the scroll event from scrollToBottom settles', async () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    let pinned: boolean | undefined
    let jump: ((smooth?: boolean) => void) | undefined
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      const result = useStickToBottom(scroller, content, 'pending-scroll')
      pinned = result.isPinned
      jump = result.scrollToBottom
      return (
        <div data-testid="scroller" ref={scroller}>
          <div ref={content} />
        </div>
      )
    }
    const size = { scrollHeight: 1000, clientHeight: 300 }
    const { getByTestId } = render(<Capture />)
    const el = getByTestId('scroller')
    layout(el, size)
    // 用户先上翻离开底部。
    el.scrollTop = 100
    act(() => el.dispatchEvent(new Event('scroll')))
    expect(pinned).toBe(false)

    // 立即回到底部并发送新消息；内容变高后的滚动事件不能解除贴底。
    act(() => jump!(false))
    expect(pinned).toBe(true)
    size.scrollHeight = 1600
    act(() => el.dispatchEvent(new Event('scroll')))
    expect(pinned).toBe(true)
    act(() => callbacks.at(-1)!())
    await settle()
    expect(el.scrollTop).toBe(1600)
  })

  it('uses immediate scroll for small growth increments while pinned', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    const size = { scrollHeight: 500, clientHeight: 300 }
    const proto = HTMLElement.prototype
    const original = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get: () => size.scrollHeight,
    })
    try {
      const { getByTestId } = render(<Harness id="small-growth" />)
      const el = getByTestId('scroller')
      layout(el, size)
      el.scrollTop = 200
      act(() => {
        size.scrollHeight = 515
        callbacks.at(-1)!()
      })
      expect(el.scrollTop).toBe(515)
    } finally {
      if (original) Object.defineProperty(proto, 'scrollHeight', original)
      else delete (proto as { scrollHeight?: number }).scrollHeight
    }
  })

  it('re-pins when content shrinks to fit after the user scrolled away', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    let pinned: boolean | undefined
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      const { isPinned } = useStickToBottom(scroller, content, 'shrink')
      pinned = isPinned
      return (
        <div data-testid="scroller" ref={scroller} style={{ overflow: 'auto', height: 300 }}>
          <div ref={content} />
        </div>
      )
    }
    const size = { scrollHeight: 800, clientHeight: 300 }
    const { getByTestId } = render(<Capture />)
    const el = getByTestId('scroller')
    layout(el, size)
    el.scrollTop = 400
    act(() => el.dispatchEvent(new Event('scroll')))
    expect(pinned).toBe(false)
    act(() => {
      size.scrollHeight = 200
      callbacks.at(-1)!()
    })
    expect(pinned).toBe(true)
  })

  it('stays pinned when wheel scrolls up inside a nested scrollable list', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    let pinned: boolean | undefined
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      const list = useRef<HTMLOListElement>(null)
      pinned = useStickToBottom(scroller, content, 'a').isPinned
      return (
        <div data-testid="scroller" ref={scroller}>
          <div ref={content}>
            <ol data-testid="list" ref={list} style={{ overflowY: 'auto', maxHeight: 128 }}>
              <li>one</li>
              <li>two</li>
            </ol>
          </div>
        </div>
      )
    }
    const size = { scrollHeight: 1000, clientHeight: 300 }
    const proto = HTMLElement.prototype
    const original = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset.nested === '1' ? 400 : size.scrollHeight
      },
    })
    Object.defineProperty(proto, 'clientHeight', {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset.nested === '1' ? 120 : size.clientHeight
      },
    })
    try {
      const { getByTestId } = render(<Capture />)
      const el = getByTestId('scroller')
      const list = getByTestId('list')
      list.dataset.nested = '1'
      layout(el, size)
      el.scrollTop = 700
      list.scrollTop = 160

      const wheelEvent = new Event('wheel', { bubbles: true }) as WheelEvent
      Object.defineProperty(wheelEvent, 'deltaY', { value: -50 })
      Object.defineProperty(wheelEvent, 'target', { value: list })
      act(() => {
        el.dispatchEvent(wheelEvent)
      })
      expect(pinned).toBe(true)

      list.scrollTop = 0
      act(() => {
        el.dispatchEvent(wheelEvent)
      })
      expect(pinned).toBe(false)
    } finally {
      if (original) Object.defineProperty(proto, 'scrollHeight', original)
      else delete (proto as { scrollHeight?: number }).scrollHeight
      delete (proto as { clientHeight?: number }).clientHeight
    }
  })

  it('unpins when wheel scrolls up and provides scrollToBottom', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    const size = { scrollHeight: 1000, clientHeight: 300 }
    const proto = HTMLElement.prototype
    const original = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get: () => size.scrollHeight,
    })
    try {
      const { getByTestId } = render(<Harness id="a" />)
      const el = getByTestId('scroller')
      layout(el, size)
      el.scrollTop = 700

      // 向上滚轮（deltaY < 0）
      const wheelEvent = new Event('wheel') as Event & { deltaY: number }
      Object.defineProperty(wheelEvent, 'deltaY', { value: -50 })
      el.dispatchEvent(wheelEvent)

      // 即使高度增加，也不再强行拉回底部
      size.scrollHeight = 1400
      act(() => callbacks.at(-1)!())
      expect(el.scrollTop).toBe(700)
    } finally {
      if (original) Object.defineProperty(proto, 'scrollHeight', original)
      else delete (proto as { scrollHeight?: number }).scrollHeight
    }
  })

  it('ignores non-upward wheel events while pinned', () => {
    const size = { scrollHeight: 1000, clientHeight: 300 }
    const { getByTestId } = render(<Harness id="a" />)
    const el = getByTestId('scroller')
    layout(el, size)
    el.scrollTop = 700
    const wheelEvent = new Event('wheel') as Event & { deltaY: number }
    Object.defineProperty(wheelEvent, 'deltaY', { value: 0 })
    el.dispatchEvent(wheelEvent)
    expect(el.scrollTop).toBe(700)
  })

  it('still scrolls to the bottom once without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const { getByTestId } = render(<Harness id="a" />)
    expect(getByTestId('scroller').scrollTop).toBe(0)
  })

  it('stays pinned when the content fits and the wheel cannot actually scroll', async () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    let pinned: boolean | undefined
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      pinned = useStickToBottom(scroller, content, 'a').isPinned
      return (
        <div data-testid="scroller" ref={scroller}>
          <div ref={content} />
        </div>
      )
    }
    const { getByTestId } = render(<Capture />)
    const el = getByTestId('scroller')
    // 内容不足一屏：没有滚动条。
    layout(el, { scrollHeight: 300, clientHeight: 300 })

    const wheelEvent = new Event('wheel') as Event & { deltaY: number }
    Object.defineProperty(wheelEvent, 'deltaY', { value: -50 })
    act(() => {
      el.dispatchEvent(wheelEvent)
    })
    // 滚轮不会真的滚动，不应该解除贴底（否则会冒出一个没用的“回到底部”按钮）。
    expect(pinned).toBe(true)

    // 内容长起来后仍然跟着滚到底。
    layout(el, { scrollHeight: 900, clientHeight: 300 })
    act(() => callbacks.at(-1)!())
    await settle()
    expect(el.scrollTop).toBe(900)
  })

  it('repins when content shrinks back to fit without scrolling', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    let pinned: boolean | undefined
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      pinned = useStickToBottom(scroller, content, 'a').isPinned
      return (
        <div data-testid="scroller" ref={scroller}>
          <div ref={content} />
        </div>
      )
    }
    const { getByTestId } = render(<Capture />)
    const el = getByTestId('scroller')
    layout(el, { scrollHeight: 1000, clientHeight: 300 })
    el.scrollTop = 100
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    expect(pinned).toBe(false)

    // 消息被删掉或会话内容变短：没有可滚的余地了，恢复贴底。
    layout(el, { scrollHeight: 300, clientHeight: 300 })
    act(() => callbacks.at(-1)!())
    expect(pinned).toBe(true)
  })

  it('scrollToBottom smoothly follows to the latest bottom and supports immediate jump', async () => {
    vi.stubGlobal('ResizeObserver', undefined)
    let scrollToBottom: ((smooth?: boolean) => void) | undefined
    let pinned = false
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      const result = useStickToBottom(scroller, content, 'a')
      scrollToBottom = result.scrollToBottom
      pinned = result.isPinned
      return (
        <div data-testid="scroller" ref={scroller}>
          <div ref={content} />
        </div>
      )
    }
    const { getByTestId } = render(<Capture />)
    const el = getByTestId('scroller')
    const size = { scrollHeight: 1500, clientHeight: 200 }
    layout(el, size)
    el.scrollTop = 100
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    expect(pinned).toBe(false)

    // 默认平滑滚动：连续触发也不会重复排队；中途触发 scroll 事件、且内容继续变高（虚拟列表边滚边测量）时，仍保持贴底并追到最新底部
    act(() => {
      scrollToBottom!()
      scrollToBottom!()
    })
    expect(pinned).toBe(true)
    act(() => {
      el.scrollTop = 400
      el.dispatchEvent(new Event('scroll'))
      size.scrollHeight = 1800
    })
    expect(pinned).toBe(true)
    await settle()
    expect(el.scrollTop).toBe(1800)
    expect(pinned).toBe(true)

    // 明确要求不平滑时直接设置 scrollTop
    el.scrollTop = 0
    act(() => scrollToBottom!(false))
    expect(el.scrollTop).toBe(1800)
  })

  it('falls back to immediate scroll when content is not mounted', () => {
    let scrollToBottom: ((smooth?: boolean) => void) | undefined
    const ScrollerOnly = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      const result = useStickToBottom(scroller, content, 'scroller-only')
      scrollToBottom = result.scrollToBottom
      return <div data-testid="scroller" ref={scroller} />
    }
    const { getByTestId } = render(<ScrollerOnly />)
    const el = getByTestId('scroller')
    layout(el, { scrollHeight: 500, clientHeight: 200 })
    el.scrollTop = 0
    act(() => scrollToBottom!(true))
    expect(el.scrollTop).toBe(500)
  })

  it('does nothing when the scroller is not mounted', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    let scrollToBottom: ((smooth?: boolean) => void) | undefined
    const Missing = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      const result = useStickToBottom(scroller, content, 'missing')
      scrollToBottom = result.scrollToBottom
      return <div ref={content} />
    }
    render(<Missing />)
    expect(() => act(() => scrollToBottom!())).not.toThrow()
  })

  it('keeps showScrollToBottom hidden on small upward scrolls and hides symmetrically', () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    let state:
      | {
          isPinned: boolean
          showScrollToBottom: boolean
          scrollToBottom: (smooth?: boolean) => void
        }
      | undefined
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      state = useStickToBottom(scroller, content, 'jump-threshold')
      return (
        <div data-testid="scroller" ref={scroller}>
          <div ref={content} />
        </div>
      )
    }
    const { getByTestId } = render(<Capture />)
    const el = getByTestId('scroller')
    const size = { scrollHeight: 2000, clientHeight: 800 }
    layout(el, size)
    el.scrollTop = 1200

    // 轻微向上滚轮立即解除贴底，但不应弹出回到底部按钮
    const wheelUp = new Event('wheel') as Event & { deltaY: number }
    Object.defineProperty(wheelUp, 'deltaY', { value: -20 })
    act(() => {
      el.dispatchEvent(wheelUp)
    })
    expect(state!.isPinned).toBe(false)
    expect(state!.showScrollToBottom).toBe(false)

    // 滚到距底部 100px（> 48px 但 <= 240px）：仍不显示按钮
    el.scrollTop = 1100
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    expect(state!.isPinned).toBe(false)
    expect(state!.showScrollToBottom).toBe(false)

    // 滚到距底部 250px（> 240px）：显示按钮
    el.scrollTop = 950
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    expect(state!.showScrollToBottom).toBe(true)

    // 对称隐藏：回到距底部 200px（<= 240px）时立即隐藏，即使尚未重新贴底
    el.scrollTop = 1000
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    expect(state!.isPinned).toBe(false)
    expect(state!.showScrollToBottom).toBe(false)

    // 在缓冲区（距底部 200px）内收到新内容把底部推远超过 240px 时，自动显示按钮
    size.scrollHeight = 2100
    act(() => callbacks.at(-1)!())
    expect(state!.showScrollToBottom).toBe(true)

    // 点击回到底部立即隐藏按钮
    act(() => {
      state!.scrollToBottom(false)
    })
    expect(state!.showScrollToBottom).toBe(false)
    expect(state!.isPinned).toBe(true)
  })

  it('caps jump threshold at half of clientHeight for short viewports', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    let showJump = false
    const Capture = () => {
      const scroller = useRef<HTMLDivElement>(null)
      const content = useRef<HTMLDivElement>(null)
      showJump = useStickToBottom(scroller, content, 'short-viewport').showScrollToBottom
      return (
        <div data-testid="scroller" ref={scroller}>
          <div ref={content} />
        </div>
      )
    }
    const { getByTestId } = render(<Capture />)
    const el = getByTestId('scroller')
    layout(el, { scrollHeight: 1000, clientHeight: 300 })

    // 阈值 = min(240, 300 * 0.5) = 150
    el.scrollTop = 560 // 距底部 140px
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    expect(showJump).toBe(false)

    el.scrollTop = 540 // 距底部 160px
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    expect(showJump).toBe(true)
  })
})
