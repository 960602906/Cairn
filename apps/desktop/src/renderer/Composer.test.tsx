// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type {
  EventEnvelope,
  ProviderConfig,
  RunInspectResult,
  SessionStatus,
} from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { Composer, ModeMenu } from './Composer.js'
import { COMPOSER_FOCUS_EVENT } from './layout/shortcuts.js'
import {
  enabledModelChoices,
  modelLabel,
  modelLabels,
  resolveDefaultModel,
  sameModel,
} from './model-labels.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { TooltipProvider } from './ui/index.js'

afterEach(cleanup)

const capabilities = {
  contextWindow: 100_000,
  maxOutputTokens: 8_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsReasoning: false,
}

const providers: ProviderConfig[] = [
  {
    id: 'p1',
    kind: 'openai',
    displayName: '供应商一',
    baseUrl: 'https://example.com',
    models: [
      { id: 'fast', ...capabilities },
      { id: 'off', displayName: '停用模型', enabled: false, ...capabilities },
    ],
  },
  {
    id: 'p2',
    kind: 'openai',
    displayName: '供应商二',
    baseUrl: 'https://example.com',
    models: [{ id: 'strong', displayName: '强', ...capabilities }],
  },
]

const fast = { providerId: 'p1', modelId: 'fast' }
const strong = { providerId: 'p2', modelId: 'strong' }

describe('Composer model helpers', () => {
  it('lists enabled models, resolves defaults, and compares model refs', () => {
    expect(enabledModelChoices(providers).map((choice) => choice.name)).toEqual(['fast', '强'])
    expect(sameModel(fast, { ...fast })).toBe(true)
    expect(sameModel(fast, strong)).toBe(false)
    expect(sameModel(undefined, fast)).toBe(false)
    expect(resolveDefaultModel(providers, strong)).toEqual(strong)
    expect(resolveDefaultModel(providers, { providerId: 'p1', modelId: 'missing' })).toEqual(fast)
    expect(resolveDefaultModel([], fast)).toBeUndefined()
  })

  it('labels configured, unknown, and missing models', () => {
    expect(modelLabels(fast, providers)).toEqual({ short: 'fast', full: '供应商一 · fast' })
    expect(modelLabels({ providerId: 'missing', modelId: 'raw' }, providers)).toEqual({
      short: 'raw',
      full: 'raw',
    })
    expect(modelLabels({ providerId: 'p1', modelId: 'unknown' }, providers)).toEqual({
      short: 'unknown',
      full: '供应商一 · unknown',
    })
    expect(modelLabels(undefined, providers)).toEqual({ short: undefined, full: undefined })
    // 面板里的全名在配置缺失时保留原始 id，不丢供应商信息。
    expect(modelLabel(fast, providers)).toBe('供应商一 · fast')
    expect(modelLabel(strong, providers)).toBe('供应商二 · 强')
    expect(modelLabel({ providerId: 'p1', modelId: 'unknown' }, providers)).toBe(
      '供应商一 · unknown',
    )
    expect(modelLabel({ providerId: 'missing', modelId: 'raw' }, providers)).toBe('missing · raw')
  })
})

