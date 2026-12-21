// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { MainApi } from '../api.js'
import { SideQuestionPopover } from './SideQuestionPopover.js'
import { useSideQuestion } from './useSideQuestion.js'
import { runBuiltinComposerCommand, type BuiltinCommandContext } from './run-builtin-command.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Harness({
  sessionId,
  api,
  onRestoreFocus,
  expose,
}: {
  readonly sessionId: string
  readonly api?: MainApi
  readonly onRestoreFocus?: () => void
  readonly expose?: (state: ReturnType<typeof useSideQuestion>) => void
}) {
  const state = useSideQuestion(sessionId, api)
  expose?.(state)
  return <SideQuestionPopover state={state} onCloseRestoreFocus={onRestoreFocus} />
}

describe('SideQuestionPopover & useSideQuestion (M15-01)', () => {
  it('opens, asks a side question, renders markdown answer, copies to clipboard, and closes on Escape', async () => {
    const i18n = createI18n('zh-CN')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const request = vi.fn(async (method: string, params: unknown) => {
      if (method === 'session.sideQuestion') {
        const p = params as { question: string }
        return { status: 'ok' as const, answer: `Located in **src/auth.ts** (${p.question})` }
      }
      return {}
    })
    const api = { request } as unknown as MainApi
    const onRestoreFocus = vi.fn()
    let latest!: ReturnType<typeof useSideQuestion>

    render(
      <I18nextProvider i18n={i18n}>
        <Harness
          sessionId="s1"
          api={api}
          onRestoreFocus={onRestoreFocus}
          expose={(s) => {
            latest = s
          }}
        />
      </I18nextProvider>,
    )

    expect(screen.queryByRole('region')).toBeNull()

    act(() => {
      latest.openPopover()
    })
    const region = screen.getByRole('region', { name: '旁路提问 (/btw)' })
    expect(region).toBeTruthy()

    const input = screen.getByPlaceholderText('随口问一个问题（只读当前上下文，不写入主对话）…')
    fireEvent.change(input, { target: { value: '  这个函数在哪？  ' } })
    fireEvent.submit(input.closest('form')!)

    await waitFor(() => {
      expect(screen.getByText('这个函数在哪？')).toBeTruthy()
      expect(region.textContent).toContain('Located in src/auth.ts (这个函数在哪？)')
    })
    expect(request).toHaveBeenCalledWith(
      'session.sideQuestion',
      expect.objectContaining({ sessionId: 's1', question: '这个函数在哪？' }),
    )

    const copyBtn = screen.getByRole('button', { name: '复制' })
    await act(async () => {
      fireEvent.click(copyBtn)
    })
    expect(writeText).toHaveBeenCalledWith('Located in **src/auth.ts** (这个函数在哪？)')
    expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy()

    // Escape when idle closes and restores focus; also exercise non-Escape key, empty submit, and close button
    fireEvent.keyDown(region, { key: 'Enter' })
    fireEvent.submit(input.closest('form')!)
    fireEvent.keyDown(region, { key: 'Escape' })
    expect(screen.queryByRole('region')).toBeNull()
    expect(onRestoreFocus).toHaveBeenCalledTimes(1)

    // Re-open with empty ask('') and close via × button
    await act(async () => {
      await latest.ask('   ')
    })
    expect(screen.getByRole('region', { name: '旁路提问 (/btw)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭旁路提问' }))
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('cancels in-flight request on Escape or session change and displays errors cleanly', async () => {
    const i18n = createI18n('en-US')
    let resolvePending!: (val: unknown) => void
    const request = vi.fn((method: string) => {
      if (method === 'session.sideQuestion') {
        return new Promise((resolve) => {
          resolvePending = resolve
        })
      }
      return Promise.resolve({})
    })
    const api = { request } as unknown as MainApi
    let latest!: ReturnType<typeof useSideQuestion>

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <Harness
          sessionId="s1"
          api={api}
          expose={(s) => {
            latest = s
          }}
        />
      </I18nextProvider>,
    )

    act(() => {
      void latest.ask('What is failing?')
    })
    const region = await screen.findByRole('region', { name: 'Side question (/btw)' })
    expect(screen.getByText('Answering from current session snapshot…')).toBeTruthy()

    // Escape while loading cancels request but keeps popover open
    fireEvent.keyDown(region, { key: 'Escape' })
    expect(request).toHaveBeenCalledWith(
      'session.sideQuestion.cancel',
      expect.objectContaining({ requestId: expect.stringContaining('btw-') }),
    )
    resolvePending({ status: 'cancelled' })

    // Error branches: no_model & thrown failure
    request.mockResolvedValueOnce({ status: 'error', code: 'no_model' })
    await act(async () => {
      await latest.ask('Try without model')
    })
    expect(screen.getByRole('alert').textContent).toContain('No configured model')

    request.mockRejectedValueOnce(new Error('ipc down'))
    await act(async () => {
      await latest.ask('Try crash')
    })
    expect(screen.getByRole('alert').textContent).toContain('Could not complete')

    // Switching session resets and closes popover
    rerender(
      <I18nextProvider i18n={i18n}>
        <Harness
          sessionId="s2"
          api={api}
          expose={(s) => {
            latest = s
          }}
        />
      </I18nextProvider>,
    )
    expect(screen.queryByRole('region')).toBeNull()

    // Also cover missing client (no api prop and no window.cairn) and explicit status === 'cancelled'
    delete (window as { cairn?: unknown }).cairn
    const sub = render(
      <I18nextProvider i18n={i18n}>
        <Harness
          sessionId="s3"
          expose={(s) => {
            latest = s
          }}
        />
      </I18nextProvider>,
    )
    await act(async () => {
      await latest.ask('No bridge')
    })
    expect(screen.getByRole('alert')).toBeTruthy()
    sub.unmount()

    const cancelApi = {
      request: vi.fn(async () => ({ status: 'cancelled' as const })),
    } as unknown as MainApi
    render(
      <I18nextProvider i18n={i18n}>
        <Harness
          sessionId="s4"
          api={cancelApi}
          expose={(s) => {
            latest = s
          }}
        />
      </I18nextProvider>,
    )
    await act(async () => {
      await latest.ask('Cancelled server side')
    })
    expect(latest.status).toBe('idle')

    // Unmount while a request is still in-flight cancels it cleanly (even if cancel rejects)
    const inFlightApi = {
      request: vi.fn((method: string) =>
        method === 'session.sideQuestion.cancel'
          ? Promise.reject(new Error('closed'))
          : new Promise(() => {}),
      ),
    } as unknown as MainApi
    const inflightView = render(
      <I18nextProvider i18n={i18n}>
        <Harness
          sessionId="s5"
          api={inFlightApi}
          expose={(s) => {
            latest = s
          }}
        />
      </I18nextProvider>,
    )
    act(() => {
      void latest.ask('Still running on unmount')
    })
    inflightView.unmount()
    expect(inFlightApi.request).toHaveBeenCalledWith(
      'session.sideQuestion.cancel',
      expect.any(Object),
    )

    // Cover idle cancel() and superseded stale response resolution/rejection
    let r1Resolve!: (v: unknown) => void
    let r2Reject!: (e: unknown) => void
    let callN = 0
    const raceApi = {
      request: vi.fn((method: string) => {
        if (method === 'session.sideQuestion.cancel') return Promise.resolve({})
        callN += 1
        if (callN === 1) return new Promise((res) => (r1Resolve = res))
        return new Promise((_, rej) => (r2Reject = rej))
      }),
    } as unknown as MainApi
    render(
      <I18nextProvider i18n={i18n}>
        <Harness
          sessionId="s6"
          api={raceApi}
          expose={(s) => {
            latest = s
          }}
        />
      </I18nextProvider>,
    )
    act(() => {
      latest.cancel()
      void latest.ask('First')
    })
    act(() => {
      void latest.ask('Second')
    })
    act(() => {
      latest.cancel()
    })
    await act(async () => {
      r1Resolve({ status: 'ok', answer: 'stale' })
      r2Reject(new Error('stale err'))
    })
    expect(latest.answer).toBeNull()
  })
})

describe('runBuiltinComposerCommand for /btw and /effort (M15-01)', () => {
  function baseContext(overrides: Partial<BuiltinCommandContext>): BuiltinCommandContext {
    const i18n = createI18n('zh-CN')
    return {
      command: {
        id: 'btw',
        name: 'btw',
        description: '',
        args: 'text',
        kind: 'command',
        source: 'builtin',
      },
      args: '',
      sessionId: 's1',
      language: 'zh-CN',
      t: i18n.getFixedT('zh-CN', 'session'),
      ts: i18n.getFixedT('zh-CN', 'settings'),
      providers: [],
      agents: [],
      agent: undefined,
      model: undefined,
      permissionMode: 'ask',
      contextTokens: undefined,
      undoTarget: undefined,
      pendingAttachments: [],
      referencesOf: () => ({ agents: [], agentNames: [] }),
      sideQuestion: { openPopover: vi.fn(), ask: vi.fn().mockResolvedValue(undefined) },
      setPlanMode: vi.fn(),
      setGoalMode: vi.fn(),
      setModelMenuOpen: vi.fn(),
      setModeMenuOpen: vi.fn(),
      setAgentPickerOpen: vi.fn(),
      setContextOpen: vi.fn(),
      setHelpOpen: vi.fn(),
      setRestoreTarget: vi.fn(),
      sendCommandPrompt: vi.fn().mockResolvedValue(undefined),
      sendPrompt: vi.fn().mockResolvedValue(true),
      sendGoalPrompt: vi.fn().mockResolvedValue(true),
      setSessionModel: vi.fn().mockResolvedValue(undefined),
      setSessionThinkingLevel: vi.fn().mockResolvedValue(undefined),
      setSessionAgent: vi.fn().mockResolvedValue(true),
      updateSettings: vi.fn().mockResolvedValue({}),
      renameSession: vi.fn().mockResolvedValue(true),
      abort: vi.fn().mockResolvedValue(undefined),
      compactNow: vi.fn().mockResolvedValue(true),
      restore: vi.fn(),
      showNotice: vi.fn(),
      ...overrides,
    }
  }

  it('dispatches /btw with or without arguments', async () => {
    const openCtx = baseContext({ args: '' })
    expect(await runBuiltinComposerCommand(openCtx)).toBe(false)
    expect(openCtx.sideQuestion.openPopover).toHaveBeenCalledTimes(1)

    const askCtx = baseContext({ args: '报错原因是什么' })
    expect(await runBuiltinComposerCommand(askCtx)).toBe(false)
    expect(askCtx.sideQuestion.ask).toHaveBeenCalledWith('报错原因是什么')
  })

  it('dispatches /effort to open menu, switch level (English & Chinese), or show notFound', async () => {
    const effortCmd = {
      id: 'effort',
      name: 'effort',
      description: '',
      args: 'effort' as const,
      kind: 'command' as const,
      source: 'builtin' as const,
    }

    const emptyCtx = baseContext({ command: effortCmd, args: '' })
    expect(await runBuiltinComposerCommand(emptyCtx)).toBe(false)
    expect(emptyCtx.setModelMenuOpen).toHaveBeenCalledWith(true)

    const switchEn = baseContext({ command: effortCmd, args: 'low' })
    expect(await runBuiltinComposerCommand(switchEn)).toBe(true)
    expect(switchEn.setSessionThinkingLevel).toHaveBeenCalledWith('s1', 'low')
    expect(switchEn.showNotice).toHaveBeenCalledWith(
      'composer.command.effort.switched',
      'ok',
      'effort',
      expect.objectContaining({ level: expect.any(String) }),
    )

    const switchZh = baseContext({ command: effortCmd, args: '中' })
    await runBuiltinComposerCommand(switchZh)
    expect(switchZh.setSessionThinkingLevel).toHaveBeenCalledWith('s1', 'medium')

    const badCtx = baseContext({ command: effortCmd, args: 'ultra' })
    await runBuiltinComposerCommand(badCtx)
    expect(badCtx.setSessionThinkingLevel).not.toHaveBeenCalled()
    expect(badCtx.showNotice).toHaveBeenCalledWith(
      'composer.command.effort.notFound',
      'muted',
      'effort',
      { query: 'ultra' },
    )

    // Cover goal toggle & send, undo, failed compact, and failed rename branches
    const cmd = (id: string, extra?: Partial<BuiltinCommandContext['command']>) => ({
      id,
      name: id,
      description: '',
      args: 'text' as const,
      kind: 'command' as const,
      source: 'builtin' as const,
      ...extra,
    })
    const goalToggle = baseContext({ command: cmd('goal'), args: '' })
    await runBuiltinComposerCommand(goalToggle)
    expect(goalToggle.setGoalMode).toHaveBeenCalled()

    const goalSend = baseContext({
      command: cmd('goal'),
      args: 'all green',
      sendCommandPrompt: vi.fn(async (_entry, deliver) => {
        await deliver()
      }),
    })
    await runBuiltinComposerCommand(goalSend)
    expect(goalSend.sendGoalPrompt).toHaveBeenCalledWith('all green', [])

    const undoCtx = baseContext({ command: cmd('undo', { args: 'none' }) })
    expect(await runBuiltinComposerCommand(undoCtx)).toBe(false)
    expect(undoCtx.setRestoreTarget).toHaveBeenCalled()

    const compactFail = baseContext({
      command: cmd('compact', { args: 'none' }),
      compactNow: vi.fn().mockResolvedValue(undefined),
    })
    await runBuiltinComposerCommand(compactFail)
    expect(compactFail.restore).toHaveBeenCalled()

    const renameFail = baseContext({
      command: cmd('rename', { args: 'title' }),
      args: 'New name',
      renameSession: vi.fn().mockResolvedValue(false),
    })
    await runBuiltinComposerCommand(renameFail)
    expect(renameFail.restore).toHaveBeenCalled()
    expect(renameFail.showNotice).toHaveBeenCalledWith(
      'composer.command.rename.failed',
      'muted',
      'rename',
    )
  })
})
