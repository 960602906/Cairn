// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { ChannelConfig } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { ChannelsSettings } from './ChannelsSettings.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ChannelsSettings disabled channel', () => {
  it('disables test send when the channel is off', async () => {
    const channels: ChannelConfig[] = [
      {
        channelId: 'ch-off',
        type: 'webhook',
        name: 'Off Hook',
        enabled: false,
        events: ['approval.requested'],
        endpointUrl: 'https://hooks.example.com/off',
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    const request = vi.fn(async (method: string) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels, recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      return {}
    })

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('channel-row-ch-off')).toBeTruthy()
    })
    expect((screen.getByRole('button', { name: '测试发送' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })
})
