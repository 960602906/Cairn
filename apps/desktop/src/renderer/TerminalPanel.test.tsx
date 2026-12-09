// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  closeSessionTerminal,
  findTerminalBufferMatches,
  formatTerminalSelectionSnippet,
  TerminalPanel,
} from './TerminalPanel.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { createSessionView } from '@cairn/core'

const mockTerminalState = vi.hoisted(() => ({
  instances: [] as Array<{
    cols: number
    rows: number
    options: Record<string, unknown>
    buffer: {
      active: {
        length: number
        getLine: (y: number) => { translateToString: () => string } | undefined
      }
    }
    lines: string[]
    open: ReturnType<typeof vi.fn>
    loadAddon: ReturnType<typeof vi.fn>
    write: ReturnType<typeof vi.fn>
    paste: ReturnType<typeof vi.fn>
    clear: ReturnType<typeof vi.fn>
    focus: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
    hasSelection: ReturnType<typeof vi.fn>
    getSelection: ReturnType<typeof vi.fn>
    select: ReturnType<typeof vi.fn>
    clearSelection: ReturnType<typeof vi.fn>
    scrollToLine: ReturnType<typeof vi.fn>
    onSelectionChange: ReturnType<typeof vi.fn>
    emitSelectionChange: () => void
    registerLinkProvider: ReturnType<typeof vi.fn>
    linkProvider:
      | {
          provideLinks: (
            bufferLineNumber: number,
            callback: (
              links:
                | Array<{
                    range: { start: { x: number; y: number }; end: { x: number; y: number } }
                    text: string
                    activate: (ev: MouseEvent, text: string) => void
                  }>
                | undefined,
            ) => void,
          ) => void
        }
      | undefined
    attachCustomKeyEventHandler: ReturnType<typeof vi.fn>
    keyHandler: ((ev: KeyboardEvent) => boolean) | undefined
    onData: ReturnType<typeof vi.fn>
    emitData: (data: string) => void
  }>,
  fitCalls: 0,
  fitThrows: false,
  resizeCallbacks: [] as Array<() => void>,
}))

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    cols = 80
    rows = 24
    options: Record<string, unknown>
    lines: string[] = []
    buffer = {
      active: {
        get length() {
          return self.lines.length
        },
        getLine: (y: number) =>
          self.lines[y] === undefined ? undefined : { translateToString: () => self.lines[y]! },
      },
    }
    keyHandler: ((ev: KeyboardEvent) => boolean) | undefined
    linkProvider: (typeof mockTerminalState.instances)[number]['linkProvider']
    private dataListener: ((data: string) => void) | undefined
    private selectionListener: (() => void) | undefined
    open = vi.fn()
    loadAddon = vi.fn()
    write = vi.fn((chunk: string, cb?: () => void) => {
      cb?.()
    })
    paste = vi.fn()
    clear = vi.fn()
    focus = vi.fn()
    dispose = vi.fn()
    hasSelection = vi.fn(() => false)
    getSelection = vi.fn(() => '')
    select = vi.fn()
    clearSelection = vi.fn()
    scrollToLine = vi.fn()
    onSelectionChange = vi.fn((cb: () => void) => {
      this.selectionListener = cb
      return { dispose: vi.fn() }
    })
    emitSelectionChange = () => {
      this.selectionListener?.()
    }
    registerLinkProvider = vi.fn(
      (provider: (typeof mockTerminalState.instances)[number]['linkProvider']) => {
        this.linkProvider = provider
        return { dispose: vi.fn() }
      },
    )
    attachCustomKeyEventHandler = vi.fn((cb: (ev: KeyboardEvent) => boolean) => {
      this.keyHandler = cb
    })
    onData = vi.fn((cb: (data: string) => void) => {
      this.dataListener = cb
      return { dispose: vi.fn() }
    })
    emitData = (data: string) => {
      this.dataListener?.(data)
    }

    constructor(options: Record<string, unknown> = {}) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      self = this
      this.options = options
      this.buffer = {
        active: {
          get length() {
            return (options.__self as MockTerminal).lines.length
          },
          getLine: (y: number) => {
            const line = (options.__self as MockTerminal).lines[y]
            return line === undefined ? undefined : { translateToString: () => line }
          },
        },
      }
      options.__self = this
      mockTerminalState.instances.push(this)
    }
  }
  let self: MockTerminal
  return { Terminal: MockTerminal }
})

