// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { MainApi } from './api.js'
import { ForkLineageBadge, ForkSessionDialog } from './ForkSessionDialog.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ForkSessionDialog & ForkLineageBadge (M15-05)', () => {
  it('submits worktree and conversation-only fork requests and handles errors', async () => {
    const request = vi.fn(async () => ({
      sessionId: 's-forked',
      title: 'Alt',
      worktree: true,
      forkedFrom: { sessionId: 's1', title: 'Main', seq: 4 },
    }))
    const onForked = vi.fn()
    const onClose = vi.fn()

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ForkSessionDialog
          sessionId="s1"
          upToSeq={4}
          onClose={onClose}
          onForked={onForked}
          api={{ request } as unknown as MainApi}
        />
      </I18nextProvider>,
    )

    fireEvent.change(screen.getByLabelText('新分支标题（可选）'), { target: { value: 'Alt' } })
    fireEvent.click(screen.getByRole('button', { name: '创建分支' }))
    await waitFor(() => {
      expect(onForked).toHaveBeenCalledWith('s-forked')
    })
    expect(request).toHaveBeenCalledWith('session.fork', {
      sessionId: 's1',
      upToSeq: 4,
      createWorktree: true,
      title: 'Alt',
    })

    // Whitespace title is trimmed away and conversation mode omits title
    fireEvent.change(screen.getByLabelText('新分支标题（可选）'), { target: { value: '   ' } })
    fireEvent.click(screen.getByLabelText(/仅分叉对话/))
    fireEvent.click(screen.getByRole('button', { name: '创建分支' }))
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith('session.fork', {
        sessionId: 's1',
        upToSeq: 4,
        createWorktree: false,
      })
    })

    // Switch to conversation-only and back to worktree, and test failure alert
    fireEvent.click(screen.getByLabelText(/仅分叉对话/))
    fireEvent.click(screen.getByLabelText(/在独立 Worktree/))
    fireEvent.click(screen.getByLabelText(/仅分叉对话/))
    request.mockRejectedValueOnce(new Error('fail'))
    fireEvent.click(screen.getByRole('button', { name: '创建分支' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('创建分支会话失败')
    })

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows error when bridge api is unavailable', async () => {
    delete (window as { cairn?: unknown }).cairn
    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <ForkSessionDialog sessionId="s1" upToSeq={1} onClose={vi.fn()} onForked={vi.fn()} />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create fork' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Could not fork session')
    })
  })

  it('renders clickable and detached ForkLineageBadge variants', () => {
    const onSelect = vi.fn()
    const { rerender } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ForkLineageBadge
          forkedFrom={{ sessionId: 's-parent', title: 'Main', seq: 3 }}
          onSelectParent={onSelect}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByTestId('fork-lineage-badge'))
    expect(onSelect).toHaveBeenCalledWith('s-parent')

    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ForkLineageBadge forkedFrom={{ seq: 3 }} />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('fork-lineage-badge').textContent).toContain('派生会话')
  })
})
