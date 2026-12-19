// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { createI18n } from '@cairn/i18n'
import type { ProjectRulesInspectResult, ProjectSummary } from '@cairn/protocol'
import { ProjectRulesDialog } from './ProjectRulesDialog.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

afterEach(() => {
  cleanup()
})

function setup(
  project: ProjectSummary,
  inspectResult: ProjectRulesInspectResult = { rootFiles: [], scopedFiles: [] },
) {
  const updateProject = vi.fn(async (_id: string, patch: Record<string, unknown>) => ({
    ...project,
    ...patch,
  }))
  const inspectProjectRules = vi.fn(async () => inspectResult)
  const store = createStore(
    () =>
      ({
        updateProject,
        inspectProjectRules,
      }) as Record<string, unknown>,
  ) as unknown as SessionStore
  const renderDialog = (open = true, p = project) =>
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ProjectRulesDialog project={p} open={open} onOpenChange={vi.fn()} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
  return { renderDialog, updateProject, inspectProjectRules }
}

const PROJECT: ProjectSummary = {
  projectId: 'p1',
  name: 'Cairn',
  path: '/work/cairn',
  createdAt: 1,
  readAgentsMd: true,
  readScopedRules: true,
  claudeCompatMode: 'fallback',
}

describe('ProjectRulesDialog', () => {
  it('renders discovered root and scoped rules and updates toggles & compat mode', async () => {
    const user = userEvent.setup()
    const { renderDialog, updateProject, inspectProjectRules } = setup(PROJECT, {
      rootFiles: [{ relPath: 'CLAUDE.md', bytes: 120, lines: 5, truncated: true }],
      scopedFiles: [
        {
          relPath: '.cairn/rules/ui.md',
          kind: 'path',
          origin: 'cairn',
          bytes: 80,
          truncated: true,
          paths: ['apps/desktop/**'],
          warning: 'malformed_frontmatter',
        },
      ],
    })

    renderDialog(true)
    await waitFor(() => expect(inspectProjectRules).toHaveBeenCalledWith('p1'))
    expect(await screen.findByText('CLAUDE.md')).toBeTruthy()
    expect(screen.getByText('.cairn/rules/ui.md')).toBeTruthy()
    expect(screen.getByText('apps/desktop/**')).toBeTruthy()
    expect(screen.getByText('Frontmatter 告警')).toBeTruthy()
    expect(screen.getAllByText('已截断')).toHaveLength(2)

    const checkboxes = screen.getAllByRole('checkbox')
    await user.click(checkboxes[1]!)
    expect(updateProject).toHaveBeenCalledWith('p1', { readScopedRules: false })

    const select = screen.getByRole('combobox', { name: 'CLAUDE.md 兼容模式' })
    await user.selectOptions(select, 'merge')
    expect(updateProject).toHaveBeenCalledWith('p1', { claudeCompatMode: 'merge' })

    await user.click(checkboxes[0]!)
    expect(updateProject).toHaveBeenCalledWith('p1', { readAgentsMd: false })
  })

  it('shows empty state when no rule files exist and disables child controls when readAgentsMd is off', async () => {
    const { renderDialog } = setup({
      ...PROJECT,
      readAgentsMd: false,
      readScopedRules: undefined,
      claudeCompatMode: undefined,
    })

    renderDialog(true)
    expect(await screen.findByText('当前项目尚未发现可加载的规则文件。')).toBeTruthy()
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(checkboxes[0]!.checked).toBe(false)
    expect(checkboxes[1]!.disabled).toBe(true)
    expect(
      (screen.getByRole('combobox', { name: 'CLAUDE.md 兼容模式' }) as HTMLSelectElement).disabled,
    ).toBe(true)
  })
})
