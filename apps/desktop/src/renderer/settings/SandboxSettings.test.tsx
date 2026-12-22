// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { SandboxStatus, Settings, SettingsPatch } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { clearSettingsData } from './settings-data-cache.js'
import { SandboxSettings } from './SandboxSettings.js'

afterEach(cleanup)
beforeEach(clearSettingsData)

function makeStatus(overrides: Partial<SandboxStatus> = {}): SandboxStatus {
  return {
    platform: 'darwin',
    mechanism: 'seatbelt',
    policy: { profile: 'workspace-write', network: 'allowlist' },
    unavailable: 'ask',
    capability: {
      available: true,
      supported: true,
      mechanism: 'seatbelt',
      networkIsolated: true,
      checks: {
        restrictedToken: false,
        lowIntegrity: false,
        jobObject: false,
        appContainer: false,
        seatbelt: true,
      },
    },
    ...overrides,
  }
}

function renderSandbox(
  initial: Partial<Settings>,
  statusResult: SandboxStatus | 'reject' | 'invalid',
) {
  let settings: Settings = { locale: 'zh-CN', providers: [], ...initial }
  const updates: SettingsPatch[] = []
  const api = {
    request: vi.fn(async (method: string, params?: unknown) => {
      if (method === 'settings.get') return settings
      if (method === 'settings.update') {
        const patch = params as SettingsPatch
        updates.push(patch)
        settings = { ...settings, ...patch } as Settings
        return settings
      }
      if (method === 'sandbox.status') {
        if (statusResult === 'reject') throw new Error('probe failed')
        if (statusResult === 'invalid') return { bad: true }
        return statusResult
      }
      return {}
    }),
    on: vi.fn(() => () => undefined),
  } as unknown as MainApi

  const store = createSessionStore(api)
  store.setState({ settings })
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <SandboxSettings />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { store, updates }
}

describe('SandboxSettings & AllowlistDomainsField (M15-07)', () => {
  it('renders allowlist presets/textarea, toggles presets on & off, edits custom domains, and switches profile/network/unavailable', async () => {
    const { updates } = renderSandbox(
      {
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'allowlist',
        sandboxAllowedDomains: ['registry.npmjs.org'],
        sandboxUnavailable: 'ask',
      },
      makeStatus(),
    )

    await waitFor(() => {
      expect(screen.getByTestId('sandbox-capability').getAttribute('data-sandbox-available')).toBe(
        'true',
      )
    })

    // Toggle 'npm' preset on -> adds preset domains
    const npmBtn = screen.getByRole('button', { name: 'npm' })
    fireEvent.click(npmBtn)
    await waitFor(() => {
      expect(updates.some((u) => u.sandboxAllowedDomains?.includes('*.npmjs.org'))).toBe(true)
    })

    // Toggle 'npm' preset off -> removes preset domains
    fireEvent.click(npmBtn)
    await waitFor(() => {
      expect(updates.at(-1)?.sandboxAllowedDomains).toEqual([])
    })

    // Edit textarea with multiline domains (including blank lines)
    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'api.github.com\n\n  *.npmjs.org  \n' } })
    await waitFor(() => {
      expect(updates.at(-1)?.sandboxAllowedDomains).toEqual(['api.github.com', '*.npmjs.org'])
    })

    // Switch profile, network, and unavailable segmented controls
    const radios = screen.getAllByRole('radio')
    fireEvent.click(radios[0]!)
    fireEvent.click(radios[3]!)
    fireEvent.click(radios[7]!)
    await waitFor(() => {
      expect(updates.some((u) => u.sandboxProfile === 'read-only')).toBe(true)
      expect(updates.some((u) => u.sandboxNetwork === 'none')).toBe(true)
      expect(updates.some((u) => u.sandboxUnavailable === 'deny')).toBe(true)
    })
  })

  it('renders Linux landlock, Windows appcontainer fallback, unsupported platform, and failed probe states', async () => {
    // 1. Linux Landlock
    renderSandbox(
      { sandboxProfile: 'workspace-write', sandboxNetwork: 'none' },
      makeStatus({
        platform: 'linux',
        mechanism: 'landlock',
        capability: {
          available: true,
          supported: true,
          mechanism: 'landlock',
          networkIsolated: true,
          checks: {
            restrictedToken: false,
            lowIntegrity: false,
            jobObject: false,
            appContainer: false,
            landlock: true,
            seccomp: false,
          },
        },
      }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('sandbox-capability').getAttribute('data-sandbox-available')).toBe(
        'true',
      )
    })
    cleanup()
    clearSettingsData()

    // 2. Windows AppContainer fallback to restricted-token (network not isolated)
    renderSandbox(
      { sandboxProfile: 'workspace-write', sandboxNetwork: 'internet' },
      makeStatus({
        platform: 'win32',
        mechanism: 'appcontainer',
        capability: {
          available: true,
          supported: true,
          mechanism: 'restricted-token',
          networkIsolated: false,
          checks: {
            restrictedToken: true,
            lowIntegrity: true,
            jobObject: true,
            appContainer: false,
          },
        },
      }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('sandbox-capability').getAttribute('data-sandbox-available')).toBe(
        'true',
      )
    })
    cleanup()
    clearSettingsData()

    // 3. Unsupported platform (unavailable)
    renderSandbox(
      {},
      makeStatus({
        platform: 'other',
        mechanism: 'restricted-token',
        capability: {
          available: false,
          supported: false,
          mechanism: 'none',
          networkIsolated: false,
          reason: 'sandbox.unsupported',
          checks: {
            restrictedToken: false,
            lowIntegrity: false,
            jobObject: false,
            appContainer: false,
          },
        },
      }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('sandbox-capability').getAttribute('data-sandbox-available')).toBe(
        'false',
      )
    })
    cleanup()
    clearSettingsData()

    // 4. Failed probe
    renderSandbox({}, 'reject')
    await waitFor(() => {
      expect(screen.getByTestId('sandbox-capability')).toBeTruthy()
      expect(screen.getByTestId('sandbox-capability').getAttribute('data-sandbox-available')).toBe(
        null,
      )
    })
  })
})
