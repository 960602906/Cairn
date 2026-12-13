/**
 * 对话轮次导航条（M2-08，M11-02 长会话 DOM 上限）：每轮一条刻度，随对话滚动标出当前轮次；
 * 悬停或聚焦时弹出预览，点击/键盘可跳到任意轮次。长会话只挂载有代表性的刻度。
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import { railTurns } from './Checkpoints.js'
import { turnFileCounts } from './file-changes.js'
import type { TurnScrollHandle } from './message-stream/virtualization.js'
import { useSessionStore } from './store-context.js'
import {
  fisheyeIntensity,
  fisheyeRadiusPx,
  railContentHeight,
  railIndexAtY,
  railPitch,
  railTickCenterY,
  railTickMetrics,
} from './turn-rail-layout.js'
import { cn } from './ui/index.js'

/** 长会话导航条最多挂载的刻度数；其余轮次仍可点击/悬停/键盘定位，但不再逐个渲染 DOM。 */
export const MAX_RAIL_TICKS = 300

/** 跳到某一轮的用户消息（消息流中带 `data-turn` 的列表项）；优先限定在对话滚动容器内。 */
function scrollToTurn(turnId: string, container?: HTMLElement | null) {
  const root: ParentNode = container ?? document
  const target = [...root.querySelectorAll<HTMLElement>('[data-turn]')].find(
    (el) => el.dataset['turn'] === turnId,
  )
  target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
}

/** 根据对话滚动容器当前的视口位置，计算正在阅读的轮次。 */
export function activeRailTurnId(
  container: HTMLElement,
  turnIds: readonly string[],
): string | undefined {
  if (turnIds.length === 0) return undefined
  if (
    container.scrollHeight > container.clientHeight &&
    container.scrollTop + container.clientHeight >= container.scrollHeight - 8
  ) {
    return turnIds.at(-1)
  }
  const allowed = new Set(turnIds)
  const scrollerTop = container.getBoundingClientRect().top
  const threshold = Math.max(96, container.clientHeight * 0.35)
  let active: string | undefined
  // [data-turn] 按消息顺序排列，纵向位置单调递增：越过阈值的条目之后都不再需要读取。
  for (const el of container.querySelectorAll<HTMLElement>('[data-turn]')) {
    if (el.getBoundingClientRect().top - scrollerTop > threshold) break
    const id = el.dataset['turn']
    if (id !== undefined && allowed.has(id)) active = id
  }
  return active ?? turnIds[0]
}

/** 将预览浮层的垂直中心限制在窗口可视范围内，避免首尾轮次的卡片超出顶栏或窗口底边。 */
export function clampPreviewTop(
  rawCenterY: number,
  cardHeight: number,
  navTop: number,
  viewportHeight: number,
): number {
  if (cardHeight <= 0 || viewportHeight <= 0) return rawCenterY
  const margin = 12
  const minCenter = margin + cardHeight / 2
  const maxCenter = Math.max(minCenter, viewportHeight - margin - cardHeight / 2)
  const clamped = Math.min(maxCenter, Math.max(minCenter, navTop + rawCenterY))
  return clamped - navTop
}

/**
 * 条目在列表滚动内容中的纵向位置（含列表内边距）。
 * 列表自身成为 offsetParent 时 `offsetTop` 已经是列表坐标；否则两者相对同一祖先，减去列表的偏移。
 */
function itemContentTop(list: HTMLElement, item: HTMLElement): number {
  return item.offsetParent === list ? item.offsetTop : item.offsetTop - list.offsetTop
}

/** 焦点是否来自键盘：鼠标点击产生的焦点不应让预览在指针移出后继续保留。 */
function isKeyboardFocus(el: Element | null): boolean {
  if (el === null) return false
  try {
    return el.matches(':focus-visible')
  } catch {
    return false
  }
}

/** 在导航条内部滚动到当前轮次刻度，不触发外层容器的 scrollIntoView。 */
export function keepRailItemVisible(list: HTMLElement, item: HTMLElement): void {
  if (list.clientHeight <= 0) return
  const top = itemContentTop(list, item)
  const bottom = top + item.offsetHeight
  if (top < list.scrollTop) list.scrollTop = top
  else if (bottom > list.scrollTop + list.clientHeight) {
    list.scrollTop = bottom - list.clientHeight
  }
}

