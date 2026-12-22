// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { App } from './App.js'
import { isMacPlatform } from './layout/shortcuts.js'
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (window as { cairn?: unknown }).cairn
})
import {
  model,
  text,
  ev,
  state,
  HISTORY,
  RUNNING,
  setup,
  input,
  sendButton,
  planOn,
} from './chat-panel-test-helpers.js'

describe('Composer (M2-04)', () => {
  const capabilities = {
    contextWindow: 100_000,
    maxOutputTokens: 8_000,
    supportsTools: true,
    supportsParallelToolCalls: true,
    supportsReasoning: false,
  }
  const providers = [
    {
      id: 'fake',
      kind: 'openai',
      displayName: '测试供应商',
      baseUrl: 'https://example.com',
      models: [
        { id: 'fake-1', displayName: '快', ...capabilities },
        { id: 'fake-2', displayName: '强', ...capabilities },
      ],
    },
  ]
  const withModel = [
    ev(1, 'session.created', {
      projectId: 'p1',
      projectPath: '/work',
      workspacePath: '/work',
      title: '修复登录',
      model,
    }),
    ...HISTORY.slice(1, 6),
    ev(7, 'usage.reported', { model, usage: { inputTokens: 20_000, outputTokens: 5_000 } }),
    ev(8, 'turn.completed', { durationMs: 10 }),
    state(9, 'thinking', 'completed'),
  ]

  it('switches the session model for the next turn', async () => {
    let settings: object = { providers, permissionMode: 'ask' }
    const { request, open, emit } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => settings,
        'settings.update': (patch: object) => (settings = { ...settings, ...patch }),
      },
    })
    await open()
    const trigger = await screen.findByRole('button', { name: '模型：测试供应商 · 快' })
    expect(trigger.textContent).toContain('快')
    expect(trigger.textContent).not.toContain('测试供应商')
    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole('option', { name: /强/ }))
    expect(request).toHaveBeenCalledWith('session.setModel', {
      sessionId: 's1',
      model: { providerId: 'fake', modelId: 'fake-2' },
    })
    emit(ev(10, 'session.model.changed', { model: { providerId: 'fake', modelId: 'fake-2' } }))
    const next = await screen.findByRole('button', { name: '模型：测试供应商 · 强' })
    expect(next.textContent).toContain('强')
    expect(next.textContent).not.toContain('测试供应商')
  })

  it('switches the session agent from the composer picker (M6-08)', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
      {
        agentId: 'b',
        name: { 'zh-CN': '代码审查员', 'en-US': 'Reviewer' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 2,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { request, open } = setup({
      history: HISTORY,
      handlers: { 'agent.list': () => ({ agents }) },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '切换 Agent：编程助手' }))
    await userEvent.click(await screen.findByRole('option', { name: /更多 Agent/ }))
    await userEvent.click(await screen.findByRole('option', { name: /代码审查员/ }))
    expect(request).toHaveBeenCalledWith('session.setAgent', {
      sessionId: 's1',
      agent: { id: 'b', version: 2 },
    })
  })

  it('keeps an archived current agent visible in the picker', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: true,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: HISTORY,
      handlers: { 'agent.list': () => ({ agents }) },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '切换 Agent：编程助手' }))
    expect(await screen.findByRole('option', { name: /编程助手/ })).toBeTruthy()
    expect(screen.getByText('已归档')).toBeTruthy()
  })

  it('opens Agents settings from the picker footer', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({ agents }),
        'settings.get': () => ({ providers, permissionMode: 'ask' }),
      },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '切换 Agent：编程助手' }))
    await userEvent.click(await screen.findByRole('button', { name: '管理 Agents' }))
    expect(await screen.findByRole('heading', { name: 'Agents' })).toBeTruthy()
  })

  it('cannot switch the agent while the session is running', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: RUNNING,
      status: 'running',
      handlers: { 'agent.list': () => ({ agents }) },
    })
    await open()
    const trigger = await screen.findByRole('button', { name: '切换 Agent：编程助手' })
    expect((trigger as HTMLButtonElement).disabled).toBe(true)
    expect(trigger.getAttribute('title')).toBe('运行结束后可切换')
  })

  it('sets the session thinking level from the model menu', async () => {
    const reasoning = [
      {
        ...providers[0]!,
        models: providers[0]!.models.map((model) => ({ ...model, supportsReasoning: true })),
      },
    ]
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: reasoning }) },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '模型：测试供应商 · 快' }))
    const slider = await screen.findByRole('slider', { name: '思考强度' })
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(request).toHaveBeenCalledWith('session.setThinkingLevel', {
      sessionId: 's1',
      thinkingLevel: 'medium',
    })
  })

  it('hides disabled models from the menu but keeps the current name (M2-10)', async () => {
    const disabled = [
      {
        ...providers[0]!,
        models: providers[0]!.models.map((m) => ({ ...m, enabled: false })),
      },
    ]
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: disabled }) },
    })
    await open()
    const trigger = await screen.findByRole('button', { name: '模型：测试供应商 · 快' })
    expect((trigger as HTMLButtonElement).disabled).toBe(true)
  })

  it('changes the permission mode and shows the context usage', async () => {
    let settings: object = { providers }
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => settings,
        'settings.update': (patch: object) => (settings = { ...settings, ...patch }),
      },
    })
    await open()
    expect(
      await screen.findByRole('button', {
        name: '上下文已用 25%（25,000 / 100,000 tokens）',
      }),
    ).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '权限模式：完全访问' }))
    // Anchor at start: goal-mode hint also contains「自动」in its accessible name.
    await userEvent.click(await screen.findByRole('menuitem', { name: /^自动/ }))
    expect(request).toHaveBeenCalledWith('settings.update', { permissionMode: 'auto' })
    expect(await screen.findByRole('button', { name: '权限模式：自动' })).toBeTruthy()
  })

  it('opens the context breakdown without listing individual skills', async () => {
    const snapshot = {
      snapshotId: 'snap1',
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      model,
      createdAt: 8,
      tokens: 100,
      systemPrompt: [
        { title: 'Base prompt', text: 'base', tokens: 52 },
        { title: 'Skills', text: '- tdd: 测试驱动', tokens: 30 },
      ],
      skills: [{ name: 'tdd', description: '测试驱动', pinned: false, tokens: 30 }],
      tools: [{ name: 'read_file', description: 'read', tokens: 10 }],
      history: { messages: 1, tokens: 8, preview: [] },
    }
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
          snapshots: [snapshot],
          settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
        }),
      },
    })
    await open()
    await userEvent.click(
      await screen.findByRole('button', {
        name: '上下文已用 25%（25,000 / 100,000 tokens）',
      }),
    )
    expect(await screen.findByRole('list', { name: '上下文 token 明细' })).toBeTruthy()
    expect(screen.getByText('模型报告的占用')).toBeTruthy()
    expect(screen.getByText('25.0K')).toBeTruthy()
    expect(screen.getByText(/\/ 100K tokens/)).toBeTruthy()
    expect(screen.getByText('系统提示词')).toBeTruthy()
    expect(screen.getByText('技能')).toBeTruthy()
    expect(screen.getByText('工具定义')).toBeTruthy()
    expect(screen.getByText('历史消息')).toBeTruthy()
    expect(screen.queryByText('tdd')).toBeNull()
    expect(screen.queryByText('测试驱动')).toBeNull()
    expect(request).toHaveBeenCalledWith('run.inspect', { sessionId: 's1' })
  })

  it('stops with Esc while running', async () => {
    const { request, open } = setup({ history: RUNNING })
    await open()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(request).toHaveBeenCalledWith('session.abort', { sessionId: 's1' }))
  })

  it('interrupts and sends on Cmd/Ctrl+Enter while running', async () => {
    const { request, open } = setup({ history: RUNNING })
    await open()
    await userEvent.type(input(), '换个方向')
    fireEvent.keyDown(input(), { key: 'Enter', metaKey: true })
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.prompt', {
        sessionId: 's1',
        content: [{ type: 'text', text: '换个方向' }],
        send: 'interrupt',
      }),
    )
  })

  it('keeps plain Enter as steer while running', async () => {
    const { request, open } = setup({ history: RUNNING })
    await open()
    expect(input().placeholder).toMatch(isMacPlatform() ? /⌘Enter/ : /Ctrl\+Enter/)
    await userEvent.type(input(), '补充')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.prompt', {
        sessionId: 's1',
        content: [{ type: 'text', text: '补充' }],
      }),
    )
  })

  it('does not stop on Esc when idle', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(request).not.toHaveBeenCalledWith('session.abort', expect.anything())
  })

  it('toggles plan mode and sends the next turn in plan mode', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    expect(planOn()).toBe(false)
    await userEvent.type(input(), '/plan{Enter}')
    expect(planOn()).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: '切换 Agent：计划' }))
    await userEvent.click(await screen.findByRole('option', { name: /^智能体/ }))
    expect(planOn()).toBe(false)
    await userEvent.type(input(), '/plan{Enter}')
    expect(input().placeholder).toBe('描述要做的事。这一轮只会阅读项目并提出计划')
    await userEvent.type(input(), '先看看{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: [{ type: 'text', text: '先看看' }],
      mode: 'plan',
    })
    // 计划模式消息发出后自动退出计划模式
    expect(planOn()).toBe(false)
  })

  it('runs /plan with args and exits plan mode after sending', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan 直接以计划发送{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: [{ type: 'text', text: '直接以计划发送' }],
      mode: 'plan',
    })
    expect(planOn()).toBe(false)
  })

  it('toggles plan mode with Ctrl+Shift+P and leaves Shift+Tab to focus navigation', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    const pressed = () => String(planOn())
    expect(pressed()).toBe('false')

    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
    expect(pressed()).toBe('false')

    fireEvent.keyDown(document.body, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(pressed()).toBe('true')
    fireEvent.keyDown(document.body, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(pressed()).toBe('false')

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const inside = document.createElement('button')
    dialog.append(inside)
    document.body.append(dialog)
    fireEvent.keyDown(inside, { key: 'P', ctrlKey: true, shiftKey: true })
    dialog.remove()
    expect(pressed()).toBe('false')

    const prevented = new KeyboardEvent('keydown', {
      key: 'P',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
      bubbles: true,
    })
    prevented.preventDefault()
    window.dispatchEvent(prevented)
    expect(pressed()).toBe('false')
  })

  it('keeps the draft and plan mode when the composer remounts', async () => {
    const { store, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '这段还没发出')
    fireEvent.keyDown(document.body, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(planOn()).toBe(true)

    // 打开设置再回来时会话页整体重新挂载，输入框是新的组件实例。
    cleanup()
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    await open()

    expect(input().value).toBe('这段还没发出')
    expect(planOn()).toBe(true)
  })

  it('uses warning and danger context tones and falls back to the model id', async () => {
    const unnamed = [
      {
        ...providers[0]!,
        models: [{ ...providers[0]!.models[0]!, displayName: undefined }],
      },
    ]
    const { emit, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: unnamed }) },
    })
    await open()
    expect(await screen.findByRole('button', { name: '模型：测试供应商 · fake-1' })).toBeTruthy()
    emit(ev(10, 'usage.reported', { model, usage: { inputTokens: 75_000, outputTokens: 0 } }))
    expect(
      await screen.findByRole('button', { name: '上下文已用 75%（75,000 / 100,000 tokens）' }),
    ).toBeTruthy()
    emit(ev(11, 'usage.reported', { model, usage: { inputTokens: 95_000, outputTokens: 0 } }))
    expect(
      await screen.findByRole('button', { name: '上下文已用 95%（95,000 / 100,000 tokens）' }),
    ).toBeTruthy()
  })

  it('opens the slash command panel and filters commands', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/')
    const list = await screen.findByRole('listbox', { name: '输入指令' })
    expect(
      within(list)
        .getAllByRole('option')
        .map((option) => option.id),
    ).toEqual(
      [
        'help',
        'plan',
        'goal',
        'btw',
        'effort',
        'model',
        'agent',
        'permissions',
        'context',
        'status',
        'stop',
        'compact',
        'undo',
        'new',
        'clear',
        'rename',
        'search',
        'files',
        'diff',
        'brief',
        'memory',
        'delegation',
        'settings',
        'mcp',
        'skills',
        'providers',
      ].map((id) => `composer-command-${id}`),
    )
    await userEvent.type(input(), 'mod')
    const options = within(list).getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]?.textContent).toContain('/model')
  })

  it('highlights the command, urls and code behind the draft', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    const draft = '/plan 看 https://a.dev 和 `x`'
    await userEvent.type(input(), draft)
    const layer = document.querySelector('[data-composer-highlight]')
    expect(layer?.textContent).toBe(draft)
    expect(
      [...(layer?.querySelectorAll('[data-token]') ?? [])].map((el) =>
        el.getAttribute('data-token'),
      ),
    ).toEqual(['command', 'url', 'code'])
    expect(input().value).toBe(draft)
  })

  it('runs /plan from the command panel', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan{Enter}')
    expect(planOn()).toBe(true)
    expect(input().value).toBe('')
    expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull()
  })

  it('runs /compact from the command panel', async () => {
    const { request, open } = setup({
      history: HISTORY,
      handlers: { 'session.compact': () => ({ compacted: true }) },
    })
    await open()
    await userEvent.type(input(), '/compact{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.compact', { sessionId: 's1' }),
    )
    expect((await screen.findByText(/已压缩当前会话/)).textContent).toContain('/compact')
    expect(input().value).toBe('')
  })

  it('reports when there is nothing to compact', async () => {
    const { request, open } = setup({
      history: HISTORY,
      handlers: { 'session.compact': () => ({ compacted: false }) },
    })
    await open()
    await userEvent.type(input(), '/compact{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.compact', { sessionId: 's1' }),
    )
    expect((await screen.findByText(/没有可压缩的内容/)).textContent).toContain('/compact')
    expect(input().value).toBe('')
  })

  it('opens the model picker from the command panel', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/model{Enter}')
    const menu = await screen.findByRole('listbox', { name: '下一轮使用的模型' })
    expect(within(menu).getByRole('option', { name: /强/ })).toBeTruthy()
    expect(input().value).toBe('')
  })

  it('sends an unmatched slash draft as a normal message', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '/foo{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.prompt', {
        sessionId: 's1',
        content: [{ type: 'text', text: '/foo' }],
      }),
    )
  })

  it('completes a command with Tab and closes the panel with Escape', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/mo')
    await userEvent.keyboard('{Tab}')
    // 收参数的指令补全时带一个空格，面板随之收起，可以接着写参数。
    expect(input().value).toBe('/model ')
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull())
    await userEvent.clear(input())
    await userEvent.type(input(), '/comp')
    await userEvent.keyboard('{Tab}')
    expect(input().value).toBe('/compact')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull())
    expect(input().value).toBe('/compact')
  })

  it('moves the highlight with arrow keys', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(planOn()).toBe(true)
  })

  it('runs commands with arguments typed after the name', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan 重构输入框{Enter}')
    expect(request).toHaveBeenCalledWith(
      'session.prompt',
      expect.objectContaining({ sessionId: 's1', content: text('重构输入框'), mode: 'plan' }),
    )
    expect(planOn()).toBe(false)

    await userEvent.type(input(), '/model 强{Enter}')
    expect(request).toHaveBeenCalledWith('session.setModel', {
      sessionId: 's1',
      model: { providerId: 'fake', modelId: 'fake-2' },
    })
    expect(await screen.findByText('已切换到 强')).toBeTruthy()

    await userEvent.type(input(), '/model 不存在{Enter}')
    expect(await screen.findByRole('listbox', { name: '下一轮使用的模型' })).toBeTruthy()
    expect(screen.getByText(/没有找到“不存在”/)).toBeTruthy()
    await userEvent.keyboard('{Escape}')
  })

  it('sends a no-argument command followed by text as a normal message', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '/files 在哪{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: text('/files 在哪'),
    })
  })

  it('opens panels, settings and a new chat from commands', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/files{Enter}')
    expect(await screen.findByRole('tab', { name: /文件/, selected: true })).toBeTruthy()

    await userEvent.type(input(), '/settings mcp{Enter}')
    expect(await screen.findByRole('heading', { name: 'MCP 服务' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'MCP 服务' })).toBeNull())

    await userEvent.type(input(), '/settings 权限{Enter}')
    expect(await screen.findByRole('heading', { name: '权限与审批' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    await userEvent.type(input(), '/new{Enter}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: '修复登录' })).toBeNull())
  })

  it('opens the command help from /help', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/help{Enter}')
    const dialog = await screen.findByRole('dialog', { name: '指令与快捷键' })
    expect(within(dialog).getByText('/plan')).toBeTruthy()
    expect(within(dialog).getByText('/memory')).toBeTruthy()
    expect(within(dialog).getByText('Enter')).toBeTruthy()
    // 没有可撤销轮次时 /undo 显示为不可用。
    expect(within(dialog).getByText('没有可以撤销的轮次')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '指令与快捷键' })).toBeNull())
  })

  it('opens the context breakdown from /context', async () => {
    const snapshot = {
      snapshotId: 'snap1',
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      model,
      createdAt: 8,
      tokens: 100,
      systemPrompt: [{ title: 'Base prompt', text: 'base', tokens: 100 }],
      skills: [],
      tools: [],
      history: { messages: 0, tokens: 0, preview: [] },
    }
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
          snapshots: [snapshot],
          settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
        }),
      },
    })
    await open()
    await userEvent.type(input(), '/context{Enter}')
    expect(await screen.findByText('模型报告的占用')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('run.inspect', { sessionId: 's1' })
  })

  it('shows the current model, agent and permission mode from /status', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers, permissionMode: 'auto' }) },
    })
    await open()
    await userEvent.type(input(), '/status{Enter}')
    expect(await screen.findByText(/模型 测试供应商 · 快 · Agent a · 权限 自动/)).toBeTruthy()
    expect(screen.getByText(/上下文 25.0K/)).toBeTruthy()
  })

  it('stops the running reply from /stop', async () => {
    const { request, open } = setup({ history: RUNNING })
    await open()
    await userEvent.type(input(), '/stop{Enter}')
    await waitFor(() => expect(request).toHaveBeenCalledWith('session.abort', { sessionId: 's1' }))
  })

  it('starts a new chat from /clear', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/clear{Enter}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: '修复登录' })).toBeNull())
  })

  it('renames the chat from /rename and keeps the draft without a title', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }), 'session.rename': () => true },
    })
    await open()
    await userEvent.type(input(), '/rename 新的标题{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.rename', {
        sessionId: 's1',
        title: '新的标题',
      }),
    )
    expect(await screen.findByText('已重命名为“新的标题”')).toBeTruthy()

    await userEvent.type(input(), '/rename{Enter}')
    expect(await screen.findByText(/写上新的标题/)).toBeTruthy()
    expect(input().value).toBe('/rename')
  })

  it('opens session search from /search', async () => {
    const { open } = setup({ history: withModel })
    await open()
    await userEvent.type(input(), '/search{Enter}')
    expect(await screen.findByRole('dialog', { name: '搜索对话' })).toBeTruthy()
  })

  it('opens the memory and delegation panels from commands', async () => {
    const { open, store } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'c1', generatedAt: 1, runs: [] },
          snapshots: [],
          settings: { projectPath: '/work', workspacePath: '/work', permissionRules: [] },
        }),
      },
    })
    await open()
    await userEvent.type(input(), '/memory{Enter}')
    expect(await screen.findByRole('tab', { name: /记忆/, selected: true })).toBeTruthy()

    const base = store.getState().views.s1!
    act(() =>
      store.setState({
        views: {
          s1: {
            ...base,
            delegations: [
              {
                childRunId: 'c1',
                parentRunId: 'r1',
                agent: { id: 'builtin.explorer', version: 1 },
                task: '探索目录树',
                workspace: 'shared',
                workspacePath: undefined,
                turnId: undefined,
                createdAt: 1,
                completed: {
                  status: 'completed',
                  summary: '看完了',
                  usage: undefined,
                  changeSetId: undefined,
                  issues: undefined,
                },
              },
            ],
          },
        },
      }),
    )
    await userEvent.type(input(), '/delegation{Enter}')
    expect(await screen.findByRole('tab', { name: /委派/, selected: true })).toBeTruthy()
    // 有委派时自动选中最近一条，而不是空白「还没有选择子 Agent」。
    const panel = screen.getByRole('region', { name: '委派' })
    expect(panel.textContent).toContain('探索目录树')
    expect(panel.textContent).not.toContain('还没有选择子 Agent')
  })

  it('opens settings sections from /mcp, /skills and /providers', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/mcp{Enter}')
    expect(await screen.findByRole('heading', { name: 'MCP 服务' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    await userEvent.type(input(), '/skills{Enter}')
    expect(await screen.findByRole('heading', { name: '技能' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    await userEvent.type(input(), '/providers{Enter}')
    expect(await screen.findByRole('heading', { name: '模型供应商' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())
  })

  // 这个用例连续执行多条指令，全量并行时偶尔超过默认的 5 秒。
  it('switches agent and permission mode from commands', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
      {
        agentId: 'b',
        name: { 'zh-CN': '代码审查员', 'en-US': 'Reviewer' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 2,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    let settings: object = { providers, permissionMode: 'ask' }
    const { request, open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({ agents }),
        'settings.get': () => settings,
        'settings.update': (patch: object) => (settings = { ...settings, ...patch }),
      },
    })
    await open()
    await userEvent.type(input(), '/agent 代码审查员{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.setAgent', {
        sessionId: 's1',
        agent: { id: 'b', version: 2 },
      }),
    )
    expect(await screen.findByText(/已切换到 代码审查员/)).toBeTruthy()

    await userEvent.type(input(), '/agent 不存在{Enter}')
    expect(await screen.findByText(/没有找到 Agent“不存在”/)).toBeTruthy()

    await userEvent.type(input(), '/agent{Enter}')
    expect(await screen.findByRole('option', { name: /更多 Agent/ })).toBeTruthy()
    await userEvent.keyboard('{Escape}')

    await userEvent.type(input(), '/permissions 自动{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('settings.update', { permissionMode: 'auto' }),
    )
    expect(await screen.findByText(/权限模式已改为自动/)).toBeTruthy()

    await userEvent.type(input(), '/permissions 不存在{Enter}')
    expect(await screen.findByText(/没有找到权限模式“不存在”/)).toBeTruthy()

    await userEvent.type(input(), '/permissions{Enter}')
    expect(await screen.findByRole('menu')).toBeTruthy()
    expect(await screen.findByRole('menuitem', { name: /只读/ })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
  }, 15_000)

  it('reports a failed agent or permission switch', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({ agents }),
        'settings.get': () => ({ providers, permissionMode: 'ask' }),
        'session.setAgent': () => {
          throw new Error('switch failed')
        },
        'settings.update': () => {
          throw new Error('update failed')
        },
      },
    })
    await open()
    await userEvent.type(input(), '/agent 编程助手{Enter}')
    expect(await screen.findByText('切换 Agent 失败')).toBeTruthy()

    await userEvent.type(input(), '/permissions 自动{Enter}')
    expect(await screen.findByText('修改权限模式失败')).toBeTruthy()
  })

  it('shows defaults in /status before anything has run', async () => {
    const { open } = setup({
      history: [],
      handlers: { 'settings.get': () => ({ providers, permissionMode: 'ask' }) },
    })
    await open()
    await userEvent.type(input(), '/status{Enter}')
    expect(
      await screen.findByText('模型 未配置模型 · Agent 智能体 · 权限 询问 · 上下文 尚无用量'),
    ).toBeTruthy()
  })

  it('opens the general settings from /settings without a section', async () => {
    const { open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'settings.shell': () => ({ detected: 'bash', options: ['auto', 'bash'] }),
      },
    })
    await open()
    await userEvent.type(input(), '/settings{Enter}')
    expect(await screen.findByRole('heading', { name: '通用与外观', level: 2 })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    // 未知分类也退回通用设置，而不是停在一个空页面上。
    await userEvent.type(input(), '/settings 不存在{Enter}')
    expect(await screen.findByRole('heading', { name: '通用与外观', level: 2 })).toBeTruthy()
  })

  it('offers a retry when the context snapshot cannot be read', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => {
          throw new Error('inspect failed')
        },
      },
    })
    await open()
    await userEvent.type(input(), '/context{Enter}')
    const retry = await screen.findByRole('button', { name: '重试' })
    await userEvent.click(retry)
    await waitFor(() =>
      expect(request.mock.calls.filter(([method]) => method === 'run.inspect')).toHaveLength(2),
    )
  })

  it('greys out commands that cannot run now and keeps the draft', async () => {
    const { open } = setup({ history: RUNNING })
    await open()
    await userEvent.type(input(), '/')
    const list = await screen.findByRole('listbox', { name: '输入指令' })
    const compact = within(list).getByRole('option', { name: /\/compact/ })
    expect(compact.getAttribute('aria-disabled')).toBe('true')
    expect(compact.textContent).toContain('运行中不可用')
    expect(
      within(list)
        .getByRole('option', { name: /\/undo/ })
        .getAttribute('aria-disabled'),
    ).toBe('true')
    expect(
      within(list)
        .getByRole('option', { name: /\/files/ })
        .getAttribute('aria-disabled'),
    ).toBe('false')
    await userEvent.type(input(), 'compact{Enter}')
    expect(input().value).toBe('/compact')
    expect(
      await screen.findByText('运行中不可用', { selector: '[role="status"] *, [role="status"]' }),
    ).toBeTruthy()
  })

  it('keeps an unmatched command draft and focuses the composer from its background', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/zzz')
    await userEvent.keyboard('{ArrowDown}{ArrowUp}{Tab}')
    expect(input().value).toBe('/zzz')

    await userEvent.clear(input())
    await userEvent.type(input(), '/p')
    await userEvent.keyboard('{ArrowUp}')
    const form = document.querySelector('form')
    expect(form).toBeTruthy()
    fireEvent.click(form!)
    expect(document.activeElement).toBe(input())
  })

  it('does not open the model picker when no model is available', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: [] }) },
    })
    await open()
    await userEvent.type(input(), '/model{Enter}')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('runs the highlighted command from the send button', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan')
    await userEvent.click(sendButton())
    expect(planOn()).toBe(true)
    expect(request).not.toHaveBeenCalledWith('session.prompt', expect.anything())
  })

  it('reopens the panel after the draft leaves the slash form', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/pl')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull()
    await userEvent.clear(input())
    await userEvent.type(input(), '/')
    expect(await screen.findByRole('listbox', { name: '输入指令' })).toBeTruthy()
  })

  it('does not run or send on Enter while composing', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '/plan')
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    expect(input().value).toBe('/plan')
    expect(request).not.toHaveBeenCalledWith('session.prompt', expect.anything())
    expect(request).not.toHaveBeenCalledWith('session.compact', expect.anything())
  })
})
