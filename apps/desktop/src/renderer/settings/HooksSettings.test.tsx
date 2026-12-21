// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { HooksSettings } from './HooksSettings.js'
import { clearSettingsData } from './settings-data-cache.js'

const request = vi.fn()
const HASH = 'b'.repeat(64)

vi.mock('../api.js', () => ({
  getMainApi: () => ({ request }),
}))

const defaultStoreState = {
  activeSessionId: 's1',
  sessions: [{ sessionId: 's1', projectPath: '/w' }],
  projects: [{ projectId: 'p1', name: 'Cairn', path: '/w' }],
}

function defaultListResponse() {
  return {
    projectName: 'Cairn',
    groups: [
      {
        source: 'global',
        path: '/data/hooks.json',
        displayPath: '~/hooks.json',
        loaded: true,
        entries: [
          {
            hookId: 'global:1',
            source: 'global',
            index: 1,
            state: 'active',
            event: 'afterToolCall',
            command: 'pnpm exec prettier --write',
            matcher: 'write_file|edit_file',
            timeoutMs: 15000,
            fingerprint: 'abc',
          },
        ],
      },
      {
        source: 'project',
        path: '/w/.cairn/hooks.json',
        displayPath: '.cairn/hooks.json',
        loaded: false,
        blockedReason: 'untrusted',
        entries: [
          {
            hookId: 'project:1',
            source: 'project',
            index: 1,
            state: 'not_loaded',
            event: 'beforeToolCall',
            command: 'pnpm lint',
            fingerprint: 'def',
          },
        ],
      },
    ],
  }
}

function defaultStatusResponse(trustStatus: 'untrusted' | 'trusted' = 'untrusted') {
  return {
    safeMode: false,
    global: {
      source: 'global' as const,
      path: '/data/hooks.json',
      hooks: [],
    },
    project: {
      path: '/w/.cairn/hooks.json',
      relPath: '.cairn/hooks.json',
      sha256: HASH,
      trustStatus,
      hooks: [],
    },
  }
}

afterEach(cleanup)
beforeEach(() => {
  clearSettingsData()
  request.mockReset()
  request.mockImplementation(async (method: string) => {
    if (method === 'hooks.list') return defaultListResponse()
    if (method === 'hooks.status') return defaultStatusResponse()
    return {}
  })
})

function renderHooks(storeState: Record<string, unknown> = defaultStoreState) {
  const store = createStore<Record<string, unknown>>(() => storeState) as unknown as SessionStore
  return render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <HooksSettings />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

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

describe('HooksSettings', () => {
  it('shows a load failure message', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'hooks.status') return defaultStatusResponse()
      if (method === 'hooks.list') throw new Error('read failed')
      return {}
    })
    renderHooks()
    await waitFor(() => expect(screen.getByText('无法读取 Hooks 配置，请稍后重试。')).toBeTruthy())
  })

  it('renders groups, untrusted warning and refreshes on demand', async () => {
    renderHooks()
    await waitFor(() => {
      expect(screen.getByText('pnpm exec prettier --write')).toBeTruthy()
    })
    expect(screen.getByText(/尚未信任/)).toBeTruthy()
    expect(screen.getByText('未信任')).toBeTruthy()
    expect(screen.getByText('未加载')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(request.mock.calls.filter(([method]) => method === 'hooks.list').length).toBeGreaterThan(
      1,
    )
  })

  it('shows skipped banner, empty project group and safe-mode warning', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'hooks.status') {
        return { safeMode: true, global: { source: 'global', path: '/g', hooks: [] } }
      }
      if (method === 'hooks.list') {
        return {
          groups: [
            {
              source: 'global',
              path: '/data/hooks.json',
              displayPath: '~/hooks.json',
              loaded: true,
              entries: [],
            },
            {
              source: 'project',
              path: '/w/.cairn/hooks.json',
              displayPath: '.cairn/hooks.json',
              loaded: false,
              blockedReason: 'safe_mode',
              entries: [
                {
                  hookId: 'project:1',
                  source: 'project',
                  index: 1,
                  state: 'skipped',
                  skipReason: 'missing command',
                  fingerprint: 'skip',
                },
              ],
            },
          ],
        }
      }
      return {}
    })
    renderHooks()
    await waitFor(() => expect(screen.getByText('还没有配置 Hooks')).toBeTruthy())
    expect(screen.getByText('当前处于安全模式，所有外部 Hook 执行均已禁用。')).toBeTruthy()
    expect(screen.getAllByText(/安全模式/).length).toBeGreaterThan(0)
    expect(screen.getByText('已跳过')).toBeTruthy()
  })

  it('shows disabled status on trusted project hooks', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'hooks.status') return defaultStatusResponse('trusted')
      if (method === 'hooks.list') {
        return {
          groups: [
            {
              source: 'global',
              path: '/data/hooks.json',
              displayPath: '~/hooks.json',
              loaded: true,
              entries: [],
            },
            {
              source: 'project',
              path: '/w/.cairn/hooks.json',
              displayPath: '.cairn/hooks.json',
              loaded: true,
              entries: [
                {
                  hookId: 'project:2',
                  source: 'project',
                  index: 2,
                  state: 'disabled',
                  event: 'afterTurn',
                  command: 'node scripts/notify.js',
                  fingerprint: 'def',
                },
              ],
            },
          ],
        }
      }
      return {}
    })
    renderHooks()
    await waitFor(() => expect(screen.getByText('已停用')).toBeTruthy())
  })

  it('renders stop and sessionStart event labels', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'hooks.status') return defaultStatusResponse()
      if (method === 'hooks.list') {
        return {
          groups: [
            {
              source: 'global',
              path: '/data/hooks.json',
              displayPath: '~/hooks.json',
              loaded: true,
              entries: [
                {
                  hookId: 'global:1',
                  source: 'global',
                  index: 1,
                  state: 'active',
                  event: 'stop',
                  command: 'node stop.js',
                  fingerprint: 'stop',
                },
                {
                  hookId: 'global:2',
                  source: 'global',
                  index: 2,
                  state: 'active',
                  event: 'sessionStart',
                  command: 'node start.js',
                  fingerprint: 'start',
                },
              ],
            },
          ],
        }
      }
      return {}
    })
    renderHooks()
    await waitFor(() => expect(screen.getByText('停止后续跑前')).toBeTruthy())
    expect(screen.getByText('会话开始')).toBeTruthy()
  })

  it('opens config file and toggles global hook enabled state', async () => {
    renderHooks()
    await waitFor(() => screen.getByText('pnpm exec prettier --write'))
    await userEvent.click(screen.getAllByRole('button', { name: '打开文件' })[0]!)
    expect(request).toHaveBeenCalledWith('hooks.revealFile', { sessionId: 's1', source: 'global' })
    const toggle = screen.getAllByRole('switch')[0]!
    await userEvent.click(toggle)
    expect(request).toHaveBeenCalledWith('hooks.setEnabled', {
      sessionId: 's1',
      hookId: 'global:1',
      fingerprint: 'abc',
      enabled: false,
    })
  })
})

