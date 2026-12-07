// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { MemoryEntry } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { MemoryEntryCard } from './MemoryEntryCard.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const entry: MemoryEntry = {
  memoryId: 'm1',
  scope: 'project',
  projectId: 'p1',
  content: '提交信息用中文',
  status: 'active',
  sourceRunId: 'r1',
  sourceAgentId: 'builtin.coder',
  importance: 0.5,
  pinned: false,
  useCount: 0,
  source: 'remember',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}

const makeStore = (
  updateMemory = vi.fn(async () => true),
  deleteMemory = vi.fn(async () => true),
  pinMemory = vi.fn(async () => true),
  respondMemory = vi.fn(async () => true),
  agents: unknown[] | undefined = undefined,
) =>
  createStore<Record<string, unknown>>(() => ({
    updateMemory,
    deleteMemory,
    pinMemory,
    respondMemory,
    ...(agents === undefined ? {} : { agents }),
  })) as unknown as SessionStore

const wrap = (ui: ReactNode, store = makeStore()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
    </I18nextProvider>,
  )

afterEach(cleanup)

describe('MemoryEntryCard（M7-04）', () => {
  it('显示正文、状态与来源', () => {
    wrap(<MemoryEntryCard entry={entry} />)
    expect(screen.getByText('提交信息用中文')).toBeTruthy()
    expect(screen.getByText('已生效')).toBeTruthy()
    expect(screen.getByText(/编程助手/)).toBeTruthy()
    expect(screen.queryByText(/builtin\.coder/)).toBeNull()
  })

  it('待确认的条目显示对应状态', () => {
    wrap(<MemoryEntryCard entry={{ ...entry, status: 'proposed' }} />)
    expect(screen.getByText('待确认')).toBeTruthy()
  })

  it('待确认的条目可以在管理界面接受或拒绝', async () => {
    const respondMemory = vi.fn(async () => true)
    const onChanged = vi.fn()
    const user = userEvent.setup()
    wrap(
      <MemoryEntryCard entry={{ ...entry, status: 'proposed' }} onChanged={onChanged} />,
      makeStore(undefined, undefined, undefined, respondMemory),
    )
    await user.click(screen.getByRole('button', { name: '记住' }))
    expect(respondMemory).toHaveBeenCalledWith('m1', 'accept', undefined)
    expect(onChanged).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '忽略' }))
    expect(respondMemory).toHaveBeenCalledWith('m1', 'reject', undefined)
  })

  it('响应失败时保留条目并提示重试', async () => {
    const respondMemory = vi.fn(async () => false)
    const onChanged = vi.fn()
    const user = userEvent.setup()
    wrap(
      <MemoryEntryCard entry={{ ...entry, status: 'proposed' }} onChanged={onChanged} />,
      makeStore(undefined, undefined, undefined, respondMemory),
    )
    await user.click(screen.getByRole('button', { name: '记住' }))
    expect(await screen.findByText('没能更新这条记忆，请重试。')).toBeTruthy()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('显示自定义 Agent 来源的本地化名称', () => {
    const agents = [
      {
        agentId: 'custom.helper',
        name: { 'zh-CN': '自定义助手', 'en-US': 'Helper' },
        description: {},
        version: 1,
        status: 'published',
        source: 'user',
        archived: false,
        hasDraft: false,
        modelMode: 'inherit',
        icon: 'bot',
        color: 'agent-blue',
        updatedAt: 1,
      },
    ]
    wrap(
      <MemoryEntryCard entry={{ ...entry, sourceAgentId: 'custom.helper' }} />,
      makeStore(undefined, undefined, undefined, undefined, agents),
    )
    expect(screen.getByText(/自定义助手/)).toBeTruthy()
    expect(screen.queryByText(/custom\.helper/)).toBeNull()
  })

  it('没有 Agent 来源时按来源类型显示', () => {
    const cases: [MemoryEntry['source'], string][] = [
      ['user', '用户'],
      ['extract', '自动提取'],
      ['compaction_extract', '自动提取'],
      ['remember', '来源未知'],
    ]
    for (const [source, label] of cases) {
      const view = wrap(<MemoryEntryCard entry={{ ...entry, sourceAgentId: undefined, source }} />)
      expect(screen.getByText(label)).toBeTruthy()
      view.unmount()
    }
  })

  it('长内容默认折叠，可展开与收起', async () => {
    wrap(<MemoryEntryCard entry={{ ...entry, content: `开头 ${'很长的内容'.repeat(60)}` }} />)
    const toggle = screen.getByRole('button', { name: '展开' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    expect(screen.getByRole('button', { name: '收起' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('设置页可以编辑并保存', async () => {
    const updateMemory = vi.fn(async () => true)
    const onChanged = vi.fn()
    const user = userEvent.setup()
    wrap(<MemoryEntryCard entry={entry} editable onChanged={onChanged} />, makeStore(updateMemory))
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const textarea = screen.getByRole('textbox', { name: '编辑' })
    await user.clear(textarea)
    await user.type(textarea, '新的约定')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMemory).toHaveBeenCalledWith('m1', '新的约定'))
    expect(onChanged).toHaveBeenCalled()
    expect(screen.getByText('已保存')).toBeTruthy()
  })

  it('没有改动时直接退出编辑，不调用接口', async () => {
    const updateMemory = vi.fn(async () => true)
    const user = userEvent.setup()
    wrap(<MemoryEntryCard entry={entry} editable />, makeStore(updateMemory))
    await user.click(screen.getByRole('button', { name: '编辑' }))
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(updateMemory).not.toHaveBeenCalled()
  })

  it('可以钉选与取消钉选（M10-01）', async () => {
    const pinMemory = vi.fn(async () => true)
    const onChanged = vi.fn()
    const user = userEvent.setup()
    wrap(
      <MemoryEntryCard entry={entry} onChanged={onChanged} />,
      makeStore(undefined, undefined, pinMemory),
    )
    await user.click(screen.getByRole('button', { name: '钉选' }))
    await waitFor(() => expect(pinMemory).toHaveBeenCalledWith('m1', true))
    expect(onChanged).toHaveBeenCalled()
    expect(screen.getByText('已钉选，裁剪时优先保留')).toBeTruthy()
  })

  it('已钉选的条目显示标记，可按取消钉选', async () => {
    const pinMemory = vi.fn(async () => true)
    wrap(
      <MemoryEntryCard entry={{ ...entry, pinned: true }} />,
      makeStore(undefined, undefined, pinMemory),
    )
    expect(screen.getByText('已钉选')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '取消钉选' }))
    await waitFor(() => expect(pinMemory).toHaveBeenCalledWith('m1', false))
  })

  it('钉选失败时不提示成功也不刷新', async () => {
    const pinMemory = vi.fn(async () => false)
    const onChanged = vi.fn()
    wrap(
      <MemoryEntryCard entry={entry} onChanged={onChanged} />,
      makeStore(undefined, undefined, pinMemory),
    )
    await userEvent.click(screen.getByRole('button', { name: '钉选' }))
    await waitFor(() => expect(pinMemory).toHaveBeenCalledWith('m1', true))
    expect(onChanged).not.toHaveBeenCalled()
    expect(screen.queryByText('已钉选，裁剪时优先保留')).toBeNull()
  })

  it('保存失败时不提示成功也不刷新', async () => {
    const updateMemory = vi.fn(async () => false)
    const onChanged = vi.fn()
    const user = userEvent.setup()
    wrap(<MemoryEntryCard entry={entry} editable onChanged={onChanged} />, makeStore(updateMemory))
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const textarea = screen.getByRole('textbox', { name: '编辑' })
    await user.clear(textarea)
    await user.type(textarea, '新的约定')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMemory).toHaveBeenCalled())
    expect(onChanged).not.toHaveBeenCalled()
    expect(screen.queryByText('已保存')).toBeNull()
  })

  it('删除失败时不提示已删除', async () => {
    const deleteMemory = vi.fn(async () => false)
    const onChanged = vi.fn()
    const user = userEvent.setup()
    wrap(
      <MemoryEntryCard entry={entry} sessionId="s1" onChanged={onChanged} />,
      makeStore(undefined, deleteMemory),
    )
    await user.click(screen.getByRole('button', { name: '删除' }))
    await user.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => expect(deleteMemory).toHaveBeenCalled())
    expect(onChanged).not.toHaveBeenCalled()
    expect(screen.queryByText('已删除')).toBeNull()
  })

  it('项目记忆给出 AGENTS.md 建议，只复制不写文件（M10 收尾）', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    wrap(<MemoryEntryCard entry={entry} />)
    await user.click(screen.getByRole('button', { name: '建议写入 AGENTS.md' }))
    expect(writeText).toHaveBeenCalledWith('- 提交信息用中文')
    expect(await screen.findByText(/已复制为 AGENTS\.md 条目/)).toBeTruthy()
  })

  it('剪贴板不可用时给出提示；非项目或待确认条目不显示建议', async () => {
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn(async () => {
          throw new Error('denied')
        }),
      },
      configurable: true,
    })
    wrap(<MemoryEntryCard entry={entry} />)
    await user.click(screen.getByRole('button', { name: '建议写入 AGENTS.md' }))
    expect(await screen.findByText('无法访问剪贴板。')).toBeTruthy()

    cleanup()
    wrap(<MemoryEntryCard entry={{ ...entry, scope: 'global', projectId: undefined }} />)
    expect(screen.queryByRole('button', { name: '建议写入 AGENTS.md' })).toBeNull()

    cleanup()
    wrap(<MemoryEntryCard entry={{ ...entry, status: 'proposed' }} />)
    expect(screen.queryByRole('button', { name: '建议写入 AGENTS.md' })).toBeNull()
  })

  it('删除前确认，并把会话 id 一起交给 store', async () => {
    const deleteMemory = vi.fn(async () => true)
    const onChanged = vi.fn()
    const user = userEvent.setup()
    wrap(
      <MemoryEntryCard entry={entry} sessionId="s1" onChanged={onChanged} />,
      makeStore(undefined, deleteMemory),
    )
    await user.click(screen.getByRole('button', { name: '删除' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith('m1', 's1'))
    expect(onChanged).toHaveBeenCalled()
  })

  it('取消删除时不调用接口', async () => {
    const deleteMemory = vi.fn(async () => true)
    const user = userEvent.setup()
    wrap(<MemoryEntryCard entry={entry} />, makeStore(undefined, deleteMemory))
    await user.click(screen.getByRole('button', { name: '删除' }))
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(deleteMemory).not.toHaveBeenCalled()
  })
})
