/**
 * 内嵌 PTY 终端面板（ADR-0063）。
 *
 * 使用 `@xterm/xterm` 与 `@xterm/addon-fit` 提供真实 TTY 交互。
 * 终端以当前用户身份运行，不经过命令沙箱，也不写入会话事件或模型上下文。
 */
import type { FitAddon } from '@xterm/addon-fit'
import type { ILink, ITheme, Terminal } from '@xterm/xterm'
import {
  ArrowDown,
  ArrowUp,
  MessageSquarePlus,
  RotateCcw,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  TERMINAL_DIMENSION_MAX,
  TERMINAL_DIMENSION_MIN,
  type TerminalExitEvent,
  type TerminalInfoReason,
} from '@cairn/protocol'
import { getMainApi } from './api.js'
import { fileRefsInText } from './file-refs.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { lastSegment } from './paths.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { IconButton, PanelEmpty } from './ui/index.js'

const RESIZE_DEBOUNCE_MS = 100
const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24
const SCROLLBACK_LINES = 5000
const MAX_SEARCH_MATCHES = 1000

/** 记录每个会话当前已打开的终端 ID；仅在显式关闭标签或结束终端时关闭 PTY。 */
const activeTerminals = new Map<string, string>()

export function closeSessionTerminal(sessionId: string): void {
  const terminalId = activeTerminals.get(sessionId)
  if (terminalId === undefined) return
  activeTerminals.delete(sessionId)
  const api = getMainApi()
  if (!api) return
  void api.request('terminal.close', { terminalId }).catch(() => undefined)
}

