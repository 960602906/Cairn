// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import { HookTrustBanner } from './HookTrustBanner.js'

afterEach(cleanup)

const HASH = 'a'.repeat(64)

describe('HookTrustBanner (M14 H-05)', () => {
  it('shows banner for untrusted/changed project hooks, opens review dialog, and trusts current version', async () => {
    const user = userEvent.setup()
    let trustStatus: 'untrusted' | 'changed' | 'trusted' = 'changed'
    const request = vi.fn(async (method: string) => {
      if (method === 'hooks.status') {
        return {
          safeMode: false,
          global: { source: 'global' as const, path: '/g/hooks.json', hooks: [] },
          project: {
            path: '/p/.cairn/hooks.json',
            relPath: '.cairn/hooks.json',
            sha256: HASH,
            trustStatus,
            hooks: [{ id: 'check', event: 'beforeToolCall' as const, command: 'pnpm lint' }],
          },
        }
      }
      if (method === 'hooks.trust') {
        trustStatus = 'trusted'
        return { ok: true as const, trustStatus: 'trusted' as const }
      }
      throw new Error(`unexpected ${method}`)
    })

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <HookTrustBanner projectId="p1" sessionId="s1" api={{ request } as never} />
      </I18nextProvider>,
    )

    expect(await screen.findByTestId('hook-trust-banner')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '查看并决定' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(screen.getByText('pnpm lint')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '信任当前版本' }))
    expect(request).toHaveBeenCalledWith('hooks.trust', { projectId: 'p1', sha256: HASH })
    expect(screen.queryByTestId('hook-trust-banner')).toBeNull()
  })

  it('hides when trusted or none and handles trust failure gracefully', async () => {
    const user = userEvent.setup()
    const request = vi.fn(async (method: string) => {
      if (method === 'hooks.status') {
        return {
          safeMode: false,
          global: { source: 'global' as const, path: '/g/hooks.json', hooks: [] },
          project: {
            path: '/p/.cairn/hooks.json',
            relPath: '.cairn/hooks.json',
            sha256: HASH,
            trustStatus: 'untrusted' as const,
            hooks: [],
          },
        }
      }
      throw new Error('boom')
    })

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <HookTrustBanner projectId="p1" api={{ request } as never} />
      </I18nextProvider>,
    )

    await user.click(await screen.findByRole('button', { name: '查看并决定' }))
    await user.click(screen.getByRole('button', { name: '信任当前版本' }))
    expect(await screen.findAllByText('没能保存项目 Hooks 信任状态，请重试。')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '保持禁用' }))
    cleanup()

    // status fetch error + no api + hook without id
    const errReq = vi.fn(async () => {
      throw new Error('offline')
    })
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <HookTrustBanner projectId="p1" api={{ request: errReq } as never} />
      </I18nextProvider>,
    )
    expect(container.querySelector('[data-testid="hook-trust-banner"]')).toBeNull()
    cleanup()

    const noIdReq = vi.fn(async () => ({
      safeMode: false,
      global: { source: 'global' as const, path: '/g/hooks.json', hooks: [] },
      project: {
        path: '/p/.cairn/hooks.json',
        relPath: '.cairn/hooks.json',
        sha256: HASH,
        trustStatus: 'untrusted' as const,
        hooks: [{ event: 'stop' as const, command: 'pnpm test' }],
      },
    }))
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <HookTrustBanner projectId="p1" api={{ request: noIdReq } as never} />
      </I18nextProvider>,
    )
    await user.click(await screen.findByRole('button', { name: '查看并决定' }))
    expect(await screen.findByText('pnpm test')).toBeTruthy()
    cleanup()

    // no api (window.cairn undefined) returns null cleanly
    const { container: noApiContainer } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <HookTrustBanner projectId="p1" />
      </I18nextProvider>,
    )
    expect(noApiContainer.querySelector('[data-testid="hook-trust-banner"]')).toBeNull()
  })
})
