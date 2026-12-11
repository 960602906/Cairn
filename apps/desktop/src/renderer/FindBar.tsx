/**
 * 会话内查找条（⌘F / Ctrl+F）：在对话正文里查找文本，Enter / Shift+Enter 或按钮在结果间跳转。
 *
 * 短会话仍然直接搜索渲染后的 DOM；长会话虚拟滚动时未渲染轮次不在 DOM 里，改为先查
 * `session view` 数据索引，命中后滚到对应轮次，再在已渲染的 DOM 里取 Range 高亮
 * （M11-02）。高亮用 CSS Custom Highlight API，直接作用于渲染后的 Markdown、代码与工具输出，
 * 不改渲染结构；当前结果用另一层高亮并滚到视野中央。
 */
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { findTextRanges, matchElement } from './find-text.js'
import { findHits, type FindHit, type FindTurn } from './message-stream/find-index.js'
import { findTurnElements } from './message-stream/virtualization.js'
import { IconButton } from './ui/index.js'

const ALL_HIGHLIGHT = 'cairn-find'
const ACTIVE_HIGHLIGHT = 'cairn-find-active'
const NO_MATCHES: readonly Range[] = []
const NO_HITS: readonly FindHit[] = []

type HighlightCtor = new (...ranges: Range[]) => unknown

interface HighlightRegistry {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}

function highlightSupport():
  { readonly create: HighlightCtor; readonly registry: HighlightRegistry } | undefined {
  const create = (globalThis as { Highlight?: unknown }).Highlight as HighlightCtor | undefined
  const registry = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights
  return typeof create === 'function' && registry !== undefined ? { create, registry } : undefined
}

/** 命中在收起的折叠区里时先展开，否则 h-0 的内容滚不出来。 */
function expandCollapsed(element: Element): boolean {
  let expanded = false
  let node: Element | null = element
  while (node !== null) {
    const closed: Element | null = node.closest('[data-collapsible-content][data-state="closed"]')
    if (!(closed instanceof HTMLElement)) break
    // 收起的 CollapsibleTrigger 不带 aria-controls（Radix 只在展开时设置），
    // 按根节点下的按钮 + aria-expanded 找触发器。
    const trigger = closed.parentElement?.querySelector<HTMLElement>('button[aria-expanded]')
    if (trigger == null) break
    trigger.click()
    expanded = true
    node = closed.parentElement
  }
  return expanded
}

