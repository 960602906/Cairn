// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { HooksSettings } from './HooksSettings.js'

afterEach(cleanup)

const HASH = 'b'.repeat(64)

function renderSettings(api: { request: ReturnType<typeof vi.fn> }) {
  const store = createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    sessions: [{ sessionId: 's1', projectPath: '/p' }],
    projects: [{ projectId: 'p1', name: 'Demo', path: '/p' }],
  })) as unknown as SessionStore
  return render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <HooksSettings api={api as never} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

describe('HooksSettings (M14 H-05)', () => {
  it('renders global & project hooks, supports trust, revoke, and test-run', async () => {
    const user = userEvent.setup()
    let trustStatus: 'untrusted' | 'trusted' = 'untrusted'
    const request = vi.fn(async (method: string) => {
      if (method === 'hooks.status') {
        return {
          safeMode: false,
          global: {
            source: 'global' as const,
            path: '/g/hooks.json',
            hooks: [{ id: 'g1', event: 'beforeTurn' as const, command: 'echo global' }],
          },
          project: {
            path: '/p/.cairn/hooks.json',
            relPath: '.cairn/hooks.json',
            sha256: HASH,
            trustStatus,
            hooks: [{ id: 'p1', event: 'beforeToolCall' as const, command: 'echo proj' }],
          },
        }
      }
      if (method === 'hooks.trust') {
        trustStatus = 'trusted'
        return { ok: true as const, trustStatus: 'trusted' as const }
      }
      if (method === 'hooks.revoke') {
        trustStatus = 'untrusted'
        return { ok: true as const, trustStatus: 'untrusted' as const }
      }
      if (method === 'hooks.test') {
        return {
          ok: false,
          decision: 'block' as const,
          exitCode: 2,
          stdout: '',
          stderr: 'blocked',
          durationMs: 15,
          reasonSummary: 'blocked by policy',
        }
      }
      throw new Error(`unexpected ${method}`)
    })

    renderSettings({ request })

    expect(await screen.findByText('echo global')).toBeTruthy()
    expect(screen.getByText('未信任')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '信任当前版本' }))
    expect(await screen.findByText('已信任')).toBeTruthy()

    const testButtons = screen.getAllByRole('button', { name: '试运行' })
    await user.click(testButtons[0]!)
    expect(await screen.findByText('阻断（15 ms）')).toBeTruthy()
    expect(screen.getByText('blocked by policy')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '撤销信任' }))
    expect(await screen.findByText('未信任')).toBeTruthy()
  })

  it('shows safe mode notice and load error fallback', async () => {
    const safeRequest = vi.fn(async () => ({
      safeMode: true,
      global: { source: 'global' as const, path: '/g/hooks.json', hooks: [] },
    }))
    renderSettings({ request: safeRequest })
    expect(await screen.findByText('当前处于安全模式，所有外部 Hook 执行均已禁用。')).toBeTruthy()
    cleanup()

    const failRequest = vi.fn(async () => {
      throw new Error('fail')
    })
    renderSettings({ request: failRequest })
    expect(await screen.findByText('读取 Hooks 状态失败，请重试。')).toBeTruthy()
    cleanup()

    // cover allow & error test outcomes + no-project empty state
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: undefined,
      sessions: [],
      projects: [],
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <HooksSettings
            api={
              {
                request: vi.fn(async () => ({
                  safeMode: false,
                  global: { source: 'global' as const, path: '/g/hooks.json', hooks: [] },
                })),
              } as never
            }
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('当前没有选中的项目。')).toBeTruthy()
    cleanup()

    // cover allow & error test outcomes, hook without id + timeoutMs, and project trustStatus='none'
    const user = userEvent.setup()
    let testCall = 0
    const multiReq = vi.fn(async (method: string) => {
      if (method === 'hooks.status') {
        return {
          safeMode: false,
          global: {
            source: 'global' as const,
            path: '/g/hooks.json',
            hooks: [
              { event: 'beforeTurn' as const, command: 'echo ok', timeoutMs: 5_000 },
              { event: 'afterTurn' as const, command: 'echo err' },
            ],
          },
          project: {
            path: '/p/.cairn/hooks.json',
            relPath: '.cairn/hooks.json',
            trustStatus: 'none' as const,
            hooks: [],
          },
        }
      }
      testCall += 1
      return testCall === 1
        ? {
            ok: true,
            decision: 'allow' as const,
            exitCode: 0,
            stdout: 'ok',
            stderr: '',
            durationMs: 5,
          }
        : {
            ok: false,
            decision: 'error' as const,
            exitCode: 1,
            stdout: '',
            stderr: 'bad',
            durationMs: 9,
          }
    })
    renderSettings({ request: multiReq })
    expect(await screen.findByText('当前项目未发现 .cairn/hooks.json。')).toBeTruthy()
    const btns = screen.getAllByRole('button', { name: '试运行' })
    await user.click(btns[0]!)
    expect(await screen.findByText('放行（5 ms）')).toBeTruthy()
    await user.click(btns[1]!)
    expect(await screen.findByText('出错（9 ms）')).toBeTruthy()
    cleanup()

    // fallback project when activeSession has unmatched path + no api (window.cairn undefined)
    const fallbackStore = createStore<Record<string, unknown>>(() => ({
      activeSessionId: 's-missing',
      sessions: [{ sessionId: 's-missing', projectPath: '/other' }],
      projects: [{ projectId: 'p1', name: 'Demo', path: '/p' }],
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={fallbackStore}>
          <HooksSettings />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('生命周期 Hooks')).toBeTruthy()
  })
})
