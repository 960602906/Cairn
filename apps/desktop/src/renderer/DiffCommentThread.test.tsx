// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { DiffCommentEditor, DiffCommentList } from './DiffCommentThread.js'
import { DIFF_COMMENT_MAX_BODY_CHARS, type DiffInlineComment } from './diff-comments-model.js'

const i18n = createI18n('zh-CN')
const wrap = (ui: ReactNode) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)

afterEach(() => {
  cleanup()
})

function makeComment(overrides: Partial<DiffInlineComment> = {}): DiffInlineComment {
  return {
    id: 'c1',
    sessionId: 's1',
    path: 'src/a.ts',
    source: 'session-change',
    side: 'new',
    startLine: 5,
    endLine: 5,
    codeSnippet: 'const a = 1',
    body: '请补充空值校验',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

describe('DiffCommentEditor', () => {
  it('saves via button or Ctrl/Meta+Enter, cancels via Esc/button, and blocks blank input', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    const onCancel = vi.fn()

    wrap(
      <DiffCommentEditor
        anchor={{ side: 'new', startLine: 3, endLine: 3 }}
        onSave={onSave}
        onCancel={onCancel}
      />,
    )

    const saveBtn = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)

    const textarea = screen.getByRole('textbox', { name: '第 3 行（新）' })
    await user.type(textarea, '   ')
    expect(saveBtn.disabled).toBe(true)

    // Ctrl+Enter with blank text does nothing
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })
    expect(onSave).not.toHaveBeenCalled()

    await user.clear(textarea)
    await user.type(textarea, '  改成 const  ')
    expect(saveBtn.disabled).toBe(false)

    // Meta+Enter saves trimmed body
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(onSave).toHaveBeenCalledWith('改成 const')

    // Escape cancels
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(onCancel).toHaveBeenCalledTimes(2)
  })

  it('displays range label on old side and character count near max limit', () => {
    const nearMax = 'x'.repeat(DIFF_COMMENT_MAX_BODY_CHARS - 100)
    wrap(
      <DiffCommentEditor
        anchor={{ side: 'old', startLine: 10, endLine: 14 }}
        initialBody={nearMax}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    )
    expect(screen.getByText('第 10-14 行（旧）')).toBeTruthy()
    expect(screen.getByText(`${nearMax.length}/${DIFF_COMMENT_MAX_BODY_CHARS}`)).toBeTruthy()
  })
})

describe('DiffCommentList', () => {
  it('returns null when empty and supports inline edit, cancel, delete, and orphaned banner', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn()
    const onDelete = vi.fn()

    const { container } = wrap(
      <DiffCommentList comments={[]} onUpdate={onUpdate} onDelete={onDelete} />,
    )
    expect(container.firstChild).toBeNull()

    cleanup()
    wrap(
      <DiffCommentList
        comments={[makeComment()]}
        orphaned
        onUpdate={onUpdate}
        onDelete={onDelete}
      />,
    )

    expect(screen.getByText('以下批注的原行号已发生变化')).toBeTruthy()
    expect(screen.getByText('位置已变化')).toBeTruthy()
    expect(screen.getByText('请补充空值校验')).toBeTruthy()

    // Enter edit mode and cancel
    await user.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByTestId('diff-comment-editor')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByTestId('diff-comment-editor')).toBeNull()

    // Enter edit mode and save
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const box = screen.getByRole('textbox')
    await user.clear(box)
    await user.type(box, '更新后的意见')
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(onUpdate).toHaveBeenCalledWith('c1', '更新后的意见')

    // Delete
    await user.click(screen.getByRole('button', { name: '删除' }))
    expect(onDelete).toHaveBeenCalledWith('c1')
  })
})
