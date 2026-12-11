/**
 * 检查点与撤销（M2-08，视觉规范 §6；替换 M1-16b 的 `UndoTurn`）：
 *
 * - **撤销确认框**（危险操作确认框）：模糊遮罩、红色图标；标题写清动作（“撤销第 3 轮的改动？”，不是最后一轮时
 *   是“撤销第 3 轮及之后的改动？”），正文说明后果，列出受影响的文件和各自的结果（恢复 / 恢复原内容 / 删除）；
 *   两个等宽按钮，按钮写明数量（“撤销 2 个文件”）。打开时先预览（`checkpoint.preview`），确认后恢复
 *   （`checkpoint.restore`）。对话记录保留。
 * - **入口**：轮次操作中的“撤销本轮”（这一轮有检查点时）；左侧的对话导航条（`TurnRail`）每轮一条横线，
 *   悬停预览这一轮，可以“回到这一轮之前”。
 * - **恢复标记**：恢复之后，在当时最后一条消息下方显示“已撤销到第 N 轮开始之前 · 时间”；最近一次恢复旁边是
 *   “撤销这次恢复”（恢复到恢复前自动保存的检查点）。
 *
 * 会话正在运行或等待审批时不能恢复（按钮不可用）。预览或恢复失败时错误由错误横幅显示。
 */
import { RotateCcw, TriangleAlert, Undo2 } from 'lucide-react'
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
import { sessionStatus, type CheckpointView, type RestoreView, type SessionView } from '@cairn/core'
import type { CheckpointFileChange, ContentPart, SessionStatus } from '@cairn/protocol'
import { FileTypeIcon } from './file-icons.js'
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
import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  IconButton,
  Spinner,
} from './ui/index.js'

/** 可以恢复检查点的会话状态：没有在运行或等待审批。 */
const RESTORE_STATUSES: ReadonlySet<SessionStatus> = new Set(['idle', 'failed', 'interrupted'])

/** 会话现在能否恢复检查点。 */
export function useCanRestore(view: SessionView | undefined): boolean {
  const awaiting = useSessionStore(
    (s) => view !== undefined && s.awaitingTurn[view.sessionId] === true,
  )
  return view !== undefined && !awaiting && RESTORE_STATUSES.has(sessionStatus(view))
}

/** 每一轮是第几轮（按用户消息的顺序，从 1 开始）。 */
export function turnNumbers(view: SessionView): ReadonlyMap<string, number> {
  const numbers = new Map<string, number>()
  for (const message of view.messages) {
    if (message.turnId !== undefined && !numbers.has(message.turnId)) {
      numbers.set(message.turnId, numbers.size + 1)
    }
  }
  return numbers
}

/** 每一轮开始时的检查点（同一轮有多个时取第一个）。 */
export function turnCheckpoints(view: SessionView): ReadonlyMap<string, CheckpointView> {
  const map = new Map<string, CheckpointView>()
  for (const checkpoint of view.checkpoints) {
    if (checkpoint.reason === 'turn_start' && checkpoint.turnId && !map.has(checkpoint.turnId)) {
      map.set(checkpoint.turnId, checkpoint)
    }
  }
  return map
}

/** 时间（时:分；不是今天时加上日期）。 */
export function formatTime(ts: number, language: string, now = Date.now()): string {
  const date = new Date(ts)
  const today = new Date(now).toDateString() === date.toDateString()
  return date.toLocaleString(language, {
    ...(today ? {} : { month: 'numeric', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** 一个可以恢复到的检查点，以及确认框的说法。 */
export interface RestoreTarget {
  readonly checkpointId: string
  /** 回到第几轮开始之前；undefined 表示撤销一次恢复（回到恢复之前）。 */
  readonly turn: number | undefined
  /** 这一轮之后还有别的轮次（标题写“及之后”）。 */
  readonly later: boolean
}

/** 恢复的说明：回到第几轮之前，或撤销了上一次恢复。 */
function restoreLabel(view: SessionView, restore: RestoreView, turns: ReadonlyMap<string, number>) {
  const target = view.checkpoints.findLast(
    (c) => c.checkpointId === restore.checkpointId && c.seq < restore.seq,
  )
  if (target?.reason === 'before_restore') return { key: 'checkpoint.restored.undo' } as const
  const turn = target?.turnId === undefined ? undefined : turns.get(target.turnId)
  return turn === undefined
    ? ({ key: 'checkpoint.restored.other' } as const)
    : ({ key: 'checkpoint.restored.turn', turn } as const)
}

/** 每条消息下方要显示的恢复（按 messageId）：恢复发生时的最后一条消息。 */
export function restoresByMessage(view: SessionView): ReadonlyMap<string, readonly RestoreView[]> {
  const map = new Map<string, RestoreView[]>()
  for (const restore of view.restores) {
    const message = view.messages.findLast((m) => m.seq < restore.seq)
    if (!message) continue
    const list = map.get(message.messageId)
    if (list) list.push(restore)
    else map.set(message.messageId, [restore])
  }
  return map
}

/** 消息下方的恢复标记；最近一次恢复可以撤销。 */
export function RestoreMarks({
  view,
  restores,
}: {
  readonly view: SessionView
  readonly restores: readonly RestoreView[]
}) {
  const { t, i18n } = useTranslation('session')
  const canRestore = useCanRestore(view)
  const [target, setTarget] = useState<RestoreTarget>()
  const turns = turnNumbers(view)
  const latest = view.restores.at(-1)
  // 恢复前自动保存的检查点紧挨在恢复之前
  const before = latest && view.checkpoints.findLast((c) => c.seq < latest.seq)
  return (
    <>
      {restores.map((restore) => {
        const label = restoreLabel(view, restore, turns)
        const undoable = restore === latest && before?.reason === 'before_restore'
        return (
          <div
            key={restore.seq}
            className="mt-3 flex items-center gap-2 rounded-card bg-sunk px-3.5 py-2 text-ui text-fg2"
          >
            <RotateCcw aria-hidden className="size-3.5 shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              {t(label.key, {
                turn: 'turn' in label ? label.turn : undefined,
                time: formatTime(restore.ts, i18n.language),
              })}
            </span>
            {undoable && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!canRestore}
                onClick={() =>
                  setTarget({ checkpointId: before.checkpointId, turn: undefined, later: false })
                }
              >
                {t('checkpoint.undoRestore')}
              </Button>
            )}
          </div>
        )
      })}
      <RestoreDialog
        sessionId={view.sessionId}
        target={target}
        checkpoint={view.checkpoints.find((c) => c.checkpointId === target?.checkpointId)}
        onClose={() => setTarget(undefined)}
      />
    </>
  )
}