/** 将终端选区格式化为插入对话输入框的围栏代码块；空白选区返回 undefined。 */
export function formatTerminalSelectionSnippet(raw: string): string | undefined {
  const normalized = raw.replace(/\r\n?/g, '\n').trimEnd()
  if (normalized.trim() === '') return undefined
  let maxBackticks = 0
  for (const match of normalized.matchAll(/`+/g)) {
    if (match[0].length > maxBackticks) maxBackticks = match[0].length
  }
  const fence = '`'.repeat(Math.max(3, maxBackticks + 1))
  return `${fence}\n${normalized}\n${fence}\n`
}

export interface TerminalSearchMatch {
  readonly row: number
  readonly col: number
  readonly length: number
}

/** 在 xterm 活动缓冲区中按大小写不敏感查找全部非重叠命中。 */
export function findTerminalBufferMatches(
  term: Pick<Terminal, 'buffer'> | null,
  query: string,
): readonly TerminalSearchMatch[] {
  const needle = query.toLocaleLowerCase()
  if (!term || needle === '') return []
  const activeBuffer = term.buffer?.active
  if (!activeBuffer) return []
  const matches: TerminalSearchMatch[] = []
  for (let row = 0; row < activeBuffer.length; row += 1) {
    const line = activeBuffer.getLine(row)?.translateToString(false) ?? ''
    if (line === '') continue
    const lower = line.toLocaleLowerCase()
    let cursor = 0
    while (cursor <= lower.length - needle.length) {
      const idx = lower.indexOf(needle, cursor)
      if (idx === -1) break
      matches.push({ row, col: idx, length: query.length })
      if (matches.length >= MAX_SEARCH_MATCHES) return matches
      cursor = idx + needle.length
    }
  }
  return matches
}

function clampDimension(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value <= 0) return fallback
  return Math.min(TERMINAL_DIMENSION_MAX, Math.max(TERMINAL_DIMENSION_MIN, Math.floor(value)))
}

function readTermTheme(element: HTMLElement): ITheme {
  const style = getComputedStyle(element)
  const rootStyle = getComputedStyle(document.documentElement)
  const entries: Array<[string, string]> = []
  const add = (key: string, tokenName: string) => {
    const value =
      style.getPropertyValue(tokenName).trim() || rootStyle.getPropertyValue(tokenName).trim()
    if (value !== '') entries.push([key, value])
  }
  add('background', '--term-bg')
  add('foreground', '--term-fg')
  add('cursor', '--term-acc')
  add('cursorAccent', '--term-bg')
  add('selectionBackground', '--term-line')
  add('black', '--term-c0')
  add('red', '--term-c1')
  add('green', '--term-c2')
  add('yellow', '--term-c3')
  add('blue', '--term-c4')
  add('magenta', '--term-c5')
  add('cyan', '--term-c6')
  add('white', '--term-c7')
  add('brightBlack', '--term-c8')
  add('brightRed', '--term-c9')
  add('brightGreen', '--term-c10')
  add('brightYellow', '--term-c11')
  add('brightBlue', '--term-c12')
  add('brightMagenta', '--term-c13')
  add('brightCyan', '--term-c14')
  add('brightWhite', '--term-c15')
  return Object.fromEntries(entries) as ITheme
}

function unavailableMessageKey(reason: TerminalInfoReason | undefined): string {
  switch (reason) {
    case 'pty_load_failed':
      return 'terminal.reason.pty_load_failed'
    case 'shell_not_found':
      return 'terminal.reason.shell_not_found'
    case 'service_disabled':
      return 'terminal.reason.service_disabled'
    default:
      return 'terminal.reason.unknown'
  }
}

type TerminalState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unavailable'; readonly reason: TerminalInfoReason | undefined }
  | { readonly kind: 'ready'; readonly shell: string; readonly cwd: string }
  | {
      readonly kind: 'error'
      readonly message: string
      readonly shell?: string
      readonly cwd?: string
    }

export function TerminalPanel({
  sessionId,
  view,
  active,
  onOpenFile,
  onClosePanel,
}: SessionPanelContext) {
  const { t } = useTranslation('session')
  const containerRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const terminalIdRef = useRef<string | undefined>(undefined)
  const activeRef = useRef(active)
  activeRef.current = active
  const onOpenFileRef = useRef(onOpenFile)
  onOpenFileRef.current = onOpenFile
  const projectId = view?.info?.projectId
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId

  const [state, setState] = useState<TerminalState>({ kind: 'loading' })
  const [exited, setExited] = useState<TerminalExitEvent | undefined>(undefined)
  const [generation, setGeneration] = useState(0)
  const [hasSelection, setHasSelection] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFocusToken, setSearchFocusToken] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const [bufferRevision, setBufferRevision] = useState(0)

  const focusTerminalMatch = useCallback((match: TerminalSearchMatch | undefined) => {
    const instance = termRef.current
    if (!instance) return
    if (!match) {
      instance.clearSelection()
      return
    }
    instance.select(match.col, match.row, match.length)
    const offset = Math.max(0, match.row - Math.floor(instance.rows / 2))
    instance.scrollToLine(offset)
  }, [])

  const openSearch = useCallback(() => {
    setSearchOpen(true)
    setSearchFocusToken((prev) => prev + 1)
  }, [])

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    setSearchQuery('')
    setActiveMatchIndex(0)
    termRef.current?.clearSelection()
    termRef.current?.focus()
  }, [])

  const handleSendToChat = useCallback(() => {
    const snippet = formatTerminalSelectionSnippet(termRef.current?.getSelection() ?? '')
    if (!snippet) return
    window.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: snippet } }))
  }, [])

  const handleClear = useCallback(() => {
    termRef.current?.clear()
    setBufferRevision((prev) => prev + 1)
    termRef.current?.focus()
  }, [])

  const handleRestart = useCallback(() => {
    closeSessionTerminal(sessionId)
    terminalIdRef.current = undefined
    setExited(undefined)
    setHasSelection(false)
    setState({ kind: 'loading' })
    setGeneration((prev) => prev + 1)
  }, [sessionId])

  const handleClose = useCallback(() => {
    closeSessionTerminal(sessionId)
    terminalIdRef.current = undefined
    onClosePanel?.('terminal')
  }, [onClosePanel, sessionId])

  useEffect(() => {
    if (!searchOpen) return
    searchInputRef.current?.focus()
    searchInputRef.current?.select()
  }, [searchOpen, searchFocusToken])

  const searchMatches = useMemo(() => {
    if (!searchOpen || searchQuery.trim() === '') return []
    void bufferRevision
    return findTerminalBufferMatches(termRef.current, searchQuery)
  }, [bufferRevision, searchOpen, searchQuery])

  useEffect(() => {
    setActiveMatchIndex((current) =>
      searchMatches.length === 0 ? 0 : Math.min(current, searchMatches.length - 1),
    )
  }, [searchMatches.length])

  const handleSearchQueryChange = (value: string) => {
    setSearchQuery(value)
    setActiveMatchIndex(0)
    if (value.trim() === '') {
      termRef.current?.clearSelection()
      return
    }
    const nextMatches = findTerminalBufferMatches(termRef.current, value)
    focusTerminalMatch(nextMatches[0])
  }

  const stepSearchMatch = (delta: 1 | -1) => {
    if (searchMatches.length === 0) return
    const nextIndex = (activeMatchIndex + delta + searchMatches.length) % searchMatches.length
    setActiveMatchIndex(nextIndex)
    focusTerminalMatch(searchMatches[nextIndex])
  }

  useEffect(() => {
    const api = getMainApi()
    const container = containerRef.current
    if (!api || !container) {
      setState({ kind: 'unavailable', reason: 'service_disabled' })
      return
    }

    let disposed = false
    let resizeTimer: ReturnType<typeof setTimeout> | undefined
    let resizeObserver: ResizeObserver | undefined
    let themeObserver: MutationObserver | undefined
    let offData: (() => void) | undefined
    let offExit: (() => void) | undefined
    let offSelection: { dispose(): void } | undefined
    let offLinks: { dispose(): void } | undefined
    let term: Terminal | undefined
    let lastCols = 0
    let lastRows = 0
    const resolvedPathCache = new Map<string, string | null>()

    const failTerminal = (message: string) => {
      if (disposed) return
      closeSessionTerminal(sessionId)
      terminalIdRef.current = undefined
      setState((prev) => ({
        kind: 'error',
        message,
        ...(prev.kind === 'ready' ? { shell: prev.shell, cwd: prev.cwd } : {}),
      }))
    }

    const safeFit = (fitAddon: FitAddon) => {
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return false
      try {
        fitAddon.fit()
        return true
      } catch {
        return false
      }
    }

    const sendResize = (cols: number, rows: number) => {
      const id = terminalIdRef.current
      if (id === undefined || disposed) return
      const nextCols = clampDimension(cols, DEFAULT_COLS)
      const nextRows = clampDimension(rows, DEFAULT_ROWS)
      if (nextCols === lastCols && nextRows === lastRows) return
      lastCols = nextCols
      lastRows = nextRows
      void api
        .request('terminal.resize', { terminalId: id, cols: nextCols, rows: nextRows })
        .catch(() => failTerminal(t('terminal.error.resizeFailed')))
    }

    const scheduleFit = () => {
      if (disposed || !activeRef.current || !fitRef.current || !termRef.current) return
      if (resizeTimer !== undefined) clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        if (disposed || !activeRef.current || !fitRef.current || !termRef.current) return
        if (safeFit(fitRef.current)) {
          sendResize(termRef.current.cols, termRef.current.rows)
        }
      }, RESIZE_DEBOUNCE_MS)
    }

    const start = async () => {
      setState({ kind: 'loading' })
      setExited(undefined)
      setHasSelection(false)

      const info = await api.request('terminal.info', {})
      if (disposed) return
      if (!info.available) {
        setState({ kind: 'unavailable', reason: info.reason })
        return
      }

      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/xterm/css/xterm.css'),
      ])
      if (disposed) return

      const fitAddon = new FitAddon()
      const instance = new Terminal({
        cursorBlink: true,
        fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 12.5,
        lineHeight: 1.5,
        scrollback: SCROLLBACK_LINES,
        theme: readTermTheme(container),
      })
      term = instance
      termRef.current = instance
      fitRef.current = fitAddon
      instance.loadAddon(fitAddon)

      const isMac = navigator.userAgent.toLowerCase().includes('mac')
      instance.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown') return true
        const key = event.key.toLowerCase()
        const isFind = isMac
          ? event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && key === 'f'
          : event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && key === 'f'
        if (isFind) {
          event.preventDefault()
          openSearch()
          return false
        }
        const isCopy = isMac
          ? event.metaKey && !event.ctrlKey && !event.altKey && key === 'c'
          : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && key === 'c'
        if (isCopy) {
          if (instance.hasSelection()) {
            void navigator.clipboard?.writeText(instance.getSelection()).catch(() => undefined)
          }
          return false
        }
        const isPaste = isMac
          ? event.metaKey && !event.ctrlKey && !event.altKey && key === 'v'
          : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && key === 'v'
        if (isPaste) {
          if (!isMac) {
            // Chromium 原生只对 Ctrl+V 派发 paste 事件；Windows/Linux 的 Ctrl+Shift+V 需显式读取剪贴板写入。
            event.preventDefault()
            void navigator.clipboard
              ?.readText?.()
              .then((clip) => {
                if (!disposed && clip !== '') instance.paste(clip)
              })
              .catch(() => undefined)
          }
          return false
        }
        return true
      })

      offSelection = instance.onSelectionChange(() => {
        if (!disposed) setHasSelection(instance.hasSelection())
      })

      offLinks = instance.registerLinkProvider({
        provideLinks(bufferLineNumber, callback) {
          const currentProjectId = projectIdRef.current
          if (disposed || !currentProjectId || !onOpenFileRef.current) {
            callback(undefined)
            return
          }
          const lineText =
            instance.buffer.active.getLine(bufferLineNumber - 1)?.translateToString(false) ?? ''
          const refs = fileRefsInText(lineText)
          if (refs.length === 0) {
            callback(undefined)
            return
          }
          const uncached = [
            ...new Set(
              refs.map((item) => item.ref.path).filter((path) => !resolvedPathCache.has(path)),
            ),
          ]
          const finish = () => {
            if (disposed) return
            const links: ILink[] = []
            for (const { ref, start, end } of refs) {
              const resolvedPath = resolvedPathCache.get(ref.path)
              if (!resolvedPath) continue
              links.push({
                range: {
                  start: { x: start + 1, y: bufferLineNumber },
                  end: { x: end, y: bufferLineNumber },
                },
                text: lineText.slice(start, end),
                activate: () => {
                  onOpenFileRef.current?.(resolvedPath, ref.line)
                },
              })
            }
            callback(links.length > 0 ? links : undefined)
          }
          if (uncached.length === 0) {
            finish()
            return
          }
          void api
            .request('fs.exists', { projectId: currentProjectId, paths: uncached })
            .then((res) => {
              for (const candidate of uncached) {
                resolvedPathCache.set(candidate, res.resolved[candidate] ?? null)
              }
              finish()
            })
            .catch(() => {
              if (!disposed) callback(undefined)
            })
        },
      })

      instance.open(container)
      safeFit(fitAddon)

      const initialCols = clampDimension(instance.cols, DEFAULT_COLS)
      const initialRows = clampDimension(instance.rows, DEFAULT_ROWS)
      lastCols = initialCols
      lastRows = initialRows

      // 先订阅事件再 open，避免错过首批输出或快速退出事件
      const pendingEvents: Array<
        | { readonly kind: 'data'; readonly data: string }
        | { readonly kind: 'exit'; readonly event: TerminalExitEvent }
      > = []
      let openedId: string | undefined

      const writeChunk = (chunk: string) => {
        instance.write(chunk, () => {
          if (!disposed) setBufferRevision((prev) => prev + 1)
        })
      }

      const handleExit = (ev: TerminalExitEvent) => {
        if (ev.terminalId !== openedId) return
        activeTerminals.delete(sessionId)
        terminalIdRef.current = undefined
        setExited(ev)
      }

      offData = api.on('terminal.data', (ev) => {
        if (openedId === undefined) {
          pendingEvents.push({ kind: 'data', data: ev.data })
          return
        }
        if (ev.terminalId === openedId) {
          writeChunk(ev.data)
        }
      })

      offExit = api.on('terminal.exit', (ev) => {
        if (openedId === undefined) {
          pendingEvents.push({ kind: 'exit', event: ev })
          return
        }
        handleExit(ev)
      })

      try {
        const result = await api.request('terminal.open', {
          sessionId,
          cols: initialCols,
          rows: initialRows,
        })
        if (disposed) return

        openedId = result.terminalId
        terminalIdRef.current = result.terminalId
        activeTerminals.set(sessionId, result.terminalId)

        if (result.snapshot !== '') {
          writeChunk(result.snapshot)
        }
        for (const item of pendingEvents) {
          if (item.kind === 'data') {
            writeChunk(item.data)
          } else {
            handleExit(item.event)
          }
        }
        pendingEvents.length = 0

        instance.onData((data) => {
          const id = terminalIdRef.current
          if (id === undefined || disposed) return
          void api
            .request('terminal.write', { terminalId: id, data })
            .catch(() => failTerminal(t('terminal.error.writeFailed')))
        })

        setState({ kind: 'ready', shell: result.shell, cwd: result.cwd })
        if (activeRef.current) {
          instance.focus()
        }

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(scheduleFit)
          resizeObserver.observe(container)
        }
        if (typeof MutationObserver !== 'undefined') {
          themeObserver = new MutationObserver(() => {
            instance.options.theme = readTermTheme(container)
          })
          themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['class', 'data-theme'],
          })
        }
      } catch (err) {
        if (disposed) return
        const message = err instanceof Error ? err.message : String(err)
        setState({ kind: 'error', message: t('terminal.error.openFailed', { message }) })
      }
    }

    void start()

    return () => {
      disposed = true
      if (resizeTimer !== undefined) clearTimeout(resizeTimer)
      resizeObserver?.disconnect()
      themeObserver?.disconnect()
      offData?.()
      offExit?.()
      offSelection?.dispose()
      offLinks?.dispose()
      term?.dispose()
      termRef.current = null
      fitRef.current = null
      terminalIdRef.current = undefined
    }
  }, [generation, openSearch, sessionId, t])

  // 切回终端标签或展开侧栏时重新适配尺寸并聚焦
  useEffect(() => {
    if (!active || state.kind !== 'ready') return
    const container = containerRef.current
    const fitAddon = fitRef.current
    const term = termRef.current
    const api = getMainApi()
    if (!container || !fitAddon || !term) return
    if (container.clientWidth > 0 && container.clientHeight > 0) {
      try {
        fitAddon.fit()
        const id = terminalIdRef.current
        if (id !== undefined && api) {
          const cols = clampDimension(term.cols, DEFAULT_COLS)
          const rows = clampDimension(term.rows, DEFAULT_ROWS)
          void api.request('terminal.resize', { terminalId: id, cols, rows }).catch(() => undefined)
        }
      } catch {
        // 忽略布局尚未就绪时的 fit 错误
      }
    }
    term.focus()
  }, [active, state.kind])

  const shellLabel =
    state.kind === 'ready' || (state.kind === 'error' && state.shell !== undefined)
      ? lastSegment(state.shell ?? '')
      : undefined
  const cwdLabel =
    state.kind === 'ready' || (state.kind === 'error' && state.cwd !== undefined)
      ? state.cwd
      : undefined
  const trimmedQuery = searchQuery.trim()
  const searchStatus =
    trimmedQuery === ''
      ? ''
      : searchMatches.length === 0
        ? t('find.noResults')
        : t('find.count', { current: activeMatchIndex + 1, total: searchMatches.length })

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper">
      <div className="flex shrink-0 items-center gap-2 border-b-hairline border-hair px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-note">
          <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-muted" />
          {shellLabel !== undefined && (
            <span className="shrink-0 font-mono font-medium text-fg">{shellLabel}</span>
          )}
          {cwdLabel !== undefined && (
            <span className="min-w-0 truncate text-faint" title={cwdLabel}>
              {cwdLabel}
            </span>
          )}
          <span className="shrink-0 rounded-full bg-sunk px-2 py-0.5 text-micro text-muted">
            {t('terminal.unsandboxedBadge')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            label={t('terminal.sendToChat')}
            size="icon-sm"
            disabled={state.kind !== 'ready' || !hasSelection}
            onClick={handleSendToChat}
          >
            <MessageSquarePlus />
          </IconButton>
          <IconButton
            label={t('terminal.search')}
            size="icon-sm"
            aria-pressed={searchOpen}
            disabled={state.kind !== 'ready'}
            onClick={() => (searchOpen ? closeSearch() : openSearch())}
          >
            <Search />
          </IconButton>
          <IconButton
            label={t('terminal.clear')}
            size="icon-sm"
            disabled={state.kind !== 'ready'}
            onClick={handleClear}
          >
            <Trash2 />
          </IconButton>
          <IconButton
            label={t('terminal.restart')}
            size="icon-sm"
            disabled={state.kind === 'unavailable' || state.kind === 'loading'}
            onClick={handleRestart}
          >
            <RotateCcw />
          </IconButton>
          <IconButton label={t('terminal.close')} size="icon-sm" onClick={handleClose}>
            <X />
          </IconButton>
        </div>
      </div>

      {state.kind === 'unavailable' ? (
        <PanelEmpty icon={<SquareTerminal />} hint={t(unavailableMessageKey(state.reason))}>
          {t('terminal.unavailableTitle')}
        </PanelEmpty>
      ) : state.kind === 'error' ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
          <p role="alert" className="text-ui text-danger">
            {state.message}
          </p>
          <button
            type="button"
            onClick={handleRestart}
            className="rounded-item bg-sunk px-3 py-1.5 text-note font-medium text-fg transition-colors hover:bg-hover"
          >
            {t('terminal.restart')}
          </button>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col bg-term-bg">
          {searchOpen && state.kind === 'ready' && (
            <div
              role="search"
              className="absolute top-2 right-2 z-20 flex h-8 max-w-[calc(100%-16px)] items-center gap-1 rounded-item border-hairline border-hair2 bg-raise px-2 shadow-2"
            >
              <Search aria-hidden className="ml-0.5 size-3.5 shrink-0 text-muted" />
              <input
                ref={searchInputRef}
                aria-label={t('terminal.searchPlaceholder')}
                placeholder={t('terminal.searchPlaceholder')}
                className="h-full w-36 min-w-0 bg-transparent text-note text-fg outline-none placeholder:text-faint"
                value={searchQuery}
                onChange={(event) => handleSearchQueryChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    closeSearch()
                    return
                  }
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  stepSearchMatch(event.shiftKey ? -1 : 1)
                }}
              />
              <span
                aria-live="polite"
                className="tabular min-w-[38px] shrink-0 text-right text-caption text-muted"
              >
                {searchStatus}
              </span>
              <IconButton
                label={t('find.previous')}
                size="icon-sm"
                disabled={searchMatches.length === 0}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => stepSearchMatch(-1)}
              >
                <ArrowUp />
              </IconButton>
              <IconButton
                label={t('find.next')}
                size="icon-sm"
                disabled={searchMatches.length === 0}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => stepSearchMatch(1)}
              >
                <ArrowDown />
              </IconButton>
              <IconButton label={t('find.close')} size="icon-sm" onClick={closeSearch}>
                <X />
              </IconButton>
            </div>
          )}
          {state.kind === 'loading' && (
            <div className="px-3 py-2 text-note text-term-dim">{t('terminal.connecting')}</div>
          )}
          <div
            ref={containerRef}
            aria-label={t('terminal.ariaLabel')}
            className="min-h-0 flex-1 overflow-hidden p-2"
          />
          {exited !== undefined && (
            <div
              role="status"
              className="flex shrink-0 items-center justify-between gap-2 border-t-hairline border-term-line bg-term-bg px-3 py-1.5 text-note text-term-dim"
            >
              <span>
                {exited.signal !== undefined && exited.signal !== 0
                  ? t('terminal.exitedWithSignal', { signal: exited.signal })
                  : t('terminal.exitedWithCode', { code: exited.exitCode })}
              </span>
              <button
                type="button"
                onClick={handleRestart}
                className="text-note font-medium text-term-acc hover:underline"
              >
                {t('terminal.restart')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
