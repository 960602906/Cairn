// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { PermissionExplainResult } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { SessionStoreContext } from '../store-context.js'
import { PermissionRuleTester } from './PermissionRuleTester.js'
import { parseAssertionLines, ruleFromDraft } from './permissions-model.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderTester(api?: MainApi) {
  const i18n = createI18n('zh-CN')
  const state = {
    projects: [{ projectId: 'p1', name: 'DemoRepo', path: '/demo', openedAt: 1 }],
  }
  const store = {
    getState: () => state,
    subscribe: () => () => {},
  }
  return render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreContext.Provider value={store as never}>
        <PermissionRuleTester mode="ask" {...(api ? { api } : {})} />
      </SessionStoreContext.Provider>
    </I18nextProvider>,
  )
}

describe('PermissionRuleTester & permissions-model assertions (M15-03)', () => {
  it('simulates a permission test and renders decision, guard, command segments, and matched rules', async () => {
    const response: PermissionExplainResult = {
      finalDecision: 'deny',
      winningSource: 'guard',
      reasonCode: 'permission.blocked_command',
      guard: {
        effect: 'deny',
        reasonCode: 'permission.blocked_command',
        overridable: false,
        overriddenByRule: false,
      },
      matchedRules: [
        { id: 'r-allow-git', scope: 'global', source: 'user', effect: 'allow', suppressed: true },
      ],
      parsedCommand: {
        segments: ['git status', 'rm -rf /'],
        reliable: false,
      },
    }
    const request = vi.fn(async () => response)
    renderTester({ request } as unknown as MainApi)

    fireEvent.change(screen.getByLabelText('范围'), { target: { value: 'p1' } })
    fireEvent.change(screen.getByLabelText('命令或路径'), {
      target: { value: 'git status && rm -rf /' },
    })
    fireEvent.submit(screen.getByRole('button', { name: '测试判定' }).closest('form')!)

    await waitFor(() => {
      expect(screen.getByText('由强制安全守卫决定')).toBeTruthy()
      expect(screen.getByText('r-allow-git')).toBeTruthy()
      expect(screen.getByText('已被更严格规则或守卫覆盖')).toBeTruthy()
      expect(screen.getByText('含复杂语法，自动放行规则可能不匹配')).toBeTruthy()
    })
    expect(request).toHaveBeenCalledWith('permissions.test', {
      tool: 'run_command',
      target: 'git status && rm -rf /',
      mode: 'ask',
      projectId: 'p1',
    })

    // Switch tool to edit_file and verify empty-matched-rules & error branches
    request.mockResolvedValueOnce({
      finalDecision: 'ask',
      winningSource: 'category-default',
      matchedRules: [],
    })
    fireEvent.change(screen.getByLabelText('测试工具'), { target: { value: 'edit_file' } })
    fireEvent.change(screen.getByLabelText('命令或路径'), { target: { value: 'src/a.ts' } })
    fireEvent.submit(screen.getByRole('button', { name: '测试判定' }).closest('form')!)
    await waitFor(() => {
      expect(screen.getByText('未命中任何显式规则（按默认策略处理）。')).toBeTruthy()
    })

    request.mockRejectedValueOnce(new Error('rpc fail'))
    fireEvent.submit(screen.getByRole('button', { name: '测试判定' }).closest('form')!)
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('无法执行权限测试')
    })
  })

  it('shows error when bridge api is unavailable and parses draft rule assertions', async () => {
    delete (window as { cairn?: unknown }).cairn
    renderTester(undefined)
    fireEvent.submit(screen.getByRole('button', { name: '测试判定' }).closest('form')!)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })

    expect(parseAssertionLines(undefined)).toEqual([])
    expect(parseAssertionLines('  git status \n\n git diff ')).toEqual(['git status', 'git diff'])
    const built = ruleFromDraft(
      {
        effect: 'allow',
        tool: 'run_command',
        pattern: 'git *',
        scope: 'global',
        shouldMatch: 'git status',
        shouldNotMatch: 'git push --force',
      },
      'u1',
    )
    expect(built?.rule.assertions).toEqual({
      shouldMatch: ['git status'],
      shouldNotMatch: ['git push --force'],
    })
  })

  it('submits global-scope tests without a project filter', async () => {
    const request = vi.fn(async () => ({
      finalDecision: 'allow',
      winningSource: 'rule',
      matchedRules: [],
    }))
    renderTester({ request } as unknown as MainApi)
    fireEvent.change(screen.getByLabelText('命令或路径'), { target: { value: 'git status' } })
    fireEvent.submit(screen.getByRole('button', { name: '测试判定' }).closest('form')!)
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('permissions.test', {
        tool: 'run_command',
        target: 'git status',
        mode: 'ask',
      })
    })
  })
})
