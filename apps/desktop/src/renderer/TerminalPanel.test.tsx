// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { MainApi } from './api.js'
import { closeSessionTerminal, TerminalPanel } from './TerminalPanel.js'

const mockTerminalState = vi.hoisted(() => ({
  instances: [] as Array<{
    cols: number
    rows: number
    options: Record<string, unknown>
    open: ReturnType<typeof vi.fn>
    loadAddon: ReturnType<typeof vi.fn>
    write: ReturnType<typeof vi.fn>
    clear: ReturnType<typeof vi.fn>
    focus: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
    hasSelection: ReturnType<typeof vi.fn>
    getSelection: ReturnType<typeof vi.fn>
    attachCustomKeyEventHandler: ReturnType<typeof vi.fn>
    onData: ReturnType<typeof vi.fn>
    emitData: (data: string) => void
  }>,
  fitCalls: 0,
}))

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    cols = 80
    rows = 24
    options: Record<string, unknown>
    private dataListener: ((data: string) => void) | undefined
    open = vi.fn()
    loadAddon = vi.fn()
    write = vi.fn()
    clear = vi.fn()
    focus = vi.fn()
    dispose = vi.fn()
    hasSelection = vi.fn(() => false)
    getSelection = vi.fn(() => '')
    attachCustomKeyEventHandler = vi.fn()
    onData = vi.fn((cb: (data: string) => void) => {
      this.dataListener = cb
      return { dispose: vi.fn() }
    })
    emitData = (data: string) => {
      this.dataListener?.(data)
    }

    constructor(options: Record<string, unknown> = {}) {
      this.options = options
      mockTerminalState.instances.push(this)
    }
  }
  return { Terminal: MockTerminal }
})

vi.mock('@xterm/addon-fit', () => {
  class MockFitAddon {
    fit = vi.fn(() => {
      mockTerminalState.fitCalls += 1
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

function renderPanel(props?: { sessionId?: string; active?: boolean; onClosePanel?: () => void }) {
  const i18n = createI18n('zh-CN')
  return render(
    <I18nextProvider i18n={i18n}>
      <TerminalPanel
        sessionId={props?.sessionId ?? 'sess-1'}
        view={undefined}
        status="idle"
        active={props?.active ?? true}
        selectedPlanId={undefined}
        selectedChangeSetId={undefined}
        selectedRunId={undefined}
        onOpenPanel={vi.fn()}
        onClosePanel={props?.onClosePanel}
      />
    </I18nextProvider>,
  )
}

beforeEach(() => {
  mockTerminalState.instances = []
  mockTerminalState.fitCalls = 0
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { cairn?: MainApi }).cairn
})

describe('TerminalPanel', () => {
  it('shows unavailable reason when PTY cannot load', async () => {
    installMockApi({
      info: async () => ({ available: false, reason: 'pty_load_failed' }),
    })
    renderPanel()
    expect(await screen.findByText('内嵌终端不可用')).toBeTruthy()
    expect(screen.getByText(/无法加载本地 PTY 原生模块/)).toBeTruthy()
    expect(mockTerminalState.instances).toHaveLength(0)
  })

  it('opens PTY, replays snapshot, streams data, and shows unsandboxed badge', async () => {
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
    expect(term.write).toHaveBeenCalledWith('previous output\r\n')

    emit('terminal.data', { terminalId: 'term-1', data: 'hello world' })
    expect(term.write).toHaveBeenCalledWith('hello world')

    term.emitData('ls\r')
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('terminal.write', {
        terminalId: 'term-1',
        data: 'ls\r',
      })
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

    // 重新挂载并通过关闭按钮显式结束终端
    renderPanel({ onClosePanel })
    await screen.findByText('zsh')
    await user.click(screen.getByRole('button', { name: '结束终端' }))
    expect(request).toHaveBeenCalledWith('terminal.close', { terminalId: 'term-1' })
    expect(onClosePanel).toHaveBeenCalledTimes(1)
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

    emit('terminal.exit', { terminalId: 'term-1', exitCode: 130 })
    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('130')

    await user.click(screen.getAllByRole('button', { name: '重启终端' })[0]!)
    await waitFor(() => {
      expect(request).toHaveBeenCalledTimes(4) // info, open, info, open
    })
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
})