/** 轮次操作中的“撤销本轮”。 */
export function UndoTurnButton({
  view,
  turnId,
}: {
  readonly view: SessionView
  readonly turnId: string
}) {
  const { t } = useTranslation('session')
  const canRestore = useCanRestore(view)
  const [target, setTarget] = useState<RestoreTarget>()
  const checkpoint = turnCheckpoints(view).get(turnId)
  const turns = turnNumbers(view)
  const turn = turns.get(turnId)
  if (!checkpoint || turn === undefined) return null
  return (
    <>
      <IconButton
        label={t('undo.button')}
        size="icon-sm"
        disabled={!canRestore}
        onClick={() =>
          setTarget({ checkpointId: checkpoint.checkpointId, turn, later: turn < turns.size })
        }
      >
        <Undo2 />
      </IconButton>
      <RestoreDialog
        sessionId={view.sessionId}
        target={target}
        checkpoint={view.checkpoints.find((c) => c.checkpointId === target?.checkpointId)}
        onClose={() => setTarget(undefined)}
      />
    </>
  )
}

const FILE_ORDER: Record<CheckpointFileChange['status'], number> = {
  modified: 0,
  added: 1,
  deleted: 2,
}

/** 撤销确认框：打开时预览受影响的文件，确认后恢复。 */
export function RestoreDialog({
  sessionId,
  target,
  checkpoint,
  onClose,
}: {
  readonly sessionId: string
  readonly target: RestoreTarget | undefined
  /** 要恢复到的检查点（P1-6：列出没有纳入检查点的文件与警告）。 */
  readonly checkpoint: CheckpointView | undefined
  readonly onClose: () => void
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const previewRestore = useSessionStore((s) => s.previewRestore)
  const restoreCheckpoint = useSessionStore((s) => s.restoreCheckpoint)
  const [files, setFiles] = useState<readonly CheckpointFileChange[]>()
  const [busy, setBusy] = useState(false)
  const checkpointId = target?.checkpointId

  useEffect(() => {
    if (checkpointId === undefined) return
    let cancelled = false
    setFiles(undefined)
    void previewRestore(sessionId, checkpointId).then((plan) => {
      if (cancelled) return
      if (plan) setFiles(plan.files)
      else onClose()
    })
    return () => {
      cancelled = true
    }
    // onClose 每次渲染都是新的函数，只按检查点重新预览
  }, [previewRestore, sessionId, checkpointId])

  const sorted = useMemo(
    () =>
      files &&
      [...files].sort(
        (a, b) => FILE_ORDER[a.status] - FILE_ORDER[b.status] || a.path.localeCompare(b.path),
      ),
    [files],
  )

  const confirm = async () => {
    if (checkpointId === undefined) return
    setBusy(true)
    await restoreCheckpoint(sessionId, checkpointId)
    setBusy(false)
    onClose()
  }

  const title =
    target?.turn === undefined
      ? t('undo.title.restore')
      : t(target.later ? 'undo.title.since' : 'undo.title.last', { turn: target.turn })
  const description =
    target?.turn === undefined
      ? t('undo.description.restore')
      : t('undo.description.turn', { turn: target.turn })

  return (
    <Dialog open={target !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        tone="danger"
        icon={<TriangleAlert />}
        className="flex max-h-[calc(100vh-64px)] flex-col"
      >
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {(checkpoint?.skippedLarge.length ?? 0) > 0 && (
          <div className="mt-3 rounded-item bg-sunk px-3 py-2 text-note text-fg2">
            {t('undo.skippedLarge', { count: checkpoint!.skippedLarge.length })}{' '}
            <code className="font-mono">{checkpoint!.skippedLarge.join(', ')}</code>
          </div>
        )}
        {checkpoint?.warnings !== undefined && checkpoint.warnings !== '' && (
          <div className="mt-2 rounded-item bg-sunk px-3 py-2 text-note text-fg2">
            {t('undo.warnings')} <code className="font-mono">{checkpoint.warnings}</code>
          </div>
        )}
        {sorted === undefined ? (
          <div className="mt-4 flex items-center gap-2 text-ui text-muted">
            <Spinner />
            {t('undo.loading')}
          </div>
        ) : sorted.length === 0 ? (
          <div className="mt-4 rounded-item bg-sunk px-3 py-2 text-ui text-fg2">
            {t('undo.noFiles')}
          </div>
        ) : (
          <ul
            aria-label={t('undo.files')}
            className="mt-4 flex min-h-0 flex-col overflow-y-auto rounded-item bg-sunk py-1"
          >
            {sorted.map((file) => (
              <li key={file.path} className="flex items-center gap-3 px-3 py-1 text-ui">
                <FileTypeIcon name={file.path} />
                <code className="min-w-0 flex-1 truncate font-mono text-note text-fg">
                  {file.path}
                </code>
                <span
                  className={
                    file.status === 'deleted'
                      ? 'shrink-0 text-note text-danger'
                      : 'shrink-0 text-note text-muted'
                  }
                >
                  {t(`undo.file.${file.status}`)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <Button
            variant="danger"
            disabled={busy || sorted === undefined || sorted.length === 0}
            onClick={() => void confirm()}
          >
            {t('undo.confirm', { count: sorted?.length ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const textOf = (parts: readonly ContentPart[]) =>
  parts
    .flatMap((p) => (p.type === 'text' ? [p.text] : []))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()

export interface RailTurn {
  readonly turnId: string
  readonly turn: number
  readonly user: string
  readonly reply: string
  readonly checkpoint: CheckpointView | undefined
}

/** 导航条的每一轮：用户消息、回复的开头与这一轮开始时的检查点。 */
export function railTurns(view: SessionView): RailTurn[] {
  const turns = turnNumbers(view)
  const checkpoints = turnCheckpoints(view)
  return [...turns].map(([turnId, turn]) => {
    const messages = view.messages.filter((m) => m.turnId === turnId)
    const user = messages.find((m) => m.role === 'user')
    const reply = messages.find((m) => m.role === 'assistant' && textOf(m.content) !== '')
    return {
      turnId,
      turn,
      user: user ? textOf(user.content) : '',
      reply: reply ? textOf(reply.content) : '',
      checkpoint: checkpoints.get(turnId),
    }
  })
}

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
  const railHovered = useRef(false)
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
    const clamped = Math.max(0, Math.min(turns.length - 1, nextIndex))
    const track = trackRef.current
    track?.querySelectorAll('button')[clamped]?.focus()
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
      onMouseLeave={() => {
        if (keyboardPinned) return
        const focused = document.activeElement
        if (!navRef.current?.contains(focused) || !isKeyboardFocus(focused)) {
          setOpen(undefined)
        }
      }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null
        if (e.currentTarget.contains(next)) return
        if (next === null && keyboardPinned) return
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
        onPointerEnter={() => {
          railHovered.current = true
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse' || e.pointerType === 'pen') syncPointerHover(e.clientY)
        }}
        onPointerLeave={() => {
          railHovered.current = false
          setPointerY(undefined)
        }}
      >
        <ol className="relative m-0 h-full list-none p-0" style={{ height: trackHeight }}>
          {turns.map((item, index) => {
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
                  aria-label={t('rail.jump', { turn: item.turn, text: item.user })}
                  aria-current={isCurrent ? 'location' : undefined}
                  onMouseEnter={() => {
                    openTurn(item.turnId, index)
                    const center = trackInset + railTickCenterY(index, pitch)
                    setPointerY(center - trackInset)
                  }}
                  onFocus={() => {
                    setKeyboardPinned(true)
                    openTurn(item.turnId, index)
                  }}
                  onKeyDown={(e) => handleKeyDown(e, index)}
                  onClick={() => {
                    setCurrentTurnId(item.turnId)
                    const handle = turnScroll?.current
                    if (handle !== undefined && handle !== null) handle.scrollToTurn(item.turnId)
                    else scrollToTurn(item.turnId, scroller?.current)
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
      {openItem && (
        <div
          style={{ top: previewTop }}
          className="pointer-events-none absolute left-full z-20 w-72 -translate-y-1/2 pl-2"
        >
          <div
            ref={cardRef}
            role="group"
            aria-label={
              openItem.user !== '' ? openItem.user : t('rail.turn', { turn: openItem.turn })
            }
            className="pointer-events-auto w-72 shrink-0 rounded-card bg-raise px-3 py-2.5 text-ui shadow-2"
          >
            <div className="line-clamp-3 leading-snug text-fg">
              {openItem.user !== '' ? openItem.user : t('rail.turn', { turn: openItem.turn })}
            </div>
          </div>
        </div>
      )}
    </nav>
  )
}