vi.mock('@xterm/addon-fit', () => {
  class MockFitAddon {
    fit = vi.fn(() => {
      mockTerminalState.fitCalls += 1
      if (mockTerminalState.fitThrows) throw new Error('fit failed')
    })
  }
  return { FitAddon: MockFitAddon }
})

vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

function installMockApi(handlers: {
  info?: () => Promise<unknown>
  open?: (params: unknown) => Promise<unknown>
  write?: (params: unknown) => Promise<unknown>
  resize?: (params: unknown) => Promise<unknown>
  close?: (params: unknown) => Promise<unknown>
  fsExists?: (params: unknown) => Promise<unknown>
}) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const request = vi.fn(async (method: string, params: unknown) => {
    if (method === 'terminal.info') {
      return handlers.info ? handlers.info() : { available: true, shell: '/bin/zsh' }
    }
    if (method === 'terminal.open') {
      return handlers.open
        ? handlers.open(params)
        : {
            terminalId: 'term-1',
            shell: '/bin/zsh',
            cwd: '/workspace/demo',
            reattached: false,
            snapshot: '',
          }
    }
    if (method === 'terminal.write') {
      return handlers.write ? handlers.write(params) : { ok: true }
    }
    if (method === 'terminal.resize') {
      return handlers.resize ? handlers.resize(params) : { ok: true }
    }
    if (method === 'terminal.close') {
      return handlers.close ? handlers.close(params) : { ok: true }
    }
    if (method === 'fs.exists') {
      return handlers.fsExists ? handlers.fsExists(params) : { resolved: {} }
    }
    return undefined
  })
  const invoke = vi.fn(async (method: string, params: unknown) => {
    try {
      const result = await request(method, params)
      return { ok: true, result }
    } catch (err) {
      return {
        ok: false,
        error: {
          code: 'internal_error',
          params: { message: err instanceof Error ? err.message : String(err) },
        },
      }
    }
  })
  const on = vi.fn((event: string, listener: (payload: unknown) => void) => {
    let set = listeners.get(event)
    if (!set) {
      set = new Set()
      listeners.set(event, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
    }
  })
  const emit = (event: string, payload: unknown) => {
    for (const listener of listeners.get(event) ?? []) {
      listener(payload)
    }
  }
  ;(window as unknown as { cairn?: unknown }).cairn = {
    request: invoke,
    on,
  }
  return { request, emit }
}

function renderPanel(props?: {
  sessionId?: string
  projectId?: string
  active?: boolean
  onOpenFile?: (path: string, line?: number) => void
  onClosePanel?: () => void
}) {
  const i18n = createI18n('zh-CN')
  const view =
    props?.projectId === undefined
      ? undefined
      : {
          ...createSessionView(props.sessionId ?? 'sess-1'),
          info: {
            projectId: props.projectId,
            projectPath: '/workspace/demo',
            workspacePath: '/workspace/demo',
            title: 'Demo',
            model: undefined,
            thinkingLevel: undefined,
            team: undefined,
            createdAt: 0,
          },
        }
  return render(
    <I18nextProvider i18n={i18n}>
      <TerminalPanel
        sessionId={props?.sessionId ?? 'sess-1'}
        view={view}
        status="idle"
        active={props?.active ?? true}
        selectedPlanId={undefined}
        selectedChangeSetId={undefined}
        selectedRunId={undefined}
        onOpenPanel={vi.fn()}
        onOpenFile={props?.onOpenFile}
        onClosePanel={props?.onClosePanel}
      />
    </I18nextProvider>,
  )
}