describe('HooksSettings (M14 H-05)', () => {
  it('renders global & project hooks, supports trust, revoke, and test-run', async () => {
    const user = userEvent.setup()
    let trustStatus: 'untrusted' | 'trusted' = 'untrusted'
    const requestM14 = vi.fn(async (method: string) => {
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
      if (method === 'hooks.list') {
        return {
          groups: [
            {
              source: 'global',
              path: '/g/hooks.json',
              displayPath: '~/hooks.json',
              loaded: true,
              entries: [
                {
                  hookId: 'global:1',
                  source: 'global',
                  index: 1,
                  state: 'active',
                  event: 'beforeTurn',
                  command: 'echo global',
                  fingerprint: 'g',
                },
              ],
            },
            {
              source: 'project',
              path: '/p/.cairn/hooks.json',
              displayPath: '.cairn/hooks.json',
              loaded: trustStatus === 'trusted',
              entries:
                trustStatus === 'trusted'
                  ? [
                      {
                        hookId: 'project:1',
                        source: 'project',
                        index: 1,
                        state: 'active',
                        event: 'beforeToolCall',
                        command: 'echo proj',
                        fingerprint: 'p',
                      },
                    ]
                  : [],
            },
          ],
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

    renderSettings({ request: requestM14 })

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
    const safeRequest = vi.fn(async (method: string) => {
      if (method === 'hooks.status') {
        return {
          safeMode: true,
          global: { source: 'global' as const, path: '/g/hooks.json', hooks: [] },
        }
      }
      if (method === 'hooks.list') return { groups: [] }
      return {}
    })
    renderSettings({ request: safeRequest })
    expect(await screen.findByText('当前处于安全模式，所有外部 Hook 执行均已禁用。')).toBeTruthy()
    cleanup()

    const failRequest = vi.fn(async (method: string) => {
      if (method === 'hooks.status') throw new Error('fail')
      if (method === 'hooks.list') return { groups: [] }
      throw new Error(method)
    })
    renderSettings({ request: failRequest })
    expect(await screen.findByText('读取 Hooks 状态失败，请重试。')).toBeTruthy()
    cleanup()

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
                request: vi.fn(async (method: string) => {
                  if (method === 'hooks.status') {
                    return {
                      safeMode: false,
                      global: { source: 'global', path: '/g/hooks.json', hooks: [] },
                    }
                  }
                  if (method === 'hooks.list') {
                    return {
                      groups: [
                        {
                          source: 'project',
                          path: '',
                          displayPath: '',
                          loaded: false,
                          entries: [],
                        },
                      ],
                    }
                  }
                  return {}
                }),
              } as never
            }
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('当前没有选中的项目。')).toBeTruthy()
    cleanup()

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
      if (method === 'hooks.list') {
        return {
          groups: [
            {
              source: 'global',
              path: '/g/hooks.json',
              displayPath: '~/hooks.json',
              loaded: true,
              entries: [
                {
                  hookId: 'global:1',
                  source: 'global',
                  index: 1,
                  state: 'active',
                  event: 'beforeTurn',
                  command: 'echo ok',
                  timeoutMs: 5000,
                  fingerprint: 'a',
                },
                {
                  hookId: 'global:2',
                  source: 'global',
                  index: 2,
                  state: 'active',
                  event: 'afterTurn',
                  command: 'echo err',
                  fingerprint: 'b',
                },
              ],
            },
            {
              source: 'project',
              path: '/p/.cairn/hooks.json',
              displayPath: '.cairn/hooks.json',
              loaded: false,
              entries: [],
            },
          ],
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

    const fallbackStore = createStore<Record<string, unknown>>(() => ({
      activeSessionId: 's-missing',
      sessions: [{ sessionId: 's-missing', projectPath: '/other' }],
      projects: [{ projectId: 'p1', name: 'Demo', path: '/p' }],
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={fallbackStore}>
          <HooksSettings
            api={
              {
                request: vi.fn(async (method: string) => {
                  if (method === 'hooks.status') {
                    return {
                      safeMode: false,
                      global: { source: 'global', path: '/g/hooks.json', hooks: [] },
                    }
                  }
                  if (method === 'hooks.list') return { groups: [] }
                  return {}
                }),
              } as never
            }
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('生命周期 Hooks')).toBeTruthy()
  })
})