/**
 * 左侧的对话导航条（M2-08）：每一轮一条短横线，随对话滚动标出当前所在轮次，点击跳到对应轮次；
 * 悬停或聚焦时在滚动容器外侧弹出预览卡片（轮次进度、改动文件数、用户消息与回复开头、检查点），
 * 可直接“回到这一轮之前”（打开撤销确认框）。少于两轮时不显示。
 */
export function TurnRail({
  view,
  scroller,
  turnScroll,
}: {
  readonly view: SessionView | undefined
  readonly scroller?: RefObject<HTMLElement | null>
  /** 长会话虚拟滚动时由消息流注册；能把未渲染的轮次滚进视口。 */
  readonly turnScroll?: RefObject<TurnScrollHandle | null> | undefined
}) {
  const { t } = useTranslation('session')
  const changes = useSessionStore((s) => (view ? s.changes[view.sessionId] : undefined))
  const [open, setOpen] = useState<string>()
  const [currentTurnId, setCurrentTurnId] = useState<string>()
  const [rawTop, setRawTop] = useState(0)
  const [previewTop, setPreviewTop] = useState(0)
  const navRef = useRef<HTMLElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const [trackHeight, setTrackHeight] = useState(320)
  const [pointerY, setPointerY] = useState<number | undefined>(undefined)
  /** 键盘定位到的轮次下标；长会话只挂载它附近的刻度。 */
  const [keyboardIndex, setKeyboardIndex] = useState<number>()
  /** 最近一次交互按下是否来自指针：鼠标点击产生的焦点不应把预览固定住。 */
  const pointerFocus = useRef(false)
  /** 键盘打开的预览不随鼠标移出关闭，直到滚轮/失焦等明确结束。 */
  const [keyboardPinned, setKeyboardPinned] = useState(false)
  /** 已经跟随过的当前轮次；只在当前轮次变化时滚动导航条，避免用户手动滚动后被弹回。 */
  const followedTurn = useRef<string | undefined>(undefined)

  const turns = useMemo(() => (view ? railTurns(view) : []), [view])
  const changedByTurn = useMemo(() => turnFileCounts(changes), [changes])
  // 轮次 id 的内容不变时保持引用稳定：流式输出会让 view 每批事件都换新对象，
  // 否则滚动监听会被反复拆除重装，还会在每个事件批次同步扫描一次全部轮次。
  const turnKey = useMemo(() => turns.map((item) => item.turnId).join('\u0000'), [turns])
  const turnIds = useMemo(() => (turnKey === '' ? [] : turnKey.split('\u0000')), [turnKey])

  const pitch = useMemo(() => railPitch(turns.length, trackHeight), [turns.length, trackHeight])
  const contentHeight = useMemo(() => railContentHeight(turns.length, pitch), [turns.length, pitch])
  const fisheyeRadius = useMemo(() => fisheyeRadiusPx(pitch, turns.length), [pitch, turns.length])

  useEffect(() => {
    const nav = navRef.current
    const parent = nav?.parentElement
    if (!parent) return
    const measure = () => {
      const parentHeight = parent.clientHeight
      if (parentHeight <= 0) return
      const capped = Math.min(parentHeight * 0.92, innerHeight * 0.56)
      setTrackHeight(Math.max(160, Math.floor(capped)))
    }
    measure()
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => measure())
    observer?.observe(parent)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  useEffect(() => {
    const el = scroller?.current
    if (!el || turnIds.length < 2) return
    const sync = () => setCurrentTurnId(activeRailTurnId(el, turnIds))
    sync()
    // 滚动事件按帧合并，避免每个滚动事件都扫描一遍消息列表。
    let frame = 0
    const onScroll = () => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        sync()
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [scroller, turnIds])

  const activeTurn =
    currentTurnId !== undefined && turnIds.includes(currentTurnId) ? currentTurnId : turnIds.at(-1)

  /** 长会话只挂载有代表性的刻度；当前 / 悬停 / 键盘定位的轮次一定在其中。 */
  const renderedIndexes = useMemo(() => {
    if (turns.length <= MAX_RAIL_TICKS) return turns.map((_, index) => index)
    const indexes = new Set<number>([0, turns.length - 1])
    const addWindow = (center: number) => {
      if (center < 0) return
      for (let i = Math.max(0, center - 8); i <= Math.min(turns.length - 1, center + 8); i++) {
        indexes.add(i)
      }
    }
    addWindow(activeTurn === undefined ? -1 : turnIds.indexOf(activeTurn))
    addWindow(open === undefined ? -1 : turnIds.indexOf(open))
    addWindow(keyboardIndex ?? -1)
    const remaining = MAX_RAIL_TICKS - indexes.size
    if (remaining > 0) {
      for (let i = 0; i < remaining; i++) {
        indexes.add(Math.round((i * (turns.length - 1)) / (remaining - 1 || 1)))
      }
    }
    return [...indexes].sort((a, b) => a - b)
  }, [turns.length, turnIds, activeTurn, open, keyboardIndex])

  const jumpToIndex = (index: number) => {
    const clamped = Math.max(0, Math.min(turns.length - 1, index))
    const turnId = turnIds[clamped]
    if (turnId === undefined) return
    setCurrentTurnId(turnId)
    const handle = turnScroll?.current
    if (handle !== undefined && handle !== null) handle.scrollToTurn(turnId)
    else scrollToTurn(turnId, scroller?.current)
  }

  useLayoutEffect(() => {
    if (keyboardIndex === undefined) return
    trackRef.current?.querySelector<HTMLElement>(`[data-rail-index="${keyboardIndex}"]`)?.focus()
  }, [keyboardIndex])

  useEffect(() => {
    if (open !== undefined || activeTurn === undefined) return
    if (followedTurn.current === activeTurn) return
    followedTurn.current = activeTurn
  }, [activeTurn, open])

  const measureCenter = (index: number) => {
    const track = trackRef.current
    const trackTop = track?.offsetTop ?? 0
    const inset = turns.length > 0 ? (trackHeight - contentHeight) / 2 : 0
    return trackTop + inset + railTickCenterY(index, pitch)
  }

  const openTurn = (turnId: string, index: number) => {
    const center = measureCenter(index)
    setOpen(turnId)
    setRawTop(center)
    setPreviewTop(center)
  }

  useLayoutEffect(() => {
    const nav = navRef.current
    const card = cardRef.current
    if (open === undefined || !nav || !card) return
    const place = () =>
      setPreviewTop(
        clampPreviewTop(rawTop, card.offsetHeight, nav.getBoundingClientRect().top, innerHeight),
      )
    place()
    // 卡片内容（改动文件数、检查点）或窗口尺寸变化后重新夹取，避免超出视口。
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => place())
    observer?.observe(card)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [open, rawTop])

  useLayoutEffect(() => {
    if (open === undefined) return
    const index = turns.findIndex((item) => item.turnId === open)
    if (index < 0) return
    setRawTop(measureCenter(index))
  }, [open, pitch, trackHeight, contentHeight, turns])

  if (!view || turns.length < 2) return null
  const changed = (turnId: string) => changedByTurn.get(turnId) ?? 0
  const openIndex = turns.findIndex((item) => item.turnId === open)
  const openItem = openIndex >= 0 ? turns[openIndex] : undefined

  const focusIndex = (nextIndex: number) => {
    setKeyboardIndex(Math.max(0, Math.min(turns.length - 1, nextIndex)))
  }

  const syncPointerHover = (clientY: number) => {
    const track = trackRef.current
    if (!track || turns.length < 2) return
    const rect = track.getBoundingClientRect()
    const inset = (trackHeight - contentHeight) / 2
    const y = clientY - rect.top - inset
    const index = railIndexAtY(y, turns.length, pitch)
    openTurn(turns[index]!.turnId, index)
    setPointerY(Math.max(0, Math.min(contentHeight, y)))
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    pointerFocus.current = false
    setKeyboardPinned(true)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      focusIndex(index + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusIndex(index - 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      focusIndex(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      focusIndex(turns.length - 1)
    } else if (e.key === 'Escape' && open !== undefined) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(undefined)
    }
  }

  const trackInset = turns.length > 0 ? (trackHeight - contentHeight) / 2 : 0

  return (
    <nav
      ref={navRef}
      aria-label={t('rail.label')}
      className="absolute inset-y-0 left-0 z-10 flex w-7 items-center justify-center overflow-visible"
      onPointerDown={() => {
        // 指针操作接管：此前由键盘固定的预览不应再粘住。
        pointerFocus.current = true
        setKeyboardPinned(false)
      }}
      onMouseLeave={() => {
        if (keyboardPinned) return
        setOpen(undefined)
      }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null
        if (e.currentTarget.contains(next)) return
        setKeyboardPinned(false)
        setOpen(undefined)
      }}
    >
      <div
        ref={trackRef}
        role="presentation"
        style={{ height: trackHeight }}
        className="pointer-events-auto relative w-7 overflow-hidden rounded-full py-0"
        onWheel={(e) => {
          if (e.deltaY === 0 && e.deltaX === 0) return
          setKeyboardPinned(false)
          if (open !== undefined) setOpen(undefined)
        }}
        onPointerMove={(e) => {
          if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return
          // 鼠标接管后，预览跟随悬停；离开刻度区就应该收起。
          setKeyboardPinned(false)
          syncPointerHover(e.clientY)
        }}
        onPointerLeave={() => {
          setPointerY(undefined)
          if (keyboardPinned) return
          // 卡片是纯 tooltip，不接收指针：离开刻度轨道就收起。
          setOpen(undefined)
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          const rect = e.currentTarget.getBoundingClientRect()
          jumpToIndex(railIndexAtY(e.clientY - rect.top - trackInset, turns.length, pitch))
        }}
      >
        <ol className="relative m-0 h-full list-none p-0" style={{ height: trackHeight }}>
          {renderedIndexes.map((index) => {
            const item = turns[index]!
            const files = changed(item.turnId)
            const shown = open === item.turnId
            const isCurrent = activeTurn === item.turnId
            const centerY = trackInset + railTickCenterY(index, pitch)
            const intensity =
              pointerY === undefined
                ? 0
                : fisheyeIntensity(Math.abs(centerY - trackInset - pointerY), fisheyeRadius)
            const { widthPx, bright } = railTickMetrics(intensity, {
              shown,
              isCurrent,
              hasFiles: files > 0,
            })
            return (
              <li
                key={item.turnId}
                data-rail-turn={item.turnId}
                className="absolute right-0 left-0 m-0 flex items-center px-1.5"
                style={{
                  top: trackInset + index * pitch,
                  height: pitch,
                }}
              >
                <button
                  type="button"
                  data-rail-index={index}
                  aria-label={t('rail.jump', { turn: item.turn, text: item.user })}
                  aria-current={isCurrent ? 'location' : undefined}
                  onMouseEnter={() => {
                    openTurn(item.turnId, index)
                    const center = trackInset + railTickCenterY(index, pitch)
                    setPointerY(center - trackInset)
                  }}
                  onFocus={(e) => {
                    // 只有键盘聚焦才固定预览；鼠标点击产生的焦点仍应随指针移出关闭。
                    if (!pointerFocus.current && isKeyboardFocus(e.currentTarget)) {
                      setKeyboardPinned(true)
                    }
                    openTurn(item.turnId, index)
                  }}
                  onKeyDown={(e) => handleKeyDown(e, index)}
                  onClick={(e) => {
                    if (e.detail > 0) {
                      pointerFocus.current = false
                      setKeyboardPinned(false)
                    }
                    jumpToIndex(index)
                  }}
                  className="flex h-full w-full min-w-0 items-center rounded-full outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:ring-inset"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'h-[2px] max-w-full rounded-full transition-[width,background-color] duration-75 ease-out',
                      shown
                        ? 'bg-accent'
                        : bright
                          ? isCurrent
                            ? 'bg-fg'
                            : files > 0
                              ? 'bg-fg2'
                              : 'bg-muted'
                          : files > 0
                            ? 'bg-muted'
                            : 'bg-hair2',
                    )}
                    style={{ width: widthPx }}
                  />
                </button>
              </li>
            )
          })}
        </ol>
      </div>
      {openItem && openItem.user !== '' && (
        <div
          style={{ top: previewTop }}
          className="pointer-events-none absolute left-full z-20 w-max -translate-y-1/2 pl-2"
        >
          <div
            ref={cardRef}
            role="group"
            aria-label={openItem.user}
            className="pointer-events-none relative w-max min-w-18 max-w-72 rounded-card bg-raise px-2.5 py-1.5 text-ui shadow-2"
          >
            {/* 指向刻度的连接角，让卡片看起来贴在这条轮次上，而不是凭空浮着。 */}
            <span
              aria-hidden
              className="absolute top-1/2 -left-1 size-2 -translate-y-1/2 rotate-45 rounded-micro bg-raise"
            />
            <div className="line-clamp-3 break-words leading-snug text-pretty text-fg">
              {openItem.user}
            </div>
          </div>
        </div>
      )}
    </nav>
  )
}