beforeEach(() => {
  mockTerminalState.instances = []
  mockTerminalState.fitCalls = 0
  mockTerminalState.fitThrows = false
  mockTerminalState.resizeCallbacks = []
  vi.stubGlobal(
    'ResizeObserver',
    class MockResizeObserver {
      constructor(cb: () => void) {
        mockTerminalState.resizeCallbacks.push(cb)
      }
      observe = vi.fn()
      disconnect = vi.fn()
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  delete (window as unknown as { cairn?: unknown }).cairn
})

describe('TerminalPanel', () => {
  it('shows unavailable reasons when API is missing or PTY cannot load', async () => {
    // 无 preload API 时显示 service_disabled
    renderPanel()
    expect(await screen.findByText('内嵌终端不可用')).toBeTruthy()
    expect(screen.getByText(/当前会话未启用终端服务/)).toBeTruthy()
    cleanup()

    for (const [reason, expected] of [
      ['pty_load_failed', /无法加载本地 PTY 原生模块/],
      ['shell_not_found', /未找到可用的登录 Shell/],
      ['service_disabled', /当前会话未启用终端服务/],
      [undefined, /无法启动内嵌终端/],
    ] as const) {
      installMockApi({
        info: async () => ({ available: false, reason }),
      })
      renderPanel()
      expect(await screen.findByText('内嵌终端不可用')).toBeTruthy()
      expect(screen.getByText(expected)).toBeTruthy()
      cleanup()
    }
    expect(mockTerminalState.instances).toHaveLength(0)
  })

  it('opens PTY, replays snapshot, streams data, and shows unsandboxed badge', async () => {
    let termBg = '#111213'
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      () =>
        ({
          getPropertyValue: (name: string) =>
            name === '--term-bg' ? termBg : name === '--term-fg' ? '#e5e6e7' : '',
        }) as unknown as CSSStyleDeclaration,
    )
    const { request, emit } = installMockApi({
      open: async () => ({
        terminalId: 'term-1',
        shell: '/bin/zsh',
        cwd: '/workspace/demo',
        reattached: true,
        snapshot: 'previous output\r\n',
      }),
    })
    renderPanel()

    expect(await screen.findByText('zsh')).toBeTruthy()
    expect(screen.getByText('/workspace/demo')).toBeTruthy()
    expect(screen.getByText('用户终端 · 未沙箱化')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('terminal.open', {
      sessionId: 'sess-1',
      cols: 80,
      rows: 24,
    })

    const term = mockTerminalState.instances[0]!
    expect((term.options.theme as Record<string, unknown>).background).toBe('#111213')
    expect(term.write).toHaveBeenCalledWith('previous output\r\n', expect.any(Function))

    // 主题变更触发 MutationObserver 更新主题
    termBg = '#222324'
    document.documentElement.setAttribute('data-theme', 'light')
    await waitFor(() => {
      expect((term.options.theme as Record<string, unknown>).background).toBe('#222324')
    })

    emit('terminal.data', { terminalId: 'term-1', data: 'hello world' })
    emit('terminal.data', { terminalId: 'other', data: 'ignored' })
    expect(term.write).toHaveBeenCalledWith('hello world', expect.any(Function))
    expect(term.write).not.toHaveBeenCalledWith('ignored', expect.any(Function))

    term.emitData('ls\r')
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('terminal.write', {
        terminalId: 'term-1',
        data: 'ls\r',
      })
    })
  })

  it('buffers events arriving before terminal.open resolves and handles signal exit', async () => {
    let resolveOpen!: (value: unknown) => void
    const { emit } = installMockApi({
      open: () =>
        new Promise((resolve) => {
          resolveOpen = resolve
        }),
    })
    renderPanel()

    await waitFor(() => {
      expect(mockTerminalState.instances).toHaveLength(1)
    })
    emit('terminal.data', { terminalId: 'term-1', data: 'early chunk' })
    emit('terminal.exit', { terminalId: 'term-1', exitCode: 1, signal: 9 })

    resolveOpen({
      terminalId: 'term-1',
      shell: '/bin/zsh',
      cwd: '/workspace/demo',
      reattached: false,
      snapshot: '',
    })

    const term = mockTerminalState.instances[0]!
    await waitFor(() => {
      expect(term.write).toHaveBeenCalledWith('early chunk', expect.any(Function))
    })
    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('9')
  })

  it('handles keyboard shortcuts on macOS and non-macOS', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const origUA = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    })

    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    const term = mockTerminalState.instances[0]!
    const handler = term.keyHandler!

    expect(handler(new KeyboardEvent('keyup', { key: 'c', metaKey: true }))).toBe(true)
    // 无选区时 Cmd+C 不写入剪贴板
    term.hasSelection.mockReturnValue(false)
    expect(handler(new KeyboardEvent('keydown', { key: 'c', metaKey: true }))).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
    term.hasSelection.mockReturnValue(true)
    term.getSelection.mockReturnValue('copied-mac')
    expect(handler(new KeyboardEvent('keydown', { key: 'c', metaKey: true }))).toBe(false)
    expect(writeText).toHaveBeenCalledWith('copied-mac')
    expect(handler(new KeyboardEvent('keydown', { key: 'v', metaKey: true }))).toBe(false)
    expect(handler(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))).toBe(true)

    // 剪贴板不可用时复制不报错
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    expect(handler(new KeyboardEvent('keydown', { key: 'c', metaKey: true }))).toBe(false)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    cleanup()
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (X11; Linux x86_64)',
    })
    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    const linuxTerm = mockTerminalState.instances[1]!
    const linuxHandler = linuxTerm.keyHandler!
    linuxTerm.hasSelection.mockReturnValue(false)
    expect(
      linuxHandler(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, shiftKey: true })),
    ).toBe(false)
    linuxTerm.hasSelection.mockReturnValue(true)
    linuxTerm.getSelection.mockReturnValue('copied-linux')
    expect(
      linuxHandler(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, shiftKey: true })),
    ).toBe(false)
    expect(writeText).toHaveBeenCalledWith('copied-linux')
    expect(
      linuxHandler(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true })),
    ).toBe(false)
    // 配置 readText 后 Ctrl+Shift+V 主动读取并调用 instance.paste
    const readText = vi.fn(async () => 'pasted-linux')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText, readText },
    })
    const pasteEv = new KeyboardEvent('keydown', {
      key: 'v',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    })
    expect(linuxHandler(pasteEv)).toBe(false)
    expect(pasteEv.defaultPrevented).toBe(true)
    await waitFor(() => expect(linuxTerm.paste).toHaveBeenCalledWith('pasted-linux'))

    // 空剪贴板或读取拒绝时不调用 paste、不抛错
    linuxTerm.paste.mockClear()
    readText.mockResolvedValueOnce('')
    linuxHandler(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true }))
    await Promise.resolve()
    expect(linuxTerm.paste).not.toHaveBeenCalled()
    readText.mockRejectedValueOnce(new Error('denied'))
    linuxHandler(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, shiftKey: true }))
    await Promise.resolve()

    expect(linuxHandler(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))).toBe(true)

    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: origUA,
    })
  })

  it('does not close PTY when unmounted on session switch, but closes on explicit close button', async () => {
    const user = userEvent.setup()
    const onClosePanel = vi.fn()
    const { request } = installMockApi({})
    const view = renderPanel({ onClosePanel })

    await screen.findByText('zsh')
    view.unmount()
    expect(request).not.toHaveBeenCalledWith('terminal.close', expect.anything())

    renderPanel({ onClosePanel })
    await screen.findByText('zsh')
    await user.click(screen.getByRole('button', { name: '结束终端' }))
    expect(request).toHaveBeenCalledWith('terminal.close', { terminalId: 'term-1' })
    expect(onClosePanel).toHaveBeenCalledTimes(1)

    // 幂等清理与无 API 时不报错
    closeSessionTerminal('sess-1')
    delete (window as unknown as { cairn?: unknown }).cairn
    closeSessionTerminal('sess-unknown')
  })

  it('supports clear, restart, and announces exit code via status region', async () => {
    const user = userEvent.setup()
    let openCount = 0
    const { request, emit } = installMockApi({
      open: async () => {
        openCount += 1
        return {
          terminalId: `term-${openCount}`,
          shell: '/bin/zsh',
          cwd: '/workspace/demo',
          reattached: false,
          snapshot: '',
        }
      },
    })
    renderPanel()
    await screen.findByText('zsh')

    const firstTerm = mockTerminalState.instances[0]!
    await user.click(screen.getByRole('button', { name: '清屏' }))
    expect(firstTerm.clear).toHaveBeenCalledTimes(1)

    emit('terminal.exit', { terminalId: 'other-term', exitCode: 1 })
    expect(screen.queryByRole('status')).toBeNull()
    emit('terminal.exit', { terminalId: 'term-1', exitCode: 130, signal: 0 })
    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('130')

    // 退出后终端 ID 已清空，尺寸变化不再发送 resize
    const container = screen.getByLabelText('交互式终端')
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 640 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 360 })
    for (const cb of mockTerminalState.resizeCallbacks) cb()
    await new Promise((resolve) => setTimeout(resolve, 140))
    expect(request).not.toHaveBeenCalledWith('terminal.resize', expect.anything())
    // 恢复零尺寸，避免重启后的激活 effect 再次发送 resize
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 0 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 0 })

    await user.click(screen.getAllByRole('button', { name: '重启终端' })[0]!)
    await waitFor(() => {
      expect(request).toHaveBeenCalledTimes(4)
    })
  })

  it('ignores events and async completions after unmount, and handles fit errors and zero-size containers', async () => {
    let resolveInfo!: (value: unknown) => void
    installMockApi({
      info: () =>
        new Promise((resolve) => {
          resolveInfo = resolve
        }),
    })
    const view1 = renderPanel()
    view1.unmount()
    resolveInfo({ available: true, shell: '/bin/zsh' })
    await Promise.resolve()

    const { request } = installMockApi({})
    const view2 = renderPanel()
    const container = screen.getByLabelText('交互式终端')
    // 先设置尺寸，让 ready 后的激活 effect 在所有平台都确定地发送一次基准 resize
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 640 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 360 })
    await screen.findByText('zsh')
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('terminal.resize', {
        terminalId: 'term-1',
        cols: 80,
        rows: 24,
      })
    })
    request.mockClear()

    // container 宽高为 0 时不触发 fit，也不发送 resize
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 0 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 0 })
    for (const cb of mockTerminalState.resizeCallbacks) cb()
    await new Promise((resolve) => setTimeout(resolve, 140))
    expect(request).not.toHaveBeenCalledWith('terminal.resize', expect.anything())

    // 相同尺寸再次触发不会重复发送 resize
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 640 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 360 })
    const term = mockTerminalState.instances.at(-1)!
    term.cols = 80
    term.rows = 24
    for (const cb of mockTerminalState.resizeCallbacks) cb()
    await new Promise((resolve) => setTimeout(resolve, 140))
    expect(request).not.toHaveBeenCalledWith('terminal.resize', expect.anything())

    // fit 抛错时安全忽略
    mockTerminalState.fitThrows = true
    for (const cb of mockTerminalState.resizeCallbacks) cb()
    await new Promise((resolve) => setTimeout(resolve, 140))

    // 无 onClosePanel 回调时点击关闭也不报错
    await userEvent.click(screen.getByRole('button', { name: '结束终端' }))
    view2.unmount()
  })

  it('covers fit errors, disposed guards, and missing ResizeObserver', async () => {
    vi.stubGlobal('ResizeObserver', undefined)
    let rejectWrite!: (err: unknown) => void
    const { emit } = installMockApi({
      open: async () => {
        throw 'string-error'
      },
    })
    const viewErr = renderPanel()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('打开终端失败')
    viewErr.unmount()

    // 恢复 ResizeObserver 并测试 fit 抛错与 unmount 竞态
    vi.stubGlobal(
      'ResizeObserver',
      class MockResizeObserver {
        constructor(cb: () => void) {
          mockTerminalState.resizeCallbacks.push(cb)
        }
        observe = vi.fn()
        disconnect = vi.fn()
      },
    )
    let resolveOpen!: (value: unknown) => void
    installMockApi({
      open: () =>
        new Promise((resolve) => {
          resolveOpen = resolve
        }),
    })
    const viewRace = renderPanel()
    await waitFor(() => expect(mockTerminalState.instances).toHaveLength(2))
    viewRace.unmount()
    resolveOpen({
      terminalId: 'term-race',
      shell: '/bin/zsh',
      cwd: '/workspace/demo',
      reattached: false,
      snapshot: '',
    })
    await Promise.resolve()

    // 正常打开后测试 pending exit (other id) 与 fit 抛错 & write/resize catch when disposed
    let resolveOpen2!: (value: unknown) => void
    installMockApi({
      open: () =>
        new Promise((resolve) => {
          resolveOpen2 = resolve
        }),
      write: () =>
        new Promise((_, reject) => {
          rejectWrite = reject
        }),
    })
    const view3 = renderPanel()
    await waitFor(() => expect(mockTerminalState.instances).toHaveLength(3))
    emit('terminal.exit', { terminalId: 'other-term', exitCode: 1 })
    resolveOpen2({
      terminalId: 'term-3',
      shell: '/bin/zsh',
      cwd: '/workspace/demo',
      reattached: false,
      snapshot: '',
    })
    await screen.findByText('zsh')
    const term3 = mockTerminalState.instances.at(-1)!
    term3.cols = Number.NaN
    term3.emitData('test')
    view3.unmount()
    rejectWrite(new Error('late write err'))
    await new Promise((resolve) => setTimeout(resolve, 10))

    // active=false 时触发 ResizeObserver 忽略 fit；退出后再输入忽略 write；未到期卸载清理防抖计时器
    const { request: req4, emit: emit4 } = installMockApi({})
    const i18n = createI18n('zh-CN')
    const view4 = render(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-4"
          view={undefined}
          status="idle"
          active={false}
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    await screen.findByText('zsh')
    for (const cb of mockTerminalState.resizeCallbacks) cb()
    const term4 = mockTerminalState.instances.at(-1)!
    emit4('terminal.exit', { terminalId: 'term-1', exitCode: 0 })
    term4.emitData('after-exit')
    expect(req4).not.toHaveBeenCalledWith('terminal.write', expect.anything())

    view4.rerender(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-4"
          view={undefined}
          status="idle"
          active
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    const c4 = screen.getByLabelText('交互式终端')
    Object.defineProperty(c4, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(c4, 'clientHeight', { configurable: true, value: 300 })
    for (const cb of mockTerminalState.resizeCallbacks) cb()
    // 防抖到期前切回 active=false，覆盖定时器内 activeRef 分支
    view4.rerender(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-4"
          view={undefined}
          status="idle"
          active={false}
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 140))

    // 切回 active=true 且 fit 抛错 / resize 拒绝时安全忽略
    mockTerminalState.fitThrows = true
    view4.rerender(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-4"
          view={undefined}
          status="idle"
          active
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    view4.unmount()

    // active=true 切入时 resize 拒绝被静默处理
    mockTerminalState.fitThrows = false
    installMockApi({
      resize: async () => {
        throw new Error('active resize fail')
      },
    })
    const view5 = render(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-5"
          view={undefined}
          status="idle"
          active={false}
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    await screen.findByText('zsh')
    // active=true 且容器宽高为 0 时安全跳过 fit
    view5.rerender(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-5"
          view={undefined}
          status="idle"
          active
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    view5.rerender(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-5"
          view={undefined}
          status="idle"
          active={false}
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    const c5 = screen.getByLabelText('交互式终端')
    Object.defineProperty(c5, 'clientWidth', { configurable: true, value: 500 })
    Object.defineProperty(c5, 'clientHeight', { configurable: true, value: 300 })
    view5.rerender(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-5"
          view={undefined}
          status="idle"
          active
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    view5.unmount()
  })

  it('handles open failure, resize debounce, active switch, and write/resize failure', async () => {
    installMockApi({
      open: async () => {
        throw new Error('spawn failed')
      },
    })
    renderPanel()
    const openAlert = await screen.findByRole('alert')
    expect(openAlert.textContent).toContain('打开终端失败')
    cleanup()

    let failResize = false
    const { request } = installMockApi({
      resize: async () => {
        if (failResize) throw new Error('resize failed')
        return { ok: true }
      },
    })
    const i18n = createI18n('zh-CN')
    const view = render(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-resize"
          view={undefined}
          status="idle"
          active={false}
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    await screen.findByText('zsh')
    const container = screen.getByLabelText('交互式终端')
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 640 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 360 })

    // 切为 active 时自动 fit 并发送 resize
    const term = mockTerminalState.instances.at(-1)!
    term.cols = 100
    term.rows = 30
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <TerminalPanel
          sessionId="sess-resize"
          view={undefined}
          status="idle"
          active
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('terminal.resize', {
        terminalId: 'term-1',
        cols: 100,
        rows: 30,
      })
    })

    // 连续触发 ResizeObserver 测试防抖清理，并触发 resize 失败处理
    failResize = true
    term.cols = 999
    term.rows = 0
    for (const cb of mockTerminalState.resizeCallbacks) {
      cb()
      cb()
    }
    const resizeAlert = await screen.findByRole('alert')
    expect(resizeAlert.textContent).toContain('调整终端尺寸失败')
    expect(screen.getByText('zsh')).toBeTruthy()
  })

  it('reports write failure without auto-restarting', async () => {
    const { request } = installMockApi({
      write: async () => {
        throw new Error('broken pipe')
      },
    })
    renderPanel()
    await screen.findByText('zsh')

    const term = mockTerminalState.instances[0]!
    term.emitData('echo hi\r')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('写入终端失败')
    expect(request).toHaveBeenCalledWith('terminal.close', { terminalId: 'term-1' })
    closeSessionTerminal('sess-1')
  })

  it('ignores close failures and a missing preload API when ending a terminal', async () => {
    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    const cairn = (
      window as unknown as {
        cairn: { request: (method: string, params: unknown) => Promise<unknown> }
      }
    ).cairn
    const original = cairn.request
    cairn.request = vi.fn(async (method: string, params: unknown) => {
      if (method === 'terminal.close') throw new Error('close failed')
      return original(method, params)
    })
    await userEvent.click(screen.getByRole('button', { name: '结束终端' }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    cleanup()
    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    delete (window as unknown as { cairn?: unknown }).cairn
    expect(() => closeSessionTerminal('sess-1')).not.toThrow()
  })

  it('ignores a terminal open rejection after unmount', async () => {
    let rejectOpen: (err: unknown) => void = () => undefined
    installMockApi({
      open: () =>
        new Promise((_, reject) => {
          rejectOpen = reject
        }),
    })
    const view = renderPanel()
    await waitFor(() => expect(mockTerminalState.instances).toHaveLength(1))
    view.unmount()
    rejectOpen(new Error('late open failure'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('formats terminal selection snippets and sends active selection to chat composer', async () => {
    expect(formatTerminalSelectionSnippet('   \r\n  ')).toBeUndefined()
    expect(formatTerminalSelectionSnippet('Error: fail\r\n  at a.ts:1\r\n')).toBe(
      '```\nError: fail\n  at a.ts:1\n```\n',
    )
    expect(formatTerminalSelectionSnippet('has ``` fence')).toBe('````\nhas ``` fence\n````\n')

    const user = userEvent.setup()
    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    const term = mockTerminalState.instances[0]!

    const sendBtn = screen.getByRole('button', { name: '发送选区到对话' })
    expect((sendBtn as HTMLButtonElement).disabled).toBe(true)

    const inserted: string[] = []
    const onInsert = (ev: Event) => {
      const text = (ev as CustomEvent<{ text?: string }>).detail?.text
      if (text) inserted.push(text)
    }
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)

    term.hasSelection.mockReturnValue(true)
    term.getSelection.mockReturnValue('FAIL src/app.test.ts\r\n')
    term.emitSelectionChange()
    await waitFor(() => expect((sendBtn as HTMLButtonElement).disabled).toBe(false))

    await user.click(sendBtn)
    expect(inserted).toEqual(['```\nFAIL src/app.test.ts\n```\n'])

    // 选区变为空白字符时不派发事件
    term.getSelection.mockReturnValue('   ')
    await user.click(sendBtn)
    expect(inserted).toHaveLength(1)

    window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
  })

  it('supports in-terminal search via shortcut and toolbar, stepping matches and closing', async () => {
    expect(findTerminalBufferMatches(null, 'err')).toEqual([])
    expect(
      findTerminalBufferMatches(
        { buffer: {} } as unknown as Parameters<typeof findTerminalBufferMatches>[0],
        'err',
      ),
    ).toEqual([])
    const hugeLines = Array.from({ length: 600 }, () => 'err err')
    const capped = findTerminalBufferMatches(
      {
        buffer: {
          active: {
            length: hugeLines.length,
            getLine: (y: number) => ({ translateToString: () => hugeLines[y] ?? '' }),
          },
        },
      } as unknown as Parameters<typeof findTerminalBufferMatches>[0],
      'err',
    )
    expect(capped).toHaveLength(1000)

    const user = userEvent.setup()
    const origUA = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    })
    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    const term = mockTerminalState.instances[0]!
    term.lines = ['build started', '', 'Error: broken in foo.ts and ERROR again', 'done']

    // ⌘F 打开终端搜索栏并阻止冒泡到会话查找
    const cmdF = new KeyboardEvent('keydown', { key: 'f', metaKey: true, cancelable: true })
    expect(term.keyHandler!(cmdF)).toBe(false)
    expect(cmdF.defaultPrevented).toBe(true)

    const searchInput = await screen.findByRole('textbox', { name: '搜索终端…' })
    await user.type(searchInput, 'error')
    expect(screen.getByText('1/2')).toBeTruthy()
    expect(term.select).toHaveBeenLastCalledWith(0, 2, 5)
    expect(term.scrollToLine).toHaveBeenCalledWith(0)

    // Enter 下一个、Shift+Enter 上一个，按钮也可前后切换
    await user.keyboard('{Enter}')
    expect(screen.getByText('2/2')).toBeTruthy()
    expect(term.select).toHaveBeenLastCalledWith(28, 2, 5)

    await user.keyboard('{Shift>}{Enter}{/Shift}')
    expect(screen.getByText('1/2')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '下一处' }))
    expect(screen.getByText('2/2')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '上一处' }))
    expect(screen.getByText('1/2')).toBeTruthy()

    // IME 组字期间按键不触发跳转或关闭
    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    Object.defineProperty(composingEnter, 'isComposing', { value: true })
    searchInput.dispatchEvent(composingEnter)
    expect(screen.getByText('1/2')).toBeTruthy()
    const otherKey = new KeyboardEvent('keydown', { key: 'a', bubbles: true })
    searchInput.dispatchEvent(otherKey)

    // 无匹配与清空查询（无匹配时按 Enter 不报错）
    await user.clear(searchInput)
    expect(term.clearSelection).toHaveBeenCalled()
    await user.type(searchInput, 'nonexistent')
    expect(screen.getByText('无结果')).toBeTruthy()
    await user.keyboard('{Enter}')

    // Escape 关闭搜索栏并恢复焦点
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: '搜索终端…' })).toBeNull()
    expect(term.focus).toHaveBeenCalled()

    // 工具栏按钮开关搜索栏，且 Linux/Windows 下 Ctrl+F 打开搜索栏
    await user.click(screen.getByRole('button', { name: '搜索终端输出' }))
    expect(await screen.findByRole('textbox', { name: '搜索终端…' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '搜索终端输出' }))
    expect(screen.queryByRole('textbox', { name: '搜索终端…' })).toBeNull()

    cleanup()
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (X11; Linux x86_64)',
    })
    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    const linuxTerm = mockTerminalState.instances.at(-1)!
    const ctrlF = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true })
    expect(linuxTerm.keyHandler!(ctrlF)).toBe(false)
    expect(await screen.findByRole('textbox', { name: '搜索终端…' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '关闭查找' }))
    expect(screen.queryByRole('textbox', { name: '搜索终端…' })).toBeNull()

    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: origUA })
  })

  it('provides clickable workspace file links in terminal output with caching and error resilience', async () => {
    // 无 projectId 或 onOpenFile 时直接回调 undefined
    installMockApi({})
    renderPanel()
    await screen.findByText('zsh')
    const plainTerm = mockTerminalState.instances[0]!
    const noCtxCb = vi.fn()
    plainTerm.linkProvider!.provideLinks(1, noCtxCb)
    expect(noCtxCb).toHaveBeenCalledWith(undefined)
    cleanup()

    let failExists = false
    const onOpenFile = vi.fn()
    const { request } = installMockApi({
      fsExists: async (params) => {
        if (failExists) throw new Error('fs failed')
        const paths = (params as { paths: string[] }).paths
        const resolved: Record<string, string> = {}
        if (paths.includes('src/foo.ts')) resolved['src/foo.ts'] = 'src/foo.ts'
        return { resolved }
      },
    })
    const rendered = renderPanel({ projectId: 'proj-1', onOpenFile })
    await screen.findByText('zsh')
    const term = mockTerminalState.instances.at(-1)!
    term.lines = ['plain log line', '  at src/foo.ts:42 and ghost.ts:10']

    // 无文件引用的行同步返回 undefined
    const emptyCb = vi.fn()
    term.linkProvider!.provideLinks(1, emptyCb)
    expect(emptyCb).toHaveBeenCalledWith(undefined)

    // 有文件引用的行通过 fs.exists 解析并激活打开预览标签
    const linkCb = vi.fn()
    term.linkProvider!.provideLinks(2, linkCb)
    await waitFor(() => expect(linkCb).toHaveBeenCalledTimes(1))
    const links = linkCb.mock.calls[0]![0]
    expect(links).toHaveLength(1)
    expect(links[0].text).toBe('src/foo.ts:42')
    links[0].activate(new MouseEvent('click'), 'src/foo.ts:42')
    expect(onOpenFile).toHaveBeenCalledWith('src/foo.ts', 42)

    // 再次扫描同一路径命中缓存，不再请求 fs.exists
    const existsCallsBefore = request.mock.calls.filter((c) => c[0] === 'fs.exists').length
    const cachedCb = vi.fn()
    term.linkProvider!.provideLinks(2, cachedCb)
    expect(cachedCb).toHaveBeenCalledTimes(1)
    expect(request.mock.calls.filter((c) => c[0] === 'fs.exists').length).toBe(existsCallsBefore)

    // 只有不存在的文件时返回 undefined
    term.lines.push('only missing.ts:3')
    const missingCb = vi.fn()
    term.linkProvider!.provideLinks(3, missingCb)
    await waitFor(() => expect(missingCb).toHaveBeenCalledWith(undefined))

    // fs.exists 失败时安全回调 undefined
    failExists = true
    term.lines.push('check broken.ts:9')
    const errCb = vi.fn()
    term.linkProvider!.provideLinks(4, errCb)
    await waitFor(() => expect(errCb).toHaveBeenCalledWith(undefined))

    rendered.unmount()
  })
})