export function FindBar({
  open,
  root,
  revision,
  focusToken,
  onClose,
  turns,
  onRevealTurn,
}: {
  readonly open: boolean
  /** 搜索范围：对话正文容器的 ref。 */
  readonly root: RefObject<HTMLElement | null>
  /** 对话内容变化时重新计算（流式更新也用它触发）。 */
  readonly revision: unknown
  /** 再次按 ⌘F 时递增：把焦点交回输入框并全选。 */
  readonly focusToken: number
  readonly onClose: () => void
  /** 虚拟滚动时长会话的数据索引；不传时沿用 DOM 查找。 */
  readonly turns?: readonly FindTurn[] | undefined
  /** 滚到某一轮；该轮渲染出来后由本组件在 DOM 里高亮。 */
  readonly onRevealTurn?: ((turnId: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<readonly Range[]>([])
  const [hits, setHits] = useState<readonly FindHit[]>([])
  const [active, setActive] = useState(0)

  // 关闭后清空查询：下次打开从空白开始，也不会留下旧高亮。
  useEffect(() => {
    if (open) return
    setQuery('')
    setMatches(NO_MATCHES)
    setHits(NO_HITS)
    setActive(0)
  }, [open])

  // 数据索引：查询或索引变化时重算命中。流式输出不改已持久化的消息，所以不必每个 token 重扫。
  useEffect(() => {
    if (!open || turns === undefined || query.trim() === '') {
      setHits(NO_HITS)
      if (turns !== undefined) setActive(0)
      return
    }
    const timer = window.setTimeout(() => {
      const found = findHits(turns, query)
      setHits(found.length === 0 ? NO_HITS : found)
      setActive((current) => (found.length === 0 ? 0 : Math.min(current, found.length - 1)))
    }, 100)
    return () => window.clearTimeout(timer)
  }, [open, turns, query])

  // DOM 查找：短会话或没有数据索引时使用，尽量保持当前序号。
  useEffect(() => {
    if (turns !== undefined) return
    const element = root.current
    if (!open || query === '' || element === null) {
      setMatches(NO_MATCHES)
      setActive(0)
      return
    }
    const timer = window.setTimeout(() => {
      const found = findTextRanges(element, query)
      setMatches(found.length === 0 ? NO_MATCHES : found)
      setActive((current) => (found.length === 0 ? 0 : Math.min(current, found.length - 1)))
    }, 100)
    return () => window.clearTimeout(timer)
  }, [open, query, revision, root, turns])

  // 高亮：全部命中一种颜色，当前命中另一种；关闭或卸载时移除。
  useEffect(() => {
    if (!open) return
    const support = highlightSupport()
    if (support === undefined) return
    support.registry.set(ALL_HIGHLIGHT, new support.create(...matches))
    const current = matches[active]
    if (current === undefined) support.registry.delete(ACTIVE_HIGHLIGHT)
    else support.registry.set(ACTIVE_HIGHLIGHT, new support.create(current))
    return () => {
      support.registry.delete(ALL_HIGHLIGHT)
      support.registry.delete(ACTIVE_HIGHLIGHT)
    }
  }, [open, matches, active])

  // 打开或再次按 ⌘F：聚焦并全选，直接输入就能换查询。
  useEffect(() => {
    if (!open) return
    input.current?.focus()
    input.current?.select()
  }, [open, focusToken])

  // DOM 模式：当前结果滚到视野中央，落在收起的活动组里时先展开。
  useEffect(() => {
    if (!open || turns !== undefined) return
    const range = matches[active]
    if (range === undefined) return
    const element = matchElement(range)
    if (element === undefined) return
    const expanded = expandCollapsed(element)
    const scroll = () => {
      if (typeof element.scrollIntoView === 'function') {
        element.scrollIntoView({ block: 'center' })
      }
    }
    if (!expanded) {
      scroll()
      return
    }
    // 等 React 更新 data-state 并完成布局后再滚动。
    const frame = requestAnimationFrame(() => requestAnimationFrame(scroll))
    return () => cancelAnimationFrame(frame)
  }, [open, turns, matches, active])

  // 数据模式：先滚到命中轮次，等虚拟列表渲染出该轮后再取 Range 高亮。
  useEffect(() => {
    if (!open || turns === undefined) return
    const hit = hits[active]
    if (hit === undefined) {
      setMatches(NO_MATCHES)
      return
    }
    let cancelled = false
    let timer: number | undefined
    let attempts = 0
    const attempt = () => {
      if (cancelled) return
      const element = root.current
      if (element === null) return
      const turn = findTurnElements(element, hit.turnId)
      // 虚拟滚动时一轮拆成多个单元：只渲染了一部分时序号对不上，同样先请求整轮渲染。
      if (turn.length === 0 || turn.some((unit) => unit.hasAttribute('data-turn-partial'))) {
        // 虚拟列表还没渲染这一轮：滚过去，下一轮重试。
        onRevealTurn?.(hit.turnId)
        if (attempts++ < 20) timer = window.setTimeout(attempt, 30)
        return
      }
      const found = turn.flatMap((unit) => findTextRanges(unit, query))
      if (found.length === 0) {
        // 数据索引与渲染文本可能因 Markdown/折叠差异对不上：保持计数，但不高亮。
        setMatches(NO_MATCHES)
        return
      }
      const range = found[Math.min(hit.ordinal, found.length - 1)]!
      setMatches(found)
      const target = matchElement(range)
      if (target === undefined) return
      const expanded = expandCollapsed(target)
      const scroll = () => {
        if (typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'center' })
        }
      }
      if (!expanded) {
        scroll()
        return
      }
      requestAnimationFrame(() => requestAnimationFrame(scroll))
    }
    attempt()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [open, turns, hits, active, query, root, onRevealTurn])

  if (!open) return null

  const total = turns === undefined ? matches.length : hits.length
  const step = (delta: 1 | -1) => {
    if (total === 0) return
    setActive((current) => (current + delta + total) % total)
  }
  const trimmed = query.trim()
  const status =
    trimmed === ''
      ? ''
      : total === 0
        ? t('find.noResults')
        : t('find.count', { current: active + 1, total })

  return (
    <div
      role="search"
      className="absolute top-2.5 right-3 z-20 flex h-9 items-center gap-1 rounded-item border-hairline border-hair bg-raise px-2 shadow-2"
    >
      <Search aria-hidden className="ml-0.5 size-3.5 shrink-0 text-muted" />
      <input
        ref={input}
        aria-label={t('find.placeholder')}
        placeholder={t('find.placeholder')}
        className="h-full w-[180px] min-w-0 bg-transparent text-note text-fg outline-none placeholder:text-faint"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={(event) => {
          // 输入法组字时的 Esc / Enter 属于候选词操作，不关闭、也不跳转。
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
            return
          }
          if (event.key !== 'Enter') return
          event.preventDefault()
          step(event.shiftKey ? -1 : 1)
        }}
      />
      <span
        aria-live="polite"
        className="tabular min-w-[42px] shrink-0 text-right text-caption text-muted"
      >
        {status}
      </span>
      <IconButton
        label={t('find.previous')}
        size="icon-sm"
        disabled={total === 0}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => step(-1)}
      >
        <ArrowUp />
      </IconButton>
      <IconButton
        label={t('find.next')}
        size="icon-sm"
        disabled={total === 0}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => step(1)}
      >
        <ArrowDown />
      </IconButton>
      <IconButton label={t('find.close')} size="icon-sm" onClick={onClose}>
        <X />
      </IconButton>
    </div>
  )
}
