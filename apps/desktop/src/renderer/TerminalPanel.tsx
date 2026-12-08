/**
 * 内嵌 PTY 终端面板（ADR-0063）。
 *
 * 使用 `@xterm/xterm` 与 `@xterm/addon-fit` 提供真实 TTY 交互。
 * 终端以当前用户身份运行，不经过命令沙箱，也不写入会话事件或模型上下文。
 */
import type { FitAddon } from '@xterm/addon-fit'
import type { ITheme, Terminal } from '@xterm/xterm'
import { RotateCcw, SquareTerminal, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  TERMINAL_DIMENSION_MAX,
  TERMINAL_DIMENSION_MIN,
  type TerminalExitEvent,
  type TerminalInfoReason,
} from '@cairn/protocol'
import { getMainApi } from './api.js'
import { lastSegment } from './paths.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { IconButton, PanelEmpty } from './ui/index.js'

const RESIZE_DEBOUNCE_MS = 100
const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24
const SCROLLBACK_LINES = 5000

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

export function TerminalPanel({ sessionId, active, onClosePanel }: SessionPanelContext) {
  const { t } = useTranslation('session')
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const terminalIdRef = useRef<string | undefined>(undefined)
  const activeRef = useRef(active)
  activeRef.current = active

  const [state, setState] = useState<TerminalState>({ kind: 'loading' })
  const [exited, setExited] = useState<TerminalExitEvent | undefined>(undefined)
  const [generation, setGeneration] = useState(0)

  const handleClear = useCallback(() => {
    termRef.current?.clear()
    termRef.current?.focus()
  }, [])

  const handleRestart = useCallback(() => {
    closeSessionTerminal(sessionId)
    terminalIdRef.current = undefined
    setExited(undefined)
    setState({ kind: 'loading' })
    setGeneration((prev) => prev + 1)
  }, [sessionId])

  const handleClose = useCallback(() => {
    closeSessionTerminal(sessionId)
    terminalIdRef.current = undefined
    onClosePanel?.('terminal')
  }, [onClosePanel, sessionId])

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
    let term: Terminal | undefined
    let lastCols = 0
    let lastRows = 0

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
        .catch(() => {
          if (disposed) return
          closeSessionTerminal(sessionId)
          terminalIdRef.current = undefined
          setState((prev) => ({
            kind: 'error',
            message: t('terminal.error.resizeFailed'),
            ...(prev.kind === 'ready' ? { shell: prev.shell, cwd: prev.cwd } : {}),
          }))
        })
    }

    const scheduleFit = () => {
      if (disposed || !activeRef.current || !fitRef.current || !termRef.current) return
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return
      if (resizeTimer !== undefined) clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        if (disposed || !activeRef.current || !fitRef.current || !termRef.current) return
        if (container.clientWidth <= 0 || container.clientHeight <= 0) return
        try {
          fitRef.current.fit()
          sendResize(termRef.current.cols, termRef.current.rows)
        } catch {
          // 忽略隐藏或卸载瞬间的 fit 异常
        }
      }, RESIZE_DEBOUNCE_MS)
    }

    const start = async () => {
      setState({ kind: 'loading' })
      setExited(undefined)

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

      const isMac =
        typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('mac')
      instance.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown') return true
        const key = event.key.toLowerCase()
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
          return false
        }
        return true
      })

      instance.open(container)
      if (container.clientWidth > 0 && container.clientHeight > 0) {
        try {
          fitAddon.fit()
        } catch {
          // 初始尺寸由默认行列兜底
        }
      }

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

      offData = api.on('terminal.data', (ev) => {
        if (disposed) return
        if (openedId === undefined) {
          pendingEvents.push({ kind: 'data', data: ev.data })
          return
        }
        if (ev.terminalId === openedId) {
          instance.write(ev.data)
        }
      })

      offExit = api.on('terminal.exit', (ev) => {
        if (disposed) return
        if (openedId === undefined) {
          pendingEvents.push({ kind: 'exit', event: ev })
          return
        }
        if (ev.terminalId === openedId) {
          activeTerminals.delete(sessionId)
          terminalIdRef.current = undefined
          setExited(ev)
        }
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
          instance.write(result.snapshot)
        }
        for (const item of pendingEvents) {
          if (item.kind === 'data') {
            instance.write(item.data)
          } else if (item.event.terminalId === openedId) {
            activeTerminals.delete(sessionId)
            terminalIdRef.current = undefined
            setExited(item.event)
          }
        }
        pendingEvents.length = 0

        instance.onData((data) => {
          const id = terminalIdRef.current
          if (id === undefined || disposed) return
          void api.request('terminal.write', { terminalId: id, data }).catch(() => {
            if (disposed) return
            closeSessionTerminal(sessionId)
            terminalIdRef.current = undefined
            setState((prev) => ({
              kind: 'error',
              message: t('terminal.error.writeFailed'),
              ...(prev.kind === 'ready' ? { shell: prev.shell, cwd: prev.cwd } : {}),
            }))
          })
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
      term?.dispose()
      termRef.current = null
      fitRef.current = null
      terminalIdRef.current = undefined
    }
  }, [generation, sessionId, t])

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

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper">
      <div className="flex shrink-0 items-center gap-2 border-b-[0.5px] border-hair px-3 py-1.5">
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
          <span className="shrink-0 rounded-full bg-sunk px-2 py-0.5 text-[11px] text-muted">
            {t('terminal.unsandboxedBadge')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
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
              className="flex shrink-0 items-center justify-between gap-2 border-t-[0.5px] border-term-line bg-term-bg px-3 py-1.5 text-note text-term-dim"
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
