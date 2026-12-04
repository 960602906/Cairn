// @vitest-environment jsdom
/**
 * Composer chrome menus must stay fully visible when the input sits mid-window
 * (NewSession home layout) and still work when docked at the bottom (session chat).
 */
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { AgentSummary, AgentTeamSummary } from '@cairn/protocol'
import { AgentPicker } from '../agents/AgentPicker.js'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { ModeMenu } from './ModeMenu.js'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from '../session-store.js'

afterEach(() => {
  cleanup()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

const agent = (agentId: string, name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  agentId,
  name: { 'zh-CN': name, 'en-US': agentId },
  description: {},
  source: 'builtin',
  archived: false,
  status: 'published',
  version: 1,
  hasDraft: false,
  modelMode: 'inherit',
  updatedAt: 1,
  ...extra,
})

const team = (overrides: Partial<AgentTeamSummary> = {}): AgentTeamSummary => ({
  teamId: 'user.team-1',
  source: 'user',
  name: { 'zh-CN': '文档写作小组', 'en-US': 'Docs' },
  description: {},
  pattern: 'delegate',
  coordinator: 'builtin.coder',
  memberCount: 2,
  archived: false,
  status: 'published',
  version: 1,
  hasDraft: false,
  updatedAt: 1,
  ...overrides,
})

/** Mirrors NewSession: clipped shell with a vertically centered composer strip. */
function CenteredComposerShell({ children }: { readonly children: ReactNode }) {
  return (
    <div data-testid="clip-shell" className="flex h-[520px] flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-5 py-8">
        <div className="w-full max-w-[880px]">
          <div className="relative mt-6 rounded-[16px] border border-hair bg-raise p-2">
            <div className="flex items-center gap-1">{children}</div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Session footer: composer toolbar pinned toward the bottom of the panel. */
function BottomComposerShell({ children }: { readonly children: ReactNode }) {
  return (
    <div data-testid="session-shell" className="flex h-[520px] flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto" />
      <div className="shrink-0 border-t border-hair px-5 py-3">
        <div className="flex items-center gap-1">{children}</div>
      </div>
    </div>
  )
}

function agentPickerStore(teams: AgentTeamSummary[] = []) {
  const request = vi.fn(async () => ({}))
  const api = {
    ready: () => Promise.resolve(),
    request,
    on: () => () => undefined,
  } as unknown as MainApi
  const store = createSessionStore(api)
  store.setState({
    agents: [
      agent('builtin.coder', '编程助手', {
        description: { 'zh-CN': '默认的编程助手' },
      }),
      agent('builtin.explorer', '代码探索员'),
      agent('builtin.test', '测试补全员'),
    ],
    teams,
    recentAgents: [],
  })
  return { store, request }
}

function modeMenuStore() {
  const updateSettings = vi.fn(async () => ({ permissionMode: 'auto' as const }))
  const store = createStore<Record<string, unknown>>(() => ({
    settings: { permissionMode: 'auto' },
    updateSettings,
  })) as unknown as SessionStore
  return { store, updateSettings }
}

function overlayRoot(node: Element | null): Element | null {
  let current: Element | null = node
  while (current !== null) {
    if (current.hasAttribute('data-radix-popper-content-wrapper')) return current
    current = current.parentElement
  }
  return null
}

describe('composer overlay placement', () => {
  it('renders the agent picker menu in a portal outside the clipped centered shell', async () => {
    const { store } = agentPickerStore([
      team(),
      team({ teamId: 'user.team-2', name: { 'zh-CN': '探索与实现' } }),
    ])
    const onManage = vi.fn()
    const onManageTeams = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <CenteredComposerShell>
            <AgentPicker
              agent={{ id: 'builtin.coder', version: 1 }}
              onManage={onManage}
              onManageTeams={onManageTeams}
              onSelect={() => {}}
            />
          </CenteredComposerShell>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const shell = screen.getByTestId('clip-shell')
    await userEvent.click(screen.getByRole('button', { name: /^切换 Agent：/ }))
    const listbox = await screen.findByRole('listbox', { name: '选择 Agent 或团队' })
    expect(shell.contains(listbox)).toBe(false)
    expect(
      listbox.closest('[class*="max-h-[var(--radix-popper-available-height)]"]'),
    ).not.toBeNull()
    expect(within(listbox).getByText(/可委派给/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '管理 Agents' }))
    expect(onManage).toHaveBeenCalledTimes(1)
  })

  it('keeps the agent picker usable from the bottom composer shell', async () => {
    const onSelect = vi.fn()
    const { store } = agentPickerStore()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <BottomComposerShell>
            <AgentPicker agent={{ id: 'builtin.coder', version: 1 }} onSelect={onSelect} />
          </BottomComposerShell>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: /^切换 Agent：/ }))
    await userEvent.click(within(await screen.findByRole('listbox')).getByText('代码探索员'))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'builtin.explorer' }))
  })

  it('scrolls inside the agent list when vertical space is tight', async () => {
    const { store } = agentPickerStore([team()])
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <CenteredComposerShell>
            <AgentPicker agent={{ id: 'builtin.coder', version: 1 }} onSelect={() => {}} />
          </CenteredComposerShell>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: /^切换 Agent：/ }))
    const listbox = await screen.findByRole('listbox', { name: '选择 Agent 或团队' })
    const panel = overlayRoot(listbox)
    expect(panel).not.toBeNull()
    ;(panel as HTMLElement).style.setProperty('--radix-popper-available-height', '180px')
    expect(listbox.className).toMatch(/overflow-y-auto/)
  })

  it('renders the permission menu in a portal with collision-aware max height', async () => {
    const { store } = modeMenuStore()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <CenteredComposerShell>
            <ModeMenu
              planMode={false}
              goalMode={false}
              onTogglePlan={() => {}}
              onToggleGoal={() => {}}
            />
          </CenteredComposerShell>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const shell = screen.getByTestId('clip-shell')
    await userEvent.click(screen.getByRole('button', { name: '权限模式：自动' }))
    const readOnly = await screen.findByRole('menuitem', { name: /^只读/ })
    expect(shell.contains(readOnly)).toBe(false)
    const menu = readOnly.closest('[role="menu"]')
    expect(menu).not.toBeNull()
    expect(menu!.className).toMatch(/max-h-\[var\(--radix-popper-available-height\)\]/)
    expect(menu!.className).toMatch(/overflow-y-auto/)
    expect(screen.getByRole('menuitem', { name: /^完全访问/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /^目标模式/ })).toBeTruthy()
  })

  it('still switches permission mode when the composer is docked at the bottom', async () => {
    const { store, updateSettings } = modeMenuStore()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <BottomComposerShell>
            <ModeMenu
              planMode={false}
              goalMode={false}
              onTogglePlan={() => {}}
              onToggleGoal={() => {}}
            />
          </BottomComposerShell>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: '权限模式：自动' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /^询问/ }))
    expect(updateSettings).toHaveBeenCalledWith({ permissionMode: 'ask' })
  })

  it('uses collision padding on the shared dropdown content primitive', async () => {
    const { store } = modeMenuStore()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <CenteredComposerShell>
            <ModeMenu
              planMode={false}
              goalMode={false}
              onTogglePlan={() => {}}
              onToggleGoal={() => {}}
            />
          </CenteredComposerShell>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: '权限模式：自动' }))
    const menu = await screen.findByRole('menu')
    expect(menu.getAttribute('data-side')).toBeTruthy()
    expect(menu.className).toMatch(/overflow-y-auto/)
    await userEvent.keyboard('{Escape}')
  })
})
