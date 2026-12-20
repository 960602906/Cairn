// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import { EventTypes, type EventEnvelope, type EventType, type SessionStatus } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { Composer } from './Composer.js'
import { clearComposerDraft, sessionDraftKey, writeComposerDraft } from './composer-drafts.js'
import { resetPromptSuggestionCache } from './composer/prompt-suggestion-cache.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { TooltipProvider } from './ui/index.js'

const sessionModel = { providerId: 'fake', modelId: 'fake-1' }
const limits = {
  maxStepsPerTurn: 50,
  maxTurnDurationMs: 1_800_000,
  maxConsecutiveToolErrors: 5,
}
const NORMAL_PLACEHOLDER = '输入消息，Enter 发送，Shift+Enter 换行'
const PLAN_PLACEHOLDER = '描述要做的事。这一轮只会阅读项目并提出计划'

const content = (value: string) => [{ type: 'text' as const, text: value }]

interface ViewOptions {
  readonly turns?: number
  readonly assistants?: number
  readonly lastStatus?: 'completed' | 'failed' | 'aborted' | 'running'
  readonly plan?: boolean
}

function buildView(sessionId = 's1', options: ViewOptions = {}): SessionView {
  const events: EventEnvelope[] = []
  let seq = 0
  const add = (type: EventType, payload: object, turnId?: string) => {
    seq += 1
    events.push({
      v: 1,
      sessionId,
      runId: 'r1',
      ...(turnId === undefined ? {} : { turnId }),
      ts: seq,
      seq,
      type,
      payload,
    } as EventEnvelope)
  }
  add(EventTypes.SESSION_CREATED, {
    projectId: 'p1',
    projectPath: '/w',
    workspacePath: '/w',
    title: '测试',
    model: sessionModel,
  })
  add(EventTypes.RUN_CREATED, {
    agent: { id: 'a', version: 1 },
    model: sessionModel,
    mode: 'interactive',
    limits,
  })
  const turns = options.turns ?? 2
  for (let index = 0; index < turns; index += 1) {
    const turnId = `t${index + 1}`
    add(EventTypes.MESSAGE_USER, {
      messageId: `u${index}`,
      content: content(`问题${index + 1}`),
    })
    add(EventTypes.TURN_STARTED, {}, turnId)
    for (let step = 0; step < (options.assistants ?? 1); step += 1) {
      add(
        EventTypes.MESSAGE_ASSISTANT_COMPLETED,
        {
          messageId: `a${index}-${step}`,
          content: content(`回答${index + 1}-${step + 1}`),
          model: sessionModel,
        },
        turnId,
      )
    }
    if (index === turns - 1 && options.plan === true) {
      add(
        EventTypes.PLAN_PROPOSED,
        {
          planId: 'plan-1',
          content: {
            goal: '目标',
            files: [],
            steps: [{ id: 'step-1', title: '步骤' }],
            risks: '',
            verification: '',
            markdown: '',
          },
        },
        turnId,
      )
    }
    if (index === turns - 1) {
      const status = options.lastStatus ?? 'completed'
      if (status === 'completed') add(EventTypes.TURN_COMPLETED, { durationMs: 5 }, turnId)
      else if (status === 'failed') {
        add(EventTypes.TURN_FAILED, { error: { code: 'model.error' }, retryable: false }, turnId)
      } else if (status === 'aborted') {
        add(EventTypes.TURN_ABORTED, { reason: 'user' }, turnId)
      }
    } else {
      add(EventTypes.TURN_COMPLETED, { durationMs: 5 }, turnId)
    }
  }
  return reduceSessionEvents(createSessionView(sessionId), events)
}

function installBridge(handler: (method: string, params: unknown) => unknown) {
  const request = vi.fn(async (method: string, params: unknown, _options?: unknown) => {
    try {
      return { ok: true, result: await handler(method, params) }
    } catch (error) {
      return { ok: false, error: { code: error instanceof Error ? error.message : 'rpc.internal' } }
    }
  })
  vi.stubGlobal('cairn', {
    ready: async () => ({ ok: true, result: undefined }),
    request,
    on: () => () => undefined,
  })
  return request
}

const suggestCalls = (request: ReturnType<typeof installBridge>) =>
  request.mock.calls.filter(([method]) => method === 'session.suggestPrompt')

function input(): HTMLTextAreaElement {
  return screen.getByLabelText('输入消息') as HTMLTextAreaElement
}

function suggestionLayer(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-composer-suggestion]')
}

