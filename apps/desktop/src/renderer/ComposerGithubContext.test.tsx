// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  extractGithubUrls,
  formatGithubContextsForPrompt,
  GithubContextButton,
  GithubContextChips,
} from './ComposerGithubContext.js'

afterEach(cleanup)

describe('ComposerGithubContext', () => {
  it('extracts GitHub Issue/PR URLs and wraps context in untrusted boundaries', () => {
    expect(
      extractGithubUrls(
        'See https://github.com/acme/cairn/issues/12 and https://github.com/acme/cairn/pull/34 and https://gitee.com/acme/cairn/issues/99 and https://git.company.com/acme/cairn/pull/8',
      ),
    ).toEqual(['https://github.com/acme/cairn/issues/12', 'https://github.com/acme/cairn/pull/34'])

    const prompt = formatGithubContextsForPrompt([
      {
        kind: 'issue',
        number: 12,
        title: 'Bug report',
        state: 'OPEN',
        author: 'alice',
        url: 'https://github.com/acme/cairn/issues/12',
        body: 'Steps to reproduce',
        labels: ['bug'],
        comments: [{ author: 'bob', body: 'Confirmed', createdAt: '2026-12-16' }],
      },
    ])
    expect(prompt).toContain('<untrusted-github-context kind="issue" number="12"')
    expect(prompt).toContain('Title: Bug report (OPEN)')
    expect(prompt).toContain('- @bob: Confirmed')
    expect(prompt).toContain('</untrusted-github-context>')
  })

  it('renders chips and fetches Issue/PR refs via GithubContextButton', async () => {
    const i18n = createI18n('zh-CN')
    const onRemove = vi.fn()
    const onAttach = vi
      .fn()
      .mockResolvedValueOnce('无法拉取该 Issue / PR：#999')
      .mockResolvedValueOnce(undefined)

    render(
      <I18nextProvider i18n={i18n}>
        <GithubContextChips
          items={[
            {
              kind: 'issue',
              number: 482,
              title: 'Worktree 提交图空白',
              state: 'OPEN',
              author: 'alice',
              url: 'https://github.com/acme/cairn/issues/482',
              body: '',
              labels: [],
              comments: [],
            },
          ]}
          onRemove={onRemove}
        />
        <GithubContextButton onAttach={onAttach} />
      </I18nextProvider>,
    )

    expect(screen.getByText('Issue #482')).toBeTruthy()
    expect(screen.getByText('Worktree 提交图空白')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '移除 Worktree 提交图空白' }))
    expect(onRemove).toHaveBeenCalledWith('issue', 482)

    await userEvent.click(screen.getByRole('button', { name: '拉取 Issue / PR' }))
    const input = screen.getByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')
    await userEvent.type(input, '#999{Enter}')
    expect(await screen.findByText('无法拉取该 Issue / PR：#999')).toBeTruthy()

    await userEvent.clear(input)
    await userEvent.type(input, '#482{Enter}')
    expect(onAttach).toHaveBeenLastCalledWith('#482')
  })
})
