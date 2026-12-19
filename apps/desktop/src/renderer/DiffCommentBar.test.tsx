// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { DiffCommentBar } from './DiffCommentBar.js'
import { createDiffCommentsStore } from './diff-comments-store.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'

const i18n = createI18n('zh-CN')
const wrap = (ui: ReactNode) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function seedStore() {
  const store = createDiffCommentsStore()
  store.getState().addComment({
    sessionId: 's1',
    path: 'src/b.ts',
    source: 'session-change',
    side: 'new',
    startLine: 10,
    endLine: 12,
    codeSnippet: 'const b = 2',
    body: '拆出辅助函数',
  })
  store.getState().addComment({
    sessionId: 's1',
    path: 'src/a.ts',
    source: 'session-change',
    side: 'old',
    startLine: 4,
    endLine: 4,
    codeSnippet: 'const a = 1',
    body: '保留这个断言',
  })
  return store
}

describe('DiffCommentBar', () => {
  it('returns null when session has no pending comments', () => {
    const store = createDiffCommentsStore()
    const { container } = wrap(
      <DiffCommentBar sessionId="s1" canSend onSendPrompt={vi.fn()} store={store} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('expands grouped summary, jumps to file, deletes individual items, and sends batch prompt', async () => {
    const user = userEvent.setup()
    const store = seedStore()
    const onSelectFile = vi.fn()
    const onSendPrompt = vi.fn<(prompt: string) => Promise<boolean>>(async () => true)

    wrap(
      <DiffCommentBar
        sessionId="s1"
        canSend
        onSendPrompt={onSendPrompt}
        onSelectFile={onSelectFile}
        store={store}
      />,
    )

    expect(screen.getByText('2 条批注 · 2 个文件')).toBeTruthy()

    // Expand summary list
    await user.click(screen.getByRole('button', { name: '展开或收起批注总览' }))
    expect(screen.getByTestId('diff-comment-bar-list')).toBeTruthy()
    expect(screen.getByText('第 4 行（旧）')).toBeTruthy()
    expect(screen.getByText('第 10-12 行（新）')).toBeTruthy()

    // Click file path triggers onSelectFile
    await user.click(screen.getByRole('button', { name: /a\.ts/ }))
    expect(onSelectFile).toHaveBeenCalledWith('src/a.ts')

    // Delete one item
    const deleteBtns = screen.getAllByRole('button', { name: '删除' })
    await user.click(deleteBtns[0]!)
    expect(screen.getByText('1 条批注 · 1 个文件')).toBeTruthy()

    // Send remaining comment
    await user.click(screen.getByRole('button', { name: '发送 1 条批注' }))
    await waitFor(() => expect(onSendPrompt).toHaveBeenCalledTimes(1))
    expect(onSendPrompt.mock.calls[0]![0]).toContain('### `src/b.ts`')
    expect(onSendPrompt.mock.calls[0]![0]).toContain('拆出辅助函数')
    expect(store.getState().getSessionComments('s1')).toEqual([])
  })

  it('preserves comments and shows error alert when sending returns false or rejects', async () => {
    const user = userEvent.setup()
    const store = seedStore()
    const onSendPrompt = vi.fn(async () => false)

    wrap(<DiffCommentBar sessionId="s1" canSend onSendPrompt={onSendPrompt} store={store} />)

    await user.click(screen.getByRole('button', { name: '发送 2 条批注' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(store.getState().getSessionComments('s1')).toHaveLength(2)

    onSendPrompt.mockRejectedValueOnce(new Error('network'))
    await user.click(screen.getByRole('button', { name: '发送 2 条批注' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(store.getState().getSessionComments('s1')).toHaveLength(2)
  })

  it('disables Send while busy, allows Insert to Composer, and confirms Clear', async () => {
    const user = userEvent.setup()
    const store = seedStore()
    const received: string[] = []
    const onInsert = (event: Event) => {
      received.push((event as CustomEvent<string>).detail)
    }
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)

    try {
      wrap(<DiffCommentBar sessionId="s1" canSend={false} onSendPrompt={vi.fn()} store={store} />)

      expect(screen.getByText('助手运行中，完成后可直接发送；也可先放入输入框')).toBeTruthy()
      expect(
        (screen.getByRole('button', { name: '发送 2 条批注' }) as HTMLButtonElement).disabled,
      ).toBe(true)

      // Open clear dialog then cancel
      await user.click(screen.getByRole('button', { name: '清空' }))
      await user.click(screen.getByRole('button', { name: '取消' }))
      expect(store.getState().getSessionComments('s1')).toHaveLength(2)

      // Insert to composer dispatches event and clears store
      await user.click(screen.getByRole('button', { name: '放入输入框' }))
      expect(received).toHaveLength(1)
      expect(received[0]).toContain('### `src/a.ts`')
      expect(store.getState().getSessionComments('s1')).toEqual([])
    } finally {
      window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
    }
  })

  it('clears all comments after confirming the clear dialog', async () => {
    const user = userEvent.setup()
    const store = seedStore()

    wrap(<DiffCommentBar sessionId="s1" canSend onSendPrompt={vi.fn()} store={store} />)

    await user.click(screen.getByRole('button', { name: '清空' }))
    const confirmButtons = screen.getAllByRole('button', { name: '清空' })
    await user.click(confirmButtons.at(-1)!)
    expect(store.getState().getSessionComments('s1')).toEqual([])
  })

  it('groups multiple comments on the same file without onSelectFile and shows sending state', async () => {
    const user = userEvent.setup()
    const store = seedStore()
    store.getState().addComment({
      sessionId: 's1',
      path: 'src/a.ts',
      source: 'session-change',
      side: 'new',
      startLine: 8,
      endLine: 8,
      codeSnippet: 'const a2 = 2',
      body: '同文件第二条',
    })

    let resolveSend!: (ok: boolean) => void
    const onSendPrompt = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSend = resolve
        }),
    )

    wrap(<DiffCommentBar sessionId="s1" canSend onSendPrompt={onSendPrompt} store={store} />)

    expect(screen.getByText('3 条批注 · 2 个文件')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '展开或收起批注总览' }))
    expect(screen.getByText('同文件第二条')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '发送 3 条批注' }))
    expect(screen.getByRole('button', { name: '正在发送…' })).toBeTruthy()
    resolveSend(true)
    await waitFor(() => expect(store.getState().getSessionComments('s1')).toEqual([]))
  })
})