function shownSuggestion(): string | null {
  return document.querySelector<HTMLElement>('[data-composer-suggestion-text]')?.textContent ?? null
}

function suggestionHint(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-composer-suggestion-hint]')
}

function renderComposer(options?: {
  readonly view?: SessionView
  readonly status?: SessionStatus
  readonly promptSuggestions?: boolean
  readonly sessionId?: string
}) {
  const sessionId = options?.sessionId ?? 's1'
  const view = options?.view ?? buildView(sessionId)
  const status = options?.status ?? 'idle'
  const sendPrompt = vi.fn(async () => true)
  const store = createStore<Record<string, unknown>>(() => ({
    activeSessionId: sessionId,
    views: { [sessionId]: view },
    sessions: [
      { sessionId, title: '测试', projectPath: '/w', status: 'idle', createdAt: 1, updatedAt: 1 },
    ],
    awaitingTurn: {},
    projects: [],
    agents: [],
    teams: undefined,
    recentAgents: [],
    settings: {
      providers: [],
      permissionMode: 'full-access',
      ...(options?.promptSuggestions === undefined
        ? {}
        : { promptSuggestions: options.promptSuggestions }),
    },
    sendPrompt,
    setSessionModel: vi.fn(async () => true),
    setSessionThinkingLevel: vi.fn(async () => true),
    compactSession: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
    updateSettings: vi.fn(async () => undefined),
    renameSession: vi.fn(async () => true),
    setSessionAgent: vi.fn(async () => true),
    setSessionTeam: vi.fn(async () => true),
    setGoal: vi.fn(async () => ({ ok: true })),
    inspectRun: vi.fn(async () => undefined),
    listSkills: vi.fn(async () => []),
    delegationTargets: vi.fn(async () => undefined),
    inspections: {},
    changes: {},
    changeSets: {},
    questions: {},
    approvals: {},
    searchFiles: vi.fn(async () => ({ entries: [], truncated: false })),
  })) as unknown as SessionStore
  const i18n = createI18n('zh-CN')
  const ui = (nextStatus: SessionStatus) => (
    <I18nextProvider i18n={i18n}>
      <TooltipProvider>
        <SessionStoreProvider store={store}>
          <Composer
            sessionId={sessionId}
            status={nextStatus}
            run={undefined}
            agent={undefined}
            model={sessionModel}
            projectPath="/w"
            contextTokens={undefined}
          />
        </SessionStoreProvider>
      </TooltipProvider>
    </I18nextProvider>
  )
  const rendered = render(ui(status))
  return {
    ...rendered,
    store,
    sendPrompt,
    rerenderWithStatus: (nextStatus: SessionStatus) => rendered.rerender(ui(nextStatus)),
  }
}

