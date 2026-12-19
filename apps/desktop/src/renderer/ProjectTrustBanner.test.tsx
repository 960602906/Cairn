// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { ProjectSummary, ProjectTrustState } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { ProjectTrustBanner } from './ProjectTrustBanner.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

afterEach(cleanup)

const project = (trustState: ProjectTrustState): ProjectSummary => ({
  projectId: 'p1',
  name: 'demo',
  path: '/work/demo',
  createdAt: 1,
  trustState,
})

function setup(initial: ProjectSummary, updateProject?: ReturnType<typeof vi.fn>) {
  const projects = [initial]
  const update =
    updateProject ??
    vi.fn(async (_projectId: string, patch: Partial<ProjectSummary>) => {
      const updated = { ...projects[0]!, ...patch }
      store.setState({ projects: [updated] })
      return updated
    })
  const store = createStore<Record<string, unknown>>(() => ({
    projects,
    updateProject: update,
  })) as unknown as SessionStore
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <ProjectTrustBanner projectId="p1" />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { update }
}

describe('ProjectTrustBanner', () => {
  it('shows the restricted banner for untrusted projects and trusts on click', async () => {
    const { update } = setup(project('unknown'))
    expect(screen.getByTestId('project-trust-banner')).toBeTruthy()
    expect(screen.getByText(/受限模式/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '确认信任' }))
    expect(update).toHaveBeenCalledWith('p1', { trustState: 'trusted' })
    await waitFor(() => expect(screen.queryByTestId('project-trust-banner')).toBeNull())
  })

  it('hides the banner for trusted projects and reports update failures', async () => {
    setup(project('trusted'))
    expect(screen.queryByTestId('project-trust-banner')).toBeNull()
    cleanup()

    const failing = vi.fn(async () => undefined)
    setup(project('untrusted'), failing)
    expect(screen.getByTestId('project-trust-banner')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '确认信任' }))
    await waitFor(() => expect(screen.getByText(/更新项目信任状态失败/)).toBeTruthy())
    expect(failing).toHaveBeenCalledWith('p1', { trustState: 'trusted' })
  })
})
