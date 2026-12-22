// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import { createI18n } from '@cairn/i18n'
import { RpcError, type EventEnvelope, type PendingApproval } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { ApprovalList } from './ApprovalCard.js'
import { App } from './App.js'
import { createSessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

afterEach(cleanup)

type Listener = (data: { sessionId: string }) => void

const approval = (approvalId: string, extra: Partial<PendingApproval> = {}): PendingApproval => ({
  approvalId,
  toolCallId: `call-${approvalId}`,
  runId: 'r1',
  agent: { id: 'builtin.coder', version: 1 },
  tool: { name: 'run_command', category: 'execute', trust: 'builtin' },
  input: { command: 'npm test' },
  targets: { command: 'npm test' },
  kind: 'tool',
  preview: { summary: 'Run npm test', command: 'npm test' },
  reasonCode: 'permission.category_default',
  matchedRuleIds: [],
  ...extra,
})

const created = {
  v: 1,
  sessionId: 's1',
  runId: 'r1',
  ts: 1,
  seq: 1,
  type: 'session.created',
  payload: { projectId: 'p1', projectPath: '/work', workspacePath: '/work', title: '审批' },
} as EventEnvelope

function setup(initial: PendingApproval[], resolve?: (params: unknown) => unknown) {
  let pending = initial
  const listeners = new Set<Listener>()
  const request = vi.fn(async (method: string, params: unknown) => {
    switch (method) {
      case 'session.list':
        return {
          sessions: [
            {
              sessionId: 's1',
              title: '审批',
              projectPath: '/work',
              status: 'waiting_approval',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        }
      case 'session.subscribe':
        return { events: [created], lastSeq: 1 }
      case 'approval.pending':
        return { approvals: pending }
      case 'approval.resolve': {
        const result = resolve ? resolve(params) : {}
        const { approvalId } = params as { approvalId: string }
        pending = pending.filter((a) => a.approvalId !== approvalId)
        return result
      }
      default:
        return {}
    }
  })
  const api = {
    ready: () => Promise.resolve(),
    request,
    on: (name: string, listener: Listener) => {
      if (name !== 'approval.changed') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as MainApi
  const store = createSessionStore(api)
  render(<App i18n={createI18n('zh-CN')} store={store} />)
  const open = async () => {
    const [item] = await screen.findAllByRole('listitem')
    await userEvent.click(within(item!).getAllByRole('button')[0]!)
  }
  const notify = (sessionId: string) => act(() => listeners.forEach((l) => l({ sessionId })))
  const setPending = (next: PendingApproval[]) => (pending = next)
  return { request, store, open, notify, setPending }
}

const card = (name: string) => screen.getByRole('article', { name })

const option = (article: HTMLElement, name: RegExp) => within(article).getByRole('button', { name })

describe('ApprovalList', () => {
  it('asks a question with the command, the reason and three numbered options', async () => {
    const { request, open } = setup([approval('a1')])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：run_command' })
    expect(within(article).getByRole('heading', { name: '要运行这条命令吗？' })).toBeTruthy()
    expect(within(article).getByText('原因: 这类操作默认需要审批')).toBeTruthy()
    expect(within(article).getByText('npm test')).toBeTruthy()
    expect(
      within(within(article).getByRole('list', { name: '选项' }))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      '1运行一次Enter',
      '2运行，并且以后同类命令不再询问仅此项目',
      '3不运行，告诉 Agent 换个做法Esc',
    ])
    await userEvent.click(option(article, /以后同类命令不再询问/))
    expect(request).toHaveBeenCalledWith('approval.resolve', {
      sessionId: 's1',
      approvalId: 'a1',
      decision: 'allow_project',
    })
    await waitFor(() => expect(screen.queryByRole('article')).toBeNull())
  })

  it('hides the always-allow option for third-party tools (P0-3)', async () => {
    const { open } = setup([
      approval('a1', { tool: { name: 'mcp_echo', category: 'read', trust: 'third-party' } }),
    ])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：mcp_echo' })
    const options = within(within(article).getByRole('list', { name: '选项' }))
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(options).toEqual(['1运行一次Enter', '3不运行，告诉 Agent 换个做法Esc'])
  })

  it('shows a readable summary for delegate approvals instead of raw JSON', async () => {
    const { open, store } = setup([
      approval('a1', {
        tool: { name: 'delegate', category: 'delegate', trust: 'builtin' },
        input: {
          agent: 'builtin.tester',
          task: '为 divide 补全测试并运行验证',
          brief: {
            goal: '补零除测试',
            deliverable: '通过的测试结果',
            context: 'workspace is /workspace/demo',
          },
        },
        preview: undefined,
      }),
    ])
    await open()
    act(() => {
      store.setState({
        agents: [
          {
            agentId: 'builtin.tester',
            version: 1,
            source: 'builtin',
            status: 'published',
            archived: false,
            name: { 'zh-CN': '测试补全员', 'en-US': 'Tester' },
            description: { 'zh-CN': '测试', 'en-US': 'Test' },
            icon: 'bug',
            color: 'agent-red',
            hasDraft: false,
            modelMode: 'inherit',
            updatedAt: 1,
          },
        ],
      })
    })
    const article = await screen.findByRole('article', { name: '需要审批：delegate' })
    expect(within(article).getByTestId('delegate-approval-agent').textContent).toBe('测试补全员')
    expect(within(article).getByText('为 divide 补全测试并运行验证')).toBeTruthy()
    expect(within(article).getByText('补零除测试')).toBeTruthy()
    expect(within(article).getByText('查看原始参数')).toBeTruthy()
  })

  it('falls back to localized default coder name and later brief fields', async () => {
    const { open } = setup([
      approval('a1', {
        tool: { name: 'delegate', category: 'delegate', trust: 'builtin' },
        input: {
          agent: 'builtin.coder',
          task: '实现功能',
          brief: { goal: '  ', context: '', deliverable: '提交可运行的补丁' },
        },
        preview: undefined,
      }),
      approval('a2', {
        tool: { name: 'delegate', category: 'delegate', trust: 'builtin' },
        input: {
          agent: 'user.custom',
          brief: { context: '只有上下文说明' },
        },
        preview: undefined,
      }),
      approval('a3', {
        tool: { name: 'delegate', category: 'delegate', trust: 'builtin' },
        input: 'not-an-object',
        preview: undefined,
      }),
    ])
    await open()
    const cards = await screen.findAllByRole('article', { name: '需要审批：delegate' })
    expect(cards).toHaveLength(3)
    expect(within(cards[0]!).getByTestId('delegate-approval-agent').textContent).toBe('智能体')
    expect(within(cards[0]!).getByText('提交可运行的补丁')).toBeTruthy()
    expect(within(cards[1]!).getByTestId('delegate-approval-agent').textContent).toBe('user.custom')
    expect(within(cards[1]!).getByText('只有上下文说明')).toBeTruthy()
    expect(within(cards[2]!).getByTestId('delegate-approval-body')).toBeTruthy()
    expect(within(cards[2]!).queryByTestId('delegate-approval-agent')).toBeNull()
  })

  it('denies with feedback; shows diffs, paths, inputs and unknown reasons', async () => {
    const { request, open } = setup([
      approval('a1', {
        tool: { name: 'write_file', category: 'write', trust: 'builtin' },
        preview: { summary: 'Write a.ts', diff: '+hello' },
        reasonCode: 'permission.sensitive_path',
      }),
      approval('a2', {
        tool: { name: 'mcp_tool', category: 'network', trust: 'third-party' },
        input: { url: 'https://example.com' },
        preview: undefined,
        reasonCode: 'something.new',
      }),
      approval('a3', {
        tool: { name: 'edit_file', category: 'write', trust: 'builtin' },
        targets: { paths: ['src/a.ts', 'src/b.ts'] },
        preview: undefined,
      }),
    ])
    await open()
    await screen.findAllByRole('article')
    const write = card('需要审批：write_file')
    expect(within(write).getByRole('heading', { name: '要修改这些文件吗？' })).toBeTruthy()
    expect(within(write).getByText('+hello')).toBeTruthy()
    expect(within(write).getByText('Write a.ts')).toBeTruthy()
    expect(within(write).getByText(/涉及敏感文件/)).toBeTruthy()
    expect(option(write, /^允许一次$/)).toBeTruthy()
    const other = card('需要审批：mcp_tool')
    expect(within(other).getByRole('heading', { name: '要执行这个操作吗？' })).toBeTruthy()
    expect(within(other).getByText(/https:\/\/example.com/)).toBeTruthy()
    expect(within(other).getByText('原因: 需要审批')).toBeTruthy()
    const edit = card('需要审批：edit_file')
    expect(within(edit).getByText('src/b.ts')).toBeTruthy()

    await userEvent.click(option(write, /不允许，告诉 Agent/))
    const field = within(write).getByLabelText('告诉 Agent 怎么做（可选）')
    expect(document.activeElement).toBe(field)
    await userEvent.type(field, '  改用 b.ts  ')
    await userEvent.click(within(write).getByRole('button', { name: '提交' }))
    expect(request).toHaveBeenCalledWith('approval.resolve', {
      sessionId: 's1',
      approvalId: 'a1',
      decision: 'deny',
      feedback: '改用 b.ts',
    })
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2))
  })

  it('offers only continue or deny when no checkpoint could be created', async () => {
    const { open } = setup([
      approval('a1', {
        kind: 'no_checkpoint',
        preview: undefined,
        reasonCode: 'checkpoint.failed',
      }),
    ])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：run_command' })
    expect(
      within(article).getByRole('heading', { name: '无法创建检查点，仍要继续吗？' }),
    ).toBeTruthy()
    expect(
      within(within(article).getByRole('list', { name: '选项' }))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['1不带检查点继续一次Enter', '3不继续，告诉 Agent 换个做法Esc'])
    // 没有“以后不再询问”，数字键 2 不起作用
    await userEvent.keyboard('2')
    expect(screen.getByRole('article')).toBeTruthy()
  })

  it('keeps the card and shows the error when resolving fails', async () => {
    const { open, store } = setup([approval('a1')], () => {
      throw new RpcError('approval.not_found')
    })
    await open()
    const article = await screen.findByRole('article')
    await userEvent.click(option(article, /^运行一次$/))
    await waitFor(() => expect(store.getState().error).toEqual({ code: 'approval.not_found' }))
    expect(screen.getByRole('article')).toBeTruthy()
  })

  it('shows the sandbox context and hides “always allow” when it is not overridable', async () => {
    const { request, open } = setup([
      approval('a1', {
        sandbox: {
          profile: 'danger-full-access',
          network: 'none',
          mechanism: 'none',
          enforced: false,
          networkIsolated: false,
          reason: 'sandbox.full_access',
        },
        overridable: false,
      }),
    ])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：run_command' })
    const panel = within(article).getByTestId('approval-sandbox')
    expect(within(panel).getByTestId('sandbox-badge').textContent).toBe(
      '未沙箱化：这条命令不使用沙箱',
    )
    expect(within(panel).getByText(/这条命令将在命令沙箱之外运行/)).toBeTruthy()
    expect(
      within(within(article).getByRole('list', { name: '选项' }))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['1运行一次Enter', '3不运行，告诉 Agent 换个做法Esc'])

    // 不可覆盖时数字键 2 不能保存“始终允许”的规则
    await userEvent.keyboard('2')
    expect(screen.getByRole('article')).toBeTruthy()
    expect(request).not.toHaveBeenCalledWith(
      'approval.resolve',
      expect.objectContaining({ decision: 'allow_project' }),
    )

    await userEvent.click(option(article, /^运行一次$/))
    expect(request).toHaveBeenCalledWith('approval.resolve', {
      sessionId: 's1',
      approvalId: 'a1',
      decision: 'allow_once',
    })
  })

  describe('keyboard', () => {
    const decided = (
      request: ReturnType<typeof setup>['request'],
      approvalId: string,
      decision: string,
      feedback?: string,
    ) =>
      expect(request).toHaveBeenCalledWith('approval.resolve', {
        sessionId: 's1',
        approvalId,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
      })

    it('chooses with 1, Enter and 2, oldest card first', async () => {
      const { request, open } = setup([approval('a1'), approval('a2'), approval('a3')])
      await open()
      await screen.findAllByRole('article')
      await userEvent.keyboard('1')
      decided(request, 'a1', 'allow_once')
      await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2))
      // 点开会话后焦点还留在会话列表按钮上；先移走焦点，Enter 才是审批快捷键。
      ;(document.activeElement as HTMLElement | null)?.blur()
      await userEvent.keyboard('{Enter}')
      decided(request, 'a2', 'allow_once')
      await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1))
      await userEvent.keyboard('2')
      decided(request, 'a3', 'allow_project')
      await waitFor(() => expect(screen.queryByRole('article')).toBeNull())
    })

    it('denies with Esc, or with 3 and feedback submitted by Enter', async () => {
      const { request, open } = setup([approval('a1'), approval('a2')])
      await open()
      await screen.findAllByRole('article')
      await userEvent.keyboard('{Escape}')
      decided(request, 'a1', 'deny')
      await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1))
      await userEvent.keyboard('3')
      const field = screen.getByLabelText('告诉 Agent 怎么做（可选）')
      expect(document.activeElement).toBe(field)
      // 在说明框里打数字不会选择选项
      await userEvent.type(field, '用 2 个空格{Enter}')
      decided(request, 'a2', 'deny', '用 2 个空格')
    })

    it('ignores keys while typing elsewhere or when a dialog is open', async () => {
      const { request, open } = setup([approval('a1')])
      await open()
      await screen.findByRole('article')
      const input = screen.getByLabelText('输入消息')
      await userEvent.type(input, 'x1{Enter}')
      expect(request).not.toHaveBeenCalledWith('approval.resolve', expect.anything())
      await userEvent.clear(input)
      await userEvent.keyboard('{Control>}1{/Control}')
      expect(request).not.toHaveBeenCalledWith('approval.resolve', expect.anything())
      // 空的输入框里敲下的第一个字符也不能触发审批（⌘F 搜索框、刚清空的消息框）。
      await userEvent.click(input)
      await userEvent.keyboard('2')
      await userEvent.keyboard('{Escape}')
      expect(request).not.toHaveBeenCalledWith('approval.resolve', expect.anything())
      ;(input as HTMLInputElement).blur()
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      document.body.append(dialog)
      await userEvent.keyboard('1')
      dialog.remove()
      expect(request).not.toHaveBeenCalledWith('approval.resolve', expect.anything())
    })

    it('leaves Enter to the focused control instead of allowing once', async () => {
      const { request, open } = setup([approval('a1')])
      await open()
      const article = await screen.findByRole('article')

      // 焦点在卡片外的按钮上：Enter 激活那个按钮，不能顺手批准审批。
      const elsewhere = document.createElement('button')
      const clicked = vi.fn()
      elsewhere.addEventListener('click', clicked)
      document.body.append(elsewhere)
      elsewhere.focus()
      await userEvent.keyboard('{Enter}')
      expect(clicked).toHaveBeenCalledTimes(1)
      expect(request).not.toHaveBeenCalledWith('approval.resolve', expect.anything())
      elsewhere.remove()

      // 焦点在“不运行”选项上：Enter 打开拒绝说明，而不是“允许一次”。
      option(article, /不运行，告诉 Agent 换个做法/).focus()
      await userEvent.keyboard('{Enter}')
      expect(await screen.findByLabelText('告诉 Agent 怎么做（可选）')).toBeTruthy()
      expect(request).not.toHaveBeenCalledWith('approval.resolve', expect.anything())
    })
  })

  it('shows schedule-specific approval copy for schedule_create', async () => {
    const { open } = setup([
      approval('sched', {
        tool: { name: 'schedule_create', category: 'write', trust: 'builtin' },
        input: {
          title: '晨间摘要',
          prompt: 'go',
          spec: { kind: 'cron', expression: '0 9 * * 1-5' },
          projectPath: '/work/proj',
          permissionMode: 'full-access',
        },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：schedule_create' })
    expect(within(article).getByRole('heading', { level: 3 }).textContent).toContain(
      '要创建这个定时任务吗？',
    )
    expect(within(article).getByText(/创建或修改定时任务默认需要审批/)).toBeTruthy()
    expect(screen.getByTestId('schedule-approval-body')).toBeTruthy()
    expect(screen.getByTestId('schedule-approval-permission').textContent).toContain('完全访问')
  })

  it('omits permission row for unknown permissionMode values', async () => {
    const { open } = setup([
      approval('sched-bad-mode', {
        tool: { name: 'schedule_create', category: 'write', trust: 'builtin' },
        input: {
          title: 'X',
          prompt: 'p',
          spec: { kind: 'cron', expression: '0 9 * * *' },
          permissionMode: 'yolo',
        },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    expect(screen.queryByTestId('schedule-approval-permission')).toBeNull()
  })

  it('shows auto permission mode on schedule approval', async () => {
    const { open } = setup([
      approval('sched-auto', {
        tool: { name: 'schedule_create', category: 'write', trust: 'builtin' },
        input: {
          title: 'Auto',
          prompt: 'go',
          spec: { kind: 'cron', expression: '0 9 * * *' },
          permissionMode: 'auto',
        },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    expect(screen.getByTestId('schedule-approval-permission').textContent).toContain('自动')
  })

  it('shows read-only permission without full-access emphasis', async () => {
    const { open } = setup([
      approval('sched-ro', {
        tool: { name: 'schedule_create', category: 'write', trust: 'builtin' },
        input: {
          title: 'RO',
          prompt: 'go',
          spec: { kind: 'cron', expression: '0 9 * * *' },
          permissionMode: 'read-only',
        },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    const mode = screen.getByTestId('schedule-approval-permission')
    expect(mode.textContent).toContain('只读')
    expect(mode.className).not.toContain('text-danger')
  })

  it('falls back to JSON when schedule spec is null', async () => {
    const { open } = setup([
      approval('sched-null-spec', {
        tool: { name: 'schedule_create', category: 'write', trust: 'builtin' },
        input: { title: 'T', prompt: 'p', spec: null, permissionMode: 'read-only' },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    expect(screen.getByTestId('schedule-approval-body').textContent).toContain('null')
  })

  it('falls back to JSON for unparseable schedule spec in approval', async () => {
    const { open } = setup([
      approval('sched-bad', {
        tool: { name: 'schedule_update', category: 'write', trust: 'builtin' },
        input: {
          title: 'U',
          prompt: 'go',
          spec: { kind: 'cron', expression: 42 },
          projectPath: '/work',
          permissionMode: 'read-only',
        },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    expect(screen.getByTestId('schedule-approval-body').textContent).toContain('42')
  })

  it('shows schedule create approval for one-time spec', async () => {
    const { open } = setup([
      approval('sched-once', {
        tool: { name: 'schedule_create', category: 'write', trust: 'builtin' },
        input: {
          title: 'Once',
          prompt: 'go',
          spec: { kind: 'once', at: 1_735_689_600_000 },
          projectPath: '/work/proj',
          permissionMode: 'auto',
        },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    expect(screen.getByTestId('schedule-approval-body').textContent).toMatch(/once|2025|2026/i)
  })

  it('asks update-specific schedule approval title', async () => {
    const { open } = setup([
      approval('sched-up', {
        tool: { name: 'schedule_update', category: 'write', trust: 'builtin' },
        input: {
          taskId: 't1',
          title: 'U',
          prompt: 'go',
          spec: { kind: 'cron', expression: '0 9 * * 1-5' },
          projectPath: '/work',
          permissionMode: 'auto',
        },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    expect(
      within(screen.getByRole('article', { name: '需要审批：schedule_update' })).getByRole(
        'heading',
        { level: 3 },
      ).textContent,
    ).toContain('更新')
  })

  it('shows enable state when schedule_set_enabled sets enabled true', async () => {
    const { open } = setup([
      approval('sched-en', {
        tool: { name: 'schedule_set_enabled', category: 'write', trust: 'builtin' },
        input: { taskId: 'task-2', enabled: true },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    const body = screen.getByTestId('schedule-approval-body')
    const enabledField = within(body).getAllByText('启用')
    expect(enabledField.length).toBeGreaterThanOrEqual(2)
  })

  it('shows schedule set_enabled approval', async () => {
    const { open } = setup([
      approval('sched-off', {
        tool: { name: 'schedule_set_enabled', category: 'write', trust: 'builtin' },
        input: { taskId: 'task-1', enabled: false },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：schedule_set_enabled' })
    expect(within(article).getByRole('heading', { level: 3 }).textContent).toContain('启用状态')
    expect(within(article).getByText('停用')).toBeTruthy()
  })

  it('shows schedule remove approval without spec block', async () => {
    const { open } = setup([
      approval('sched-remove', {
        tool: { name: 'schedule_remove', category: 'write', trust: 'builtin' },
        input: { taskId: 'task-99' },
        preview: undefined,
        targets: {},
      }),
    ])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：schedule_remove' })
    expect(within(article).getByRole('heading', { level: 3 }).textContent).toContain(
      '要删除这个定时任务吗？',
    )
    expect(within(article).getByText('task-99')).toBeTruthy()
  })

  it('reloads pending approvals when the active session is notified', async () => {
    const { open, notify, setPending } = setup([])
    await open()
    expect(await screen.findByRole('heading', { level: 2, name: '审批' })).toBeTruthy()
    expect(screen.queryByRole('article')).toBeNull()
    setPending([approval('a1')])
    notify('other')
    await Promise.resolve()
    expect(screen.queryByRole('article')).toBeNull()
    notify('s1')
    expect(await screen.findByRole('article')).toBeTruthy()
  })

  it('renders classifier notes and summaries for approvals with undefined input', async () => {
    const { open } = setup([
      approval('a1', {
        input: undefined,
        preview: { summary: '仅摘要预览' },
        classifierNote: { riskLevel: 'medium', reason: '不确定，请人工确认' },
      }),
    ])
    await open()
    const article = await screen.findByRole('article', { name: '需要审批：run_command' })
    expect(within(article).getByTestId('approval-classifier-note').textContent).toContain(
      '不确定，请人工确认',
    )
    expect(within(article).getByText('仅摘要预览')).toBeTruthy()
  })

  it('renders nothing when the active session or approvals are missing', () => {
    const store = createStore(() => ({
      activeSessionId: undefined as string | undefined,
      approvals: {} as Record<string, PendingApproval[]>,
    }))
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store as never}>
          <ApprovalList />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(container.querySelector('section')).toBeNull()
    act(() => {
      store.setState({ activeSessionId: 's1' })
    })
    expect(container.querySelector('section')).toBeNull()
  })
})