describe('Composer prompt suggestions', () => {
  beforeEach(() => {
    resetPromptSuggestionCache()
    clearComposerDraft(sessionDraftKey('s1'))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    resetPromptSuggestionCache()
    clearComposerDraft(sessionDraftKey('s1'))
  })

  it('shows the suggestion with a trailing Tab hint, fills only the suggestion on Tab without sending, then sends on Enter', async () => {
    installBridge((method) =>
      method === 'session.suggestPrompt' ? { suggestion: '继续修复登录' } : {},
    )
    const { sendPrompt } = renderComposer()
    const textarea = input()
    await waitFor(() => expect(shownSuggestion()).toBe('继续修复登录'))
    expect(suggestionHint()?.textContent).toBe('Tab')
    expect(suggestionLayer()?.textContent).toBe('继续修复登录Tab')
    expect(textarea.value).toBe('')
    expect(textarea.placeholder).not.toContain('Tab')
    expect(textarea.placeholder).not.toBe('继续修复登录')
    expect(sendPrompt).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Tab' })
    expect(textarea.value).toBe('继续修复登录')
    expect(suggestionLayer()).toBeNull()
    expect(suggestionHint()).toBeNull()
    expect(sendPrompt).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Enter' })
    await waitFor(() =>
      expect(sendPrompt).toHaveBeenCalledWith('继续修复登录', 'normal', expect.any(Object)),
    )
  })

  it('fills the suggestion on ArrowRight without sending', async () => {
    installBridge((method) =>
      method === 'session.suggestPrompt' ? { suggestion: '继续修复登录' } : {},
    )
    const { sendPrompt } = renderComposer()
    const textarea = input()
    await waitFor(() => expect(shownSuggestion()).toBe('继续修复登录'))
    expect(suggestionHint()).not.toBeNull()
    fireEvent.keyDown(textarea, { key: 'ArrowRight' })
    expect(textarea.value).toBe('继续修复登录')
    expect(suggestionLayer()).toBeNull()
    expect(suggestionHint()).toBeNull()
    expect(sendPrompt).not.toHaveBeenCalled()
  })

  it('does not send the suggestion on Enter before it is accepted', async () => {
    installBridge((method) =>
      method === 'session.suggestPrompt' ? { suggestion: '继续修复登录' } : {},
    )
    const { sendPrompt } = renderComposer()
    const textarea = input()
    await waitFor(() => expect(shownSuggestion()).toBe('继续修复登录'))

    fireEvent.keyDown(textarea, { key: 'Enter' })
    await act(async () => {
      await Promise.resolve()
    })
    expect(sendPrompt).not.toHaveBeenCalled()
    expect(textarea.value).toBe('')
    expect(shownSuggestion()).toBe('继续修复登录')
    expect(suggestionHint()?.textContent).toBe('Tab')
  })

  it('hides the suggestion and Tab hint together when the suggestion is dismissed by typing', async () => {
    installBridge((method) =>
      method === 'session.suggestPrompt' ? { suggestion: '继续修复登录' } : {},
    )
    renderComposer()
    const textarea = input()
    await waitFor(() => expect(shownSuggestion()).toBe('继续修复登录'))
    expect(suggestionHint()).not.toBeNull()

    fireEvent.change(textarea, { target: { value: '自' } })
    expect(textarea.value).toBe('自')
    expect(suggestionLayer()).toBeNull()
    expect(suggestionHint()).toBeNull()
    expect(textarea.placeholder).toBe(NORMAL_PLACEHOLDER)
  })

  it('ignores Tab while the IME is composing and keeps the hint visible', async () => {
    installBridge((method) =>
      method === 'session.suggestPrompt' ? { suggestion: '继续修复登录' } : {},
    )
    renderComposer()
    const textarea = input()
    await waitFor(() => expect(shownSuggestion()).toBe('继续修复登录'))

    fireEvent.keyDown(textarea, { key: 'Tab', isComposing: true })
    expect(textarea.value).toBe('')
    expect(shownSuggestion()).toBe('继续修复登录')
    expect(suggestionHint()?.textContent).toBe('Tab')
  })

  it('hides the Tab hint while the slash command panel or mention menu is open', async () => {
    const user = userEvent.setup()
    installBridge((method) =>
      method === 'session.suggestPrompt' ? { suggestion: '继续修复登录' } : {},
    )
    renderComposer()
    const textarea = input()
    await waitFor(() => expect(shownSuggestion()).toBe('继续修复登录'))

    await user.type(textarea, '/pl')
    expect(suggestionLayer()).toBeNull()
    expect(suggestionHint()).toBeNull()
    expect(document.getElementById('composer-command-list')).not.toBeNull()
    fireEvent.keyDown(textarea, { key: 'Tab' })
    expect(textarea.value).toBe('/plan ')
    expect(suggestionHint()).toBeNull()

    fireEvent.change(textarea, { target: { value: '@' } })
    expect(document.getElementById('composer-mention-list')).not.toBeNull()
    expect(suggestionLayer()).toBeNull()
    expect(suggestionHint()).toBeNull()
    fireEvent.keyDown(textarea, { key: 'Tab' })
    expect(textarea.value).toBe('@')
    expect(suggestionHint()).toBeNull()
  })

  it('describes the suggestion to assistive tech without exposing the Tab hint as input content', async () => {
    installBridge((method) =>
      method === 'session.suggestPrompt' ? { suggestion: '继续修复登录' } : {},
    )
    renderComposer()
    const textarea = input()
    await waitFor(() => expect(shownSuggestion()).toBe('继续修复登录'))
    const descriptionId = textarea.getAttribute('aria-describedby')
    expect(descriptionId).toBeTruthy()
    expect(document.getElementById(descriptionId ?? '')?.textContent).toBe(
      '当前有一条建议，按 Tab 填入',
    )
    expect(suggestionLayer()?.parentElement?.getAttribute('aria-hidden')).toBe('true')
    expect(textarea.value).toBe('')

    fireEvent.keyDown(textarea, { key: 'Tab' })
    expect(textarea.value).toBe('继续修复登录')
    expect(textarea.hasAttribute('aria-describedby')).toBe(false)
  })

  it('dismisses on typing, cancels the pending request, and ignores a late result', async () => {
    let resolveSuggestion!: (value: { suggestion: string }) => void
    const request = installBridge((method) => {
      if (method === 'session.suggestPrompt') {
        return new Promise<{ suggestion: string }>((resolve) => {
          resolveSuggestion = resolve
        })
      }
      return {}
    })
    const { sendPrompt } = renderComposer()
    const textarea = input()
    await waitFor(() => expect(suggestCalls(request)).toHaveLength(1))

    fireEvent.change(textarea, { target: { value: '自' } })
    expect(textarea.value).toBe('自')
    expect(textarea.placeholder).toBe(NORMAL_PLACEHOLDER)
    expect(request).toHaveBeenCalledWith(
      'session.suggestPrompt.cancel',
      { requestId: expect.any(String) },
      undefined,
    )

    await act(async () => {
      resolveSuggestion({ suggestion: '迟到建议' })
      await Promise.resolve()
    })
    expect(textarea.value).toBe('自')
    expect(textarea.placeholder).toBe(NORMAL_PLACEHOLDER)
    expect(sendPrompt).not.toHaveBeenCalled()
  })

  it('shows no suggestion and no error when the request fails', async () => {
    const request = installBridge((method) => {
      if (method === 'session.suggestPrompt') throw new Error('model.failed')
      return {}
    })
    const { sendPrompt } = renderComposer()
    const textarea = input()
    await waitFor(() => expect(suggestCalls(request)).toHaveLength(1))
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(textarea.placeholder).toBe(NORMAL_PLACEHOLDER)

    fireEvent.change(textarea, { target: { value: '你好' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    await waitFor(() =>
      expect(sendPrompt).toHaveBeenCalledWith('你好', 'normal', expect.any(Object)),
    )
  })

  it('does not request or show when the setting is off', async () => {
    const request = installBridge(async () => ({ suggestion: '不应出现' }))
    renderComposer({ promptSuggestions: false })
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(0)
    expect(input().placeholder).toBe(NORMAL_PLACEHOLDER)
  })

  it.each([
    ['one turn', () => buildView('s1', { turns: 1 })],
    ['no assistant replies', () => buildView('s1', { assistants: 0 })],
    ['failed last turn', () => buildView('s1', { lastStatus: 'failed' })],
    ['aborted last turn', () => buildView('s1', { lastStatus: 'aborted' })],
    ['plan turn', () => buildView('s1', { plan: true })],
  ])('does not request for %s', async (_name, makeView) => {
    const request = installBridge(async () => ({ suggestion: '不应出现' }))
    renderComposer({ view: makeView() })
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(0)
    expect(input().placeholder).toBe(NORMAL_PLACEHOLDER)
  })

  it('does not request while the session is running', async () => {
    const request = installBridge(async () => ({ suggestion: '不应出现' }))
    renderComposer({ status: 'running' })
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(0)
    expect(input().placeholder).toBe(NORMAL_PLACEHOLDER)
  })

  it('does not request when a draft already exists', async () => {
    writeComposerDraft(sessionDraftKey('s1'), {
      text: '已有草稿',
      planMode: false,
      goalMode: false,
      attachments: [],
    })
    const request = installBridge(async () => ({ suggestion: '不应出现' }))
    renderComposer()
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(0)
    expect(input().value).toBe('已有草稿')
    expect(input().placeholder).toBe(NORMAL_PLACEHOLDER)
  })

  it('does not request when an attachment draft already exists', async () => {
    writeComposerDraft(sessionDraftKey('s1'), {
      text: '',
      planMode: false,
      goalMode: false,
      attachments: [
        { blobRef: 'b1', kind: 'file', name: 'a.txt', mimeType: 'text/plain', size: 1 },
      ],
    })
    const request = installBridge(async () => ({ suggestion: '不应出现' }))
    renderComposer()
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(0)
    expect(input().placeholder).toBe(NORMAL_PLACEHOLDER)
  })

  it('does not request after a turn completes while plan mode is on', async () => {
    const user = userEvent.setup()
    const request = installBridge(async () => ({ suggestion: '不应出现' }))
    const { store } = renderComposer({ view: buildView('s1', { lastStatus: 'running' }) })
    expect(suggestCalls(request)).toHaveLength(0)

    await user.type(input(), '/plan{Enter}')
    expect(screen.getByRole('button', { name: '切换 Agent：计划' })).toBeTruthy()
    expect(input().value).toBe('')

    act(() => {
      store.setState({ views: { s1: buildView('s1') } })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(0)
    expect(input().placeholder).toBe(PLAN_PLACEHOLDER)
  })
})
