// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { HooksSettings } from './HooksSettings.js'
import { clearSettingsData } from './settings-data-cache.js'

const request = vi.fn()

vi.mock('../api.js', () => ({
  getMainApi: () => ({ request }),
}))

vi.mock('../store-context.js', () => ({
  useSessionStore: (selector: (state: { activeSessionId: string }) => unknown) =>
    selector({ activeSessionId: 's1' }),
}))

afterEach(cleanup)
beforeEach(() => {
  clearSettingsData()
  request.mockReset()
  request.mockImplementation(async (method: string) => {
    if (method === 'hooks.list') {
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
    return {}
  })
})

function renderHooks() {
  const i18n = createI18n('zh-CN')
  return render(
    <I18nextProvider i18n={i18n}>
      <HooksSettings />
    </I18nextProvider>,
  )
}

describe('HooksSettings', () => {
  it('shows a load failure message', async () => {
    request.mockRejectedValueOnce(new Error('read failed'))
    renderHooks()
    await waitFor(() => expect(screen.getByText('无法读取 Hooks 配置，请稍后重试。')).toBeTruthy())
  })

  it('renders groups, untrusted warning and refreshes on demand', async () => {
    renderHooks()
    await waitFor(() => {
      expect(screen.getByText('pnpm exec prettier --write')).toBeTruthy()
    })
    expect(screen.getByText(/尚未信任/)).toBeTruthy()
    expect(screen.getByText('未加载')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(request.mock.calls.filter(([method]) => method === 'hooks.list').length).toBeGreaterThan(
      1,
    )
  })

  it('shows skipped banner, empty project group and safe-mode warning', async () => {
    request.mockImplementation(async (method: string) => {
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
    expect(screen.getAllByText(/安全模式/).length).toBeGreaterThan(0)
    expect(screen.getByText('已跳过')).toBeTruthy()
  })

  it('shows disabled status on trusted project hooks', async () => {
    request.mockImplementation(async (method: string) => {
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