describe('ModeMenu', () => {
  it('focuses the current permission mode when the menu opens', async () => {
    const user = userEvent.setup()
    const updateSettings = vi.fn(async () => ({ permissionMode: 'ask' as const }))
    const store = createStore<Record<string, unknown>>(() => ({
      settings: { providers, permissionMode: 'ask' },
      updateSettings,
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <ModeMenu />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await user.click(screen.getByRole('button', { name: '权限模式：询问' }))
    const current = await screen.findByRole('menuitem', { name: /^询问/ })
    await waitFor(() => expect(document.activeElement).toBe(current))
    // 直接按 Enter 保持当前权限模式，不会换成列表第一项。
    await user.keyboard('{Enter}')
    expect(updateSettings).not.toHaveBeenCalled()
  })
})

describe('Composer /goal', () => {
  const runLimits = {
    maxStepsPerTurn: 50,
    maxTurnDurationMs: 1_800_000,
    maxConsecutiveToolErrors: 5,
  }
  const goalLimits = { maxTurns: 20, maxDurationMs: 3_600_000 }
  const mainModel = { providerId: 'p1', modelId: 'fast' }
  const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
    ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

  const goalView = (extra: EventEnvelope[] = []) =>
    reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'a', version: 1 },
        model: mainModel,
        mode: 'interactive',
        limits: runLimits,
      }),
      ev(3, 'goal.created', { goalId: 'g1', condition: '测试全部通过', limits: goalLimits }),
      ev(4, 'message.user', {
        messageId: 'u1',
        content: [{ type: 'text', text: '测试全部通过' }],
      }),
      ...extra,
    ])

  const activeGoal = () => goalView([ev(5, 'turn.started', {})])

  function renderComposer(
    view = createSessionView('s1'),
    goalActions: {
      setGoal?: (sessionId: string, condition: string, prompt?: string) => Promise<unknown>
      pauseGoal?: (sessionId: string) => Promise<unknown>
      resumeGoal?: (sessionId: string) => Promise<unknown>
      clearGoal?: (sessionId: string) => Promise<unknown>
    } = {},
    onOpenPanel?: ((panel: string) => void) | undefined,
    status: SessionStatus = 'idle',
    inspection?: RunInspectResult,
    extraStore?: Record<string, unknown>,
  ) {
    const setGoal = goalActions.setGoal ?? vi.fn(async () => ({ ok: true }))
    const pauseGoal = goalActions.pauseGoal ?? vi.fn(async () => ({ ok: true }))
    const resumeGoal = goalActions.resumeGoal ?? vi.fn(async () => ({ ok: true }))
    const clearGoal = goalActions.clearGoal ?? vi.fn(async () => ({ ok: true }))
    const sendPrompt = vi.fn(async () => true)
    const store = createStore<Record<string, unknown>>(() => ({
      sendPrompt,
      setSessionModel: vi.fn(async () => true),
      setSessionThinkingLevel: vi.fn(async () => true),
      compactSession: vi.fn(async () => undefined),
      abort: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => ({ permissionMode: 'ask' })),
      renameSession: vi.fn(async () => true),
      setSessionAgent: vi.fn(async () => true),
      ...extraStore,
      inspectRun: vi.fn(async () => undefined),
      listSkills: vi.fn(async () => []),
      delegationTargets: vi.fn(async () => undefined),
      setGoal,
      pauseGoal,
      resumeGoal,
      clearGoal,
      inspections:
        inspection === undefined
          ? {}
          : { 's1:root': { loading: false, result: inspection, error: undefined } },
      settings: { providers, permissionMode: 'ask' },
      agents: [],
      projects: [],
      views: { s1: view },
      awaitingTurn: {},
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <TooltipProvider>
          <SessionStoreProvider store={store}>
            <Composer
              sessionId="s1"
              status={status}
              run={undefined}
              agent={undefined}
              model={mainModel}
              projectPath="/w"
              contextTokens={undefined}
              onOpenPanel={onOpenPanel}
              onNewChat={vi.fn()}
              onOpenSettings={vi.fn()}
              onOpenSearch={vi.fn()}
            />
          </SessionStoreProvider>
        </TooltipProvider>
      </I18nextProvider>,
    )
    return { setGoal, pauseGoal, resumeGoal, clearGoal, onOpenPanel, sendPrompt }
  }

  const input = () => screen.getByLabelText('输入消息') as HTMLTextAreaElement

  it('focuses the input when the app dispatches the focus event', () => {
    renderComposer()
    const textarea = input()
    textarea.blur()
    expect(document.activeElement).not.toBe(textarea)
    window.dispatchEvent(new Event(COMPOSER_FOCUS_EVENT))
    expect(document.activeElement).toBe(textarea)
  })

  it('inserts an @session target and sends it as a session reference', async () => {
    const user = userEvent.setup()
    const session = (sessionId: string, title: string, extra: Record<string, unknown> = {}) => ({
      sessionId,
      title,
      projectPath: '/w',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    })
    const { sendPrompt } = renderComposer(
      createSessionView('s1'),
      {},
      undefined,
      'idle',
      undefined,
      {
        sessions: [
          session('s1', '当前'),
          session('s2', '会话二'),
          session('s3', '别的项目', { projectPath: '/other' }),
          session('s4', '归档', { status: 'archived' }),
        ],
        searchFiles: vi.fn(async () => ({ entries: [], truncated: false })),
      },
    )
    const textarea = input()
    await user.type(textarea, '@')
    await user.click(await screen.findByRole('option', { name: /会话二/ }))
    expect(textarea.value).toBe('@会话二 ')
    await user.type(textarea, '把 auth 改动同步过去{Enter}')
    await waitFor(() =>
      expect(sendPrompt).toHaveBeenCalledWith(
        '@会话二 把 auth 改动同步过去',
        'normal',
        expect.objectContaining({
          sessions: [{ sessionId: 's2', title: '会话二' }],
          sessionNames: expect.arrayContaining(['会话二', 's2']),
        }),
      ),
    )
  })

  it('returns focus to the input after sending with the button', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    await user.type(textarea, '发出去')
    await user.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(document.activeElement).toBe(textarea))
  })

  it('returns focus to the input after stopping', async () => {
    const user = userEvent.setup()
    renderComposer(createSessionView('s1'), {}, undefined, 'running')
    const textarea = input()
    await user.click(screen.getByRole('button', { name: '停止' }))
    await waitFor(() => expect(document.activeElement).toBe(textarea))
  })

  it('starts a goal from /goal <text> and clears the draft on success', async () => {
    const user = userEvent.setup()
    const { setGoal } = renderComposer()
    await user.type(input(), '/goal 测试全部通过{Enter}')
    await waitFor(() => expect(setGoal).toHaveBeenCalledWith('s1', '测试全部通过', '测试全部通过'))
    await screen.findByText(/已开始目标/)
    expect(input().value).toBe('')
  })

  it('toggles goal mode with bare /goal and shows it on the agent trigger', async () => {
    const user = userEvent.setup()
    renderComposer()
    await user.type(input(), '/goal{Enter}')
    expect(input().value).toBe('')
    expect(screen.getByRole('button', { name: '切换 Agent：目标' })).toBeTruthy()
    await user.type(input(), '/goal{Enter}')
    expect(screen.getByRole('button', { name: '切换 Agent：智能体' })).toBeTruthy()
  })

  it('sends a normal turn instead of setGoal when a goal is already open', async () => {
    const user = userEvent.setup()
    const { setGoal, sendPrompt } = renderComposer(activeGoal())
    await user.type(input(), '/goal 再来一个{Enter}')
    await waitFor(() => expect(sendPrompt).toHaveBeenCalled())
    expect(setGoal).not.toHaveBeenCalled()
    expect(input().value).toBe('')
  })

  it('sends with goal mode from the agent picker and mutually excludes plan mode', async () => {
    const user = userEvent.setup()
    const { setGoal, sendPrompt } = renderComposer()
    await user.click(screen.getByRole('button', { name: '切换 Agent：智能体' }))
    await user.click(await screen.findByRole('option', { name: /^目标/ }))
    expect(screen.getByRole('button', { name: '切换 Agent：目标' })).toBeTruthy()
    expect(input().placeholder).toMatch(/测试全部通过/)

    await user.click(screen.getByRole('button', { name: '切换 Agent：目标' }))
    await user.click(await screen.findByRole('option', { name: /^计划/ }))
    expect(screen.getByRole('button', { name: '切换 Agent：计划' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '切换 Agent：目标' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '切换 Agent：计划' }))
    await user.click(await screen.findByRole('option', { name: /^目标/ }))
    await user.type(input(), '帮我把这批测试全部跑绿。{Enter}')
    await waitFor(() =>
      expect(setGoal).toHaveBeenCalledWith(
        's1',
        '把这批测试全部跑绿。',
        '帮我把这批测试全部跑绿。',
      ),
    )
    expect(sendPrompt).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '切换 Agent：智能体' })).toBeTruthy()
  })

  it('skips starting a goal for a question and shows a notice', async () => {
    const user = userEvent.setup()
    const { setGoal, sendPrompt } = renderComposer()
    await user.click(screen.getByRole('button', { name: '切换 Agent：智能体' }))
    await user.click(await screen.findByRole('option', { name: /^目标/ }))
    await user.type(input(), '什么是闭包？{Enter}')
    await waitFor(() => expect(sendPrompt).toHaveBeenCalled())
    expect(setGoal).not.toHaveBeenCalled()
    await screen.findByText(/这次没有启动目标/)
  })

  it('styles full-access in danger tone on the menu and trigger', async () => {
    const user = userEvent.setup()
    const store2 = createStore<Record<string, unknown>>(() => ({
      sendPrompt: vi.fn(async () => true),
      setSessionModel: vi.fn(async () => true),
      setSessionThinkingLevel: vi.fn(async () => true),
      compactSession: vi.fn(async () => undefined),
      abort: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => ({ permissionMode: 'full-access' as const })),
      renameSession: vi.fn(async () => true),
      setSessionAgent: vi.fn(async () => true),
      inspectRun: vi.fn(async () => undefined),
      listSkills: vi.fn(async () => []),
      delegationTargets: vi.fn(async () => undefined),
      setGoal: vi.fn(async () => ({ ok: true })),
      pauseGoal: vi.fn(async () => ({ ok: true })),
      resumeGoal: vi.fn(async () => ({ ok: true })),
      clearGoal: vi.fn(async () => ({ ok: true })),
      inspections: {},
      settings: { providers, permissionMode: 'full-access' },
      agents: [],
      projects: [],
      views: { s1: createSessionView('s1') },
      awaitingTurn: {},
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <TooltipProvider>
          <SessionStoreProvider store={store2}>
            <Composer
              sessionId="s1"
              status="idle"
              run={undefined}
              agent={undefined}
              model={mainModel}
              projectPath="/w"
              contextTokens={undefined}
              onNewChat={vi.fn()}
              onOpenSettings={vi.fn()}
              onOpenSearch={vi.fn()}
            />
          </SessionStoreProvider>
        </TooltipProvider>
      </I18nextProvider>,
    )
    const trigger = screen.getByRole('button', { name: '权限模式：完全访问' })
    expect(trigger.querySelector('.text-danger')).toBeTruthy()
    await user.click(trigger)
    const item = await screen.findByRole('menuitem', { name: /完全访问/ })
    expect(item.className).toContain('text-danger')
  })

  it('sends a plan turn while a goal is open and clears the goal mode toggle', async () => {
    const user = userEvent.setup()
    const { sendPrompt } = renderComposer(activeGoal())
    await user.click(screen.getByRole('button', { name: '切换 Agent：智能体' }))
    await user.click(await screen.findByRole('option', { name: /^目标/ }))
    expect(screen.getByRole('button', { name: '切换 Agent：目标' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '切换 Agent：目标' }))
    await user.click(await screen.findByRole('option', { name: /^计划/ }))
    expect(screen.getByRole('button', { name: '切换 Agent：计划' })).toBeTruthy()
    // 仅切换计划不会发消息；发送时主进程会用 plan_mode 暂停目标。
    await user.type(input(), '先做个计划{Enter}')
    await waitFor(() =>
      expect(sendPrompt).toHaveBeenCalledWith('先做个计划', 'plan', expect.anything()),
    )
    expect(screen.getByRole('button', { name: '切换 Agent：智能体' })).toBeTruthy()
  })

  it('merges agent, plan, and goal modes into the agent picker and places attachment button first', async () => {
    const user = userEvent.setup()
    renderComposer()
    const attach = screen.getByRole('button', { name: '添加附件' })
    const agentTrigger = screen.getByRole('button', { name: '切换 Agent：智能体' })
    expect(
      attach.compareDocumentPosition(agentTrigger) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    await user.click(agentTrigger)
    const listbox = await screen.findByRole('listbox')
    expect(within(listbox).getByRole('option', { name: /^智能体/ })).toBeTruthy()
    expect(within(listbox).getByRole('option', { name: /^计划/ })).toBeTruthy()
    expect(within(listbox).getByRole('option', { name: /^目标/ })).toBeTruthy()
    await user.click(within(listbox).getByRole('option', { name: /^计划/ }))
    expect(screen.getByRole('button', { name: '切换 Agent：计划' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '切换 Agent：计划' }))
    await user.click(await screen.findByRole('option', { name: /^智能体/ }))
    expect(screen.getByRole('button', { name: '切换 Agent：智能体' })).toBeTruthy()
  })

  it('returns focus to the input after picking a mode or pressing Escape', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    await user.click(screen.getByRole('button', { name: '权限模式：询问' }))
    await user.click(await screen.findByRole('menuitem', { name: /^自动/ }))
    await waitFor(() => expect(document.activeElement).toBe(textarea))

    await user.click(screen.getByRole('button', { name: /权限模式：/ }))
    await screen.findByRole('menuitem', { name: /^询问/ })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(textarea))
  })

  it('does not pull focus back to the input when the menu is dismissed elsewhere', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    await user.click(screen.getByRole('button', { name: '权限模式：询问' }))
    await screen.findByRole('menuitem', { name: /^自动/ })
    // 模态菜单会给 body 加上 pointer-events: none，用事件模拟点在菜单外面。
    fireEvent.pointerDown(document.body)
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: /^自动/ })).toBeNull())
    await waitFor(() => expect(document.activeElement).not.toBe(textarea))
  })

  it('returns focus to the input after switching models', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    const trigger = screen.getByRole('button', { name: '模型：供应商一 · fast' })
    expect(trigger.textContent).toContain('fast')
    expect(trigger.textContent).not.toContain('供应商一')
    await user.click(trigger)
    await user.click(await screen.findByRole('option', { name: /强/ }))
    await waitFor(() => expect(document.activeElement).toBe(textarea))
  })

  it('still opens the model picker from /model', async () => {
    const user = userEvent.setup()
    renderComposer()
    await user.type(input(), '/model{Enter}')
    await screen.findByRole('listbox', { name: '下一轮使用的模型' })
    // 启用模型很少时不显示搜索框。
    expect(screen.queryByRole('combobox', { name: '搜索模型' })).toBeNull()
  })

  it('shows the memories injected this turn (M10-04)', async () => {
    const inspection = {
      tree: {},
      snapshots: [
        {
          snapshotId: 'snap-1',
          sessionId: 's1',
          runId: 'r1',
          agent: { id: 'builtin.coder', version: 1 },
          model: mainModel,
          createdAt: 1,
          tokens: 10,
          systemPrompt: [{ title: 'Memory', text: '# Memory\n- 用 pnpm', tokens: 10 }],
          skills: [],
          tools: [],
          history: { messages: 0, tokens: 0, preview: [] },
          memory: {
            ids: ['mem-1'],
            entries: 1,
            dropped: 2,
            truncated: true,
            items: [{ memoryId: 'mem-1', scope: 'project', content: '提交信息用中文' }],
          },
        },
      ],
      settings: { projectPath: '/w', workspacePath: '/w', permissionRules: [] },
    } as unknown as RunInspectResult
    const user = userEvent.setup()
    renderComposer(undefined, {}, undefined, 'idle', inspection)
    await user.type(input(), '/context{Enter}')
    expect(await screen.findByText('本轮注入的记忆')).toBeTruthy()
    expect(screen.getByText('1 条 · 2 条被裁剪')).toBeTruthy()
    expect(screen.queryByText('提交信息用中文')).toBeNull()
    expect(screen.queryByText('mem-1')).toBeNull()
    await user.click(screen.getByRole('button', { name: /^本轮注入的记忆/ }))
    expect(screen.getByText('提交信息用中文')).toBeTruthy()
    expect(screen.queryByText('mem-1')).toBeNull()
  })

  it('returns focus to the input after closing the context popover', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    await user.type(textarea, '/context{Enter}')
    await screen.findByLabelText('上下文用量')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(textarea))
  })

  it('returns focus to the input after closing the agent picker', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    await user.type(textarea, '/agent{Enter}')
    await screen.findByRole('listbox', { name: '选择 Agent' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(textarea))
  })

  it('ignores arrows and Enter while the input method is composing', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    await user.type(textarea, '/')
    await screen.findByRole('listbox', { name: '输入指令' })
    const active = textarea.getAttribute('aria-activedescendant')
    fireEvent.keyDown(textarea, { key: 'ArrowDown', isComposing: true })
    expect(textarea.getAttribute('aria-activedescendant')).toBe(active)
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true })
    expect(textarea.value).toBe('/')
    expect(screen.getByRole('listbox', { name: '输入指令' })).toBeTruthy()
  })

  it('toggles plan mode with the shortcut while the command list is open', async () => {
    const user = userEvent.setup()
    renderComposer()
    const textarea = input()
    await user.type(textarea, '/')
    await screen.findByRole('listbox', { name: '输入指令' })
    fireEvent.keyDown(textarea, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(screen.getByRole('button', { name: '切换 Agent：计划' })).toBeTruthy()
    fireEvent.keyDown(textarea, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(screen.getByRole('button', { name: '切换 Agent：智能体' })).toBeTruthy()
  })

  describe('附件（ADR-0052）', () => {
    const mainApi = (saved: Record<string, unknown>) => ({
      request: vi.fn(async () => ({ ok: true, result: saved })),
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('粘贴没有路径的截图：保存成附件并显示缩略图', async () => {
      vi.stubGlobal(
        'cairn',
        mainApi({
          blobRef: 'b1',
          kind: 'image',
          name: '截图.png',
          mimeType: 'image/png',
          size: 8,
        }),
      )
      renderComposer()
      fireEvent.paste(input(), {
        clipboardData: {
          files: [new File([new Uint8Array([137, 80, 78, 71])], '截图.png', { type: 'image/png' })],
          items: [],
          getData: () => '',
        },
      })
      const thumb = await screen.findByAltText('截图.png')
      expect(thumb).toBeTruthy()
      expect(thumb.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
    })

    it('粘贴普通文件：显示名称与大小，可单独移除', async () => {
      vi.stubGlobal(
        'cairn',
        mainApi({
          blobRef: 'b2',
          kind: 'file',
          name: '报告.pdf',
          mimeType: 'application/pdf',
          size: 1536 * 1024,
        }),
      )
      renderComposer()
      fireEvent.paste(input(), {
        clipboardData: {
          files: [new File([new Uint8Array([1, 2, 3])], '报告.pdf', { type: 'application/pdf' })],
          items: [],
          getData: () => '',
        },
      })
      expect(await screen.findByText('报告.pdf')).toBeTruthy()
      expect(screen.getByText('1.5 MB')).toBeTruthy()

      fireEvent.click(screen.getByLabelText('移除附件'))
      expect(screen.queryByText('报告.pdf')).toBeNull()
    })

    it('只有附件没有文字也能发送，发送时随输入带上', async () => {
      vi.stubGlobal(
        'cairn',
        mainApi({
          blobRef: 'b1',
          kind: 'image',
          name: '截图.png',
          mimeType: 'image/png',
          size: 8,
        }),
      )
      const user = userEvent.setup()
      const { sendPrompt } = renderComposer()
      fireEvent.paste(input(), {
        clipboardData: {
          files: [new File([new Uint8Array([137, 80, 78, 71])], '截图.png', { type: 'image/png' })],
          items: [],
          getData: () => '',
        },
      })
      await screen.findByAltText('截图.png')
      await user.click(screen.getByRole('button', { name: '发送' }))
      await waitFor(() => expect(sendPrompt).toHaveBeenCalled())
      expect(sendPrompt).toHaveBeenCalledWith(
        '',
        'normal',
        expect.objectContaining({
          attachments: [
            expect.objectContaining({
              blobRef: 'b1',
              kind: 'image',
              name: '截图.png',
              mimeType: 'image/png',
              size: 8,
            }),
          ],
        }),
      )
    })

    it('粘贴有磁盘路径的文件仍走 @ 引用，不存成附件', async () => {
      const api = mainApi({})
      vi.stubGlobal('cairn', api)
      renderComposer()
      const fromPath = { path: '/w/a.txt', type: 'text/plain' } as unknown as File
      fireEvent.paste(input(), {
        clipboardData: {
          files: [fromPath],
          items: [],
          getData: () => '',
        },
      })
      expect(api.request).not.toHaveBeenCalledWith('attachment.save', expect.anything(), undefined)
      await waitFor(() => expect(input().value).toContain('a.txt'))
    })

    it('把工作区外的文件自动转成附件', async () => {
      const api = mainApi({
        blobRef: 'b9',
        kind: 'image',
        name: 'screenshot.png',
        mimeType: 'image/png',
        size: 10,
      })
      vi.stubGlobal('cairn', api)
      renderComposer()
      const file = new File([new Uint8Array([1, 2, 3])], 'screenshot.png', {
        type: 'image/png',
      }) as File & { path: string }
      file.path = '/Users/me/Desktop/screenshot.png'
      fireEvent.paste(input(), {
        clipboardData: { files: [file], items: [], getData: () => '' },
      })
      expect(await screen.findByAltText('screenshot.png')).toBeTruthy()
      expect(api.request).toHaveBeenCalledWith(
        'attachment.save',
        expect.objectContaining({ name: 'screenshot.png', mimeType: 'image/png' }),
        undefined,
      )
      expect(input().value).not.toContain('@')
      expect(screen.queryByText(/只能引用当前工作空间里的文件/)).toBeNull()
    })

    it('拖入没有路径的文件同样保存成附件', async () => {
      vi.stubGlobal(
        'cairn',
        mainApi({
          blobRef: 'b3',
          kind: 'file',
          name: '笔记.md',
          mimeType: 'text/markdown',
          size: 10,
        }),
      )
      renderComposer()
      fireEvent.drop(input(), {
        dataTransfer: {
          types: ['Files'],
          files: [new File([new Uint8Array([1, 2])], '笔记.md', { type: 'text/markdown' })],
          getData: () => '',
        },
      })
      expect(await screen.findByText('笔记.md')).toBeTruthy()
    })

    it('starts a goal with the pending attachments as content', async () => {
      vi.stubGlobal(
        'cairn',
        mainApi({
          blobRef: 'b1',
          kind: 'image',
          name: '截图.png',
          mimeType: 'image/png',
          size: 8,
        }),
      )
      const user = userEvent.setup()
      const { setGoal } = renderComposer()
      fireEvent.paste(input(), {
        clipboardData: {
          files: [new File([new Uint8Array([137, 80, 78, 71])], '截图.png', { type: 'image/png' })],
          items: [],
          getData: () => '',
        },
      })
      await screen.findByAltText('截图.png')
      await user.type(input(), '/goal 测试全部通过{Enter}')
      await waitFor(() =>
        expect(setGoal).toHaveBeenCalledWith('s1', '测试全部通过', '测试全部通过', [
          { type: 'text', text: '测试全部通过' },
          { type: 'image', blobRef: 'b1', mimeType: 'image/png' },
        ]),
      )
    })

    it('drops external files listed only in items', async () => {
      const api = mainApi({})
      vi.stubGlobal('cairn', api)
      renderComposer()
      const fromPath = { path: '/w/a.txt', type: 'text/plain' } as unknown as File
      fireEvent.drop(input(), {
        dataTransfer: {
          types: ['Files'],
          items: [{ kind: 'file', getAsFile: () => fromPath, webkitGetAsEntry: () => null }],
          getData: () => '',
        },
      })
      await waitFor(() => expect(input().value).toContain('a.txt'))
    })

    it('adds attachments from the paperclip picker', async () => {
      const api = mainApi({
        blobRef: 'b4',
        kind: 'file',
        name: 'a.md',
        mimeType: 'text/markdown',
        size: 3,
      })
      vi.stubGlobal('cairn', api)
      renderComposer()
      fireEvent.click(screen.getByRole('button', { name: '添加附件' }))
      const picker = document.querySelector('input[type="file"]') as HTMLInputElement
      fireEvent.change(picker, {
        target: {
          files: [new File([new Uint8Array([1, 2, 3])], 'a.md', { type: 'text/markdown' })],
        },
      })
      expect(await screen.findByText('a.md')).toBeTruthy()
      expect(api.request).toHaveBeenCalledWith(
        'attachment.save',
        expect.objectContaining({ name: 'a.md' }),
        undefined,
      )
    })

    it('does not show a GitHub toolbar button, attaches pasted Issue URL, and prepends untrusted context on send', async () => {
      const fetchGithubItem = vi.fn(async () => ({
        kind: 'issue' as const,
        number: 42,
        title: 'Bug 42',
        state: 'OPEN',
        author: 'alice',
        url: 'https://github.com/acme/cairn/issues/42',
        body: 'Repro',
        labels: [],
        comments: [],
      }))
      const getGithubStatus = vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
        host: 'github.com',
      }))
      const { sendPrompt } = renderComposer(undefined, {}, undefined, 'idle', undefined, {
        getGithubStatus,
        fetchGithubItem,
      })

      await waitFor(() => expect(getGithubStatus).toHaveBeenCalled())
      expect(screen.queryByRole('button', { name: '拉取 Issue / PR' })).toBeNull()
      expect(screen.queryByText('#GitHub')).toBeNull()
      const textarea = input()
      fireEvent.paste(textarea, {
        clipboardData: {
          getData: (type: string) =>
            type === 'text/plain' ? 'https://github.com/acme/cairn/issues/42' : '',
        },
      })
      expect(await screen.findByText('Bug 42')).toBeTruthy()
      fireEvent.change(textarea, { target: { value: 'Fix this' } })
      fireEvent.submit(textarea.closest('form')!)
      await waitFor(() => expect(sendPrompt).toHaveBeenCalled())
      expect(String((sendPrompt.mock.calls[0] as unknown[] | undefined)?.[0])).toContain(
        '<untrusted-github-context',
      )
    })
  })

  it('runs a custom slash command with the raw draft and command reference（M13-02）', async () => {
    const listSlashCommands = vi.fn(async () => [
      {
        name: 'review',
        description: 'Review the diff',
        source: 'project' as const,
        shadowed: false,
        mode: 'plan' as const,
      },
    ])
    const { sendPrompt } = renderComposer(
      createSessionView('s1'),
      {},
      undefined,
      'idle',
      undefined,
      { listSlashCommands },
    )
    const textarea = input()
    fireEvent.change(textarea, { target: { value: '/rev' } })
    const option = await screen.findByRole('option', { name: /\/review/ })
    fireEvent.mouseDown(option)
    expect(textarea.value).toBe('/review ')
    expect(sendPrompt).not.toHaveBeenCalled()

    fireEvent.change(textarea, { target: { value: '/review src/a.ts' } })
    fireEvent.submit(textarea.closest('form')!)
    await waitFor(() =>
      expect(sendPrompt).toHaveBeenCalledWith('/review src/a.ts', 'plan', {
        agents: [],
        agentNames: [],
        commands: [{ name: 'review', args: 'src/a.ts' }],
        attachments: [],
      }),
    )
  })
})
