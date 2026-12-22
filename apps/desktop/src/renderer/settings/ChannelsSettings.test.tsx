// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { ChannelConfig, ChannelDeliveryLog } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { ChannelsSettings } from './ChannelsSettings.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ChannelsSettings (ADR-0073, M16-02)', () => {
  it('adds, tests, lists deliveries, toggles remote pause, and removes a webhook channel', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'ch-1' })
    let channels: ChannelConfig[] = []
    let deliveries: ChannelDeliveryLog[] = []
    let remotePaused = false

    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels, recentDeliveries: deliveries }
      }
      if (method === 'channels.remoteStatus') {
        return { paused: remotePaused, activeTokens: remotePaused ? 0 : 1 }
      }
      if (method === 'channels.setRemotePaused') {
        remotePaused = Boolean(params['paused'])
        return { paused: remotePaused, activeTokens: 0 }
      }
      if (method === 'channels.upsert') {
        const channelId = String(params['channelId'] ?? 'ch-1')
        const existing = channels.find((c) => c.channelId === channelId)
        const ch: ChannelConfig = {
          channelId,
          type: (params['type'] as ChannelConfig['type']) ?? existing?.type ?? 'webhook',
          name: String(params['name'] ?? existing?.name ?? ''),
          enabled: Boolean(params['enabled']),
          events:
            (params['events'] as ChannelConfig['events']) ??
            existing?.events ??
            (['approval.requested'] as ChannelConfig['events']),
          endpointUrl: String(params['endpointUrl'] ?? existing?.endpointUrl ?? ''),
          createdAt: existing?.createdAt ?? 1,
          updatedAt: 2,
        }
        channels = [ch]
        return { channel: ch }
      }
      if (method === 'channels.test') {
        const log: ChannelDeliveryLog = {
          deliveryId: 'd-1',
          channelId: 'ch-1',
          eventType: 'channels.test',
          ok: true,
          statusCode: 200,
          deliveredAt: 2,
        }
        deliveries = [log]
        return { delivery: log }
      }
      if (method === 'channels.remove') {
        channels = []
        return { ok: true }
      }
      return {}
    })

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText('暂未配置任何外部通知通道。')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'Ops Hook' } })
    fireEvent.change(screen.getByLabelText('Webhook URL'), {
      target: { value: 'https://hooks.example.com/cairn' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))

    await waitFor(() => {
      expect(screen.getByTestId('channel-row-ch-1')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '暂停所有远程控制' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('channels.setRemotePaused', { paused: true })
    })

    fireEvent.click(screen.getByRole('button', { name: '测试发送' }))
    await waitFor(() => {
      expect(screen.getByText('200 已送达')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '删除通道' }))
    await waitFor(() => {
      expect(screen.getByText('暂未配置任何外部通知通道。')).toBeTruthy()
    })
  })

  it('reloads after a transient list error', async () => {
    let fail = true
    const request = vi.fn(async (method: string, _params?: Record<string, unknown>) => {
      if (fail) throw new Error('boom')
      if (method === 'channels.list') {
        return {
          safeMode: false,
          channels: [
            {
              channelId: 'ch-2',
              type: 'webhook',
              name: 'X',
              enabled: true,
              events: ['run.failed'],
              endpointUrl: 'https://x',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          recentDeliveries: [
            {
              deliveryId: 'd-2',
              channelId: 'ch-2',
              eventType: 'run.failed',
              ok: false,
              deliveredAt: 3,
            },
          ],
        }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      return {}
    })

    const { rerender } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings
          api={
            {
              request: (method: string, params?: Record<string, unknown>) =>
                request(method, params as Record<string, unknown>),
            } as unknown as MainApi
          }
        />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })

    fail = false
    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings
          api={
            {
              request: (method: string, params?: Record<string, unknown>) =>
                request(method, params as Record<string, unknown>),
            } as unknown as MainApi
          }
        />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('channel-row-ch-2')).toBeTruthy()
      expect(screen.getByText('失败')).toBeTruthy()
    })
  })
})
