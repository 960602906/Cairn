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
  it('renders without a main API client', async () => {
    vi.doUnmock('../api.js')
    vi.resetModules()
    vi.doMock('../api.js', () => ({ getMainApi: () => undefined }))
    const { ChannelsSettings: NoApiChannels } = await import('./ChannelsSettings.js')
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <NoApiChannels />
      </I18nextProvider>,
    )
    expect(screen.getByText('通知与远程控制')).toBeTruthy()
    vi.doUnmock('../api.js')
    vi.resetModules()
  })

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

  it('creates IM channels, edits webhook settings, toggles events, and shows safe mode', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'ch-tg' })
    let channels: ChannelConfig[] = []
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'channels.list') {
        return {
          safeMode: true,
          channels,
          recentDeliveries: [],
        }
      }
      if (method === 'channels.remoteStatus') return { paused: true, activeTokens: 0 }
      if (method === 'channels.setRemotePaused') return { paused: false, activeTokens: 1 }
      if (method === 'credentials.set') return { ok: true }
      if (method === 'channels.upsert') {
        const channelId = String(params['channelId'] ?? 'ch-tg')
        const ch: ChannelConfig = {
          channelId,
          type: (params['type'] as ChannelConfig['type']) ?? 'telegram',
          name: String(params['name'] ?? ''),
          enabled: Boolean(params['enabled']),
          events: (params['events'] as ChannelConfig['events']) ?? [],
          secretRef: String(params['secretRef'] ?? 'channel-ch-tg'),
          allowedSenderIds: params['allowedSenderIds'] as string[] | undefined,
          createdAt: 1,
          updatedAt: 2,
        }
        channels = [ch]
        return { channel: ch }
      }
      if (method === 'channels.test') throw new Error('test fail')
      return {}
    })

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText(/安全模式/)).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '恢复远程控制' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('channels.setRemotePaused', { paused: false })
    })

    fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Telegram' }))
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'TG Ops' } })
    fireEvent.change(screen.getByLabelText('Bot Token 或密钥'), { target: { value: 'token-1' } })
    fireEvent.change(screen.getByLabelText('允许的发送者 ID'), {
      target: { value: '111, 222' },
    })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '运行失败' }))
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))

    await waitFor(() => {
      expect(screen.getByTestId('channel-row-ch-tg')).toBeTruthy()
      expect(screen.getByText('仅通知')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Webhook' }))
    fireEvent.change(screen.getByLabelText('Webhook URL'), {
      target: { value: 'https://hooks.example.com/h' },
    })
    fireEvent.change(screen.getByLabelText('HMAC 签名密钥'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'credentials.set',
        expect.objectContaining({ secret: 'secret' }),
      )
    })

    fireEvent.click(screen.getByRole('button', { name: '测试发送' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Slack' }))
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'Slack' } })
    fireEvent.change(screen.getByLabelText('Bot Token 或密钥'), { target: { value: 'xoxb' } })
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
    await waitFor(() => {
      expect(request.mock.calls.filter(([m]) => m === 'channels.upsert').length).toBeGreaterThan(2)
    })
  })

  it('renders webhook HMAC configured state and active remote control', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'channels.list') {
        return {
          safeMode: false,
          channels: [
            {
              channelId: 'ch-sec',
              type: 'webhook',
              name: 'Signed',
              enabled: true,
              events: ['goal.completed'],
              endpointUrl: 'https://x',
              secretRef: 'channel-ch-sec',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          recentDeliveries: [
            {
              deliveryId: 'd-ok',
              channelId: 'ch-sec',
              eventType: 'goal.completed',
              ok: true,
              deliveredAt: 1_700_000_000_000,
            },
          ],
        }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 3 }
      return {}
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByText('已配置 HMAC 签名密钥')).toBeTruthy()
      expect(screen.getByText('远程审批运行中')).toBeTruthy()
      expect(screen.getByText('3 个活跃审批令牌')).toBeTruthy()
    })
  })

  it('shows security hints, bidirectional mode, and delivery rows', async () => {
    const channels: ChannelConfig[] = [
      {
        channelId: 'ch-wh',
        type: 'webhook',
        name: 'Unsigned',
        enabled: true,
        events: ['run.failed'],
        endpointUrl: 'https://x',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        channelId: 'ch-im',
        type: 'telegram',
        name: 'TG',
        enabled: true,
        events: ['approval.requested', 'schedule.finished'],
        secretRef: 'channel-ch-im',
        allowedSenderIds: ['9'],
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    const request = vi.fn(async (method: string) => {
      if (method === 'channels.list') {
        return {
          safeMode: false,
          channels,
          recentDeliveries: [
            {
              deliveryId: 'd-x',
              channelId: 'missing',
              eventType: 'run.failed',
              ok: false,
              error: 'timeout',
              deliveredAt: 1_700_000_000_000,
            },
          ],
        }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 2 }
      return {}
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByText('未配置 HMAC（未签名投递）')).toBeTruthy()
      expect(screen.getByText('双向审批')).toBeTruthy()
      expect(screen.getByText('missing')).toBeTruthy()
      expect(screen.getByText('timeout')).toBeTruthy()
    })
  })

  it('closes the form on cancel and surfaces save failures', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels: [], recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      if (method === 'channels.upsert') throw new Error('save failed')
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
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'X' } })
    fireEvent.change(screen.getByLabelText('Webhook URL'), {
      target: { value: 'https://hooks.example.com/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByLabelText('通道名称')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'X' } })
    fireEvent.change(screen.getByLabelText('Webhook URL'), {
      target: { value: 'https://hooks.example.com/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })

  it('shows an open allowlist hint for IM channels without sender ids', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'channels.list') {
        return {
          safeMode: false,
          channels: [
            {
              channelId: 'ch-open',
              type: 'slack',
              name: 'Slack',
              enabled: true,
              events: ['schedule.finished'],
              secretRef: 'channel-ch-open',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          recentDeliveries: [],
        }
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
      expect(screen.getByText('未配置发送者白名单')).toBeTruthy()
      expect(screen.getByText('仅通知')).toBeTruthy()
    })
  })

  it('creates a feishu channel with webhook URL and token', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'ch-fs' })
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels: [], recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      if (method === 'credentials.set') return { ok: true }
      if (method === 'channels.upsert') return { channel: params }
      return {}
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
    fireEvent.click(screen.getByRole('tab', { name: '飞书' }))
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'Lark' } })
    fireEvent.change(screen.getByLabelText('Webhook URL'), {
      target: { value: 'https://open.feishu.cn/hook/demo' },
    })
    fireEvent.change(screen.getByLabelText('Bot Token 或密钥'), { target: { value: 't-sec' } })
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'channels.upsert',
        expect.objectContaining({ type: 'feishu' }),
      )
    })
  })

  it('preserves webhook secrets when editing without re-entering the token', async () => {
    const channel: ChannelConfig = {
      channelId: 'ch-edit',
      type: 'webhook',
      name: 'Hook',
      enabled: true,
      events: ['run.failed'],
      endpointUrl: 'https://hooks.example.com/old',
      secretRef: 'channel-ch-edit',
      createdAt: 1,
      updatedAt: 1,
    }
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels: [channel], recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      if (method === 'channels.upsert') {
        return { channel: { ...channel, ...params } }
      }
      return {}
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('channel-row-ch-edit')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'Hook v2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'channels.upsert',
        expect.objectContaining({ secretRef: 'channel-ch-edit', name: 'Hook v2' }),
      )
      expect(request.mock.calls.some(([m]) => m === 'credentials.set')).toBe(false)
    })
  })

  it('saves webhook channels without persisting an empty secret', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'ch-wh2' })
    const upserts: unknown[] = []
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels: [], recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      if (method === 'channels.upsert') {
        upserts.push(params)
        return { channel: params }
      }
      return {}
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
    fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'Hook' } })
    fireEvent.change(screen.getByLabelText('Webhook URL'), {
      target: { value: 'https://hooks.example.com/h' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
    await waitFor(() => {
      expect(upserts.length).toBe(1)
      expect(request.mock.calls.some(([m]) => m === 'credentials.set')).toBe(false)
    })
  })

  it('switches channel type tabs and uses default event sets', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels: [], recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      return {}
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
    fireEvent.click(screen.getByRole('tab', { name: '飞书' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Webhook' }))
    fireEvent.click(screen.getByRole('button', { name: '目标完成' }))
    fireEvent.click(screen.getByRole('button', { name: '运行失败' }))
    expect(screen.getByRole('tab', { name: 'Webhook', selected: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Telegram' }))
    expect(screen.getByLabelText('允许的发送者 ID')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
  })

  it('closes the edit form when the channel being edited is removed', async () => {
    const channel: ChannelConfig = {
      channelId: 'ch-ed',
      type: 'webhook',
      name: 'Edit me',
      enabled: true,
      events: ['run.failed'],
      endpointUrl: 'https://x',
      createdAt: 1,
      updatedAt: 1,
    }
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels: [channel], recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      if (method === 'channels.remove') {
        return { ok: true }
      }
      if (method === 'channels.upsert') {
        return { channel: { ...channel, name: String(params['name']) } }
      }
      return {}
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('channel-row-ch-ed')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.click(screen.getByRole('button', { name: '删除通道' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('通道名称')).toBeNull()
    })
  })

  it('disables test when channel is off and toggles enable switch', async () => {
    const channel: ChannelConfig = {
      channelId: 'ch-off',
      type: 'webhook',
      name: 'Hook',
      enabled: false,
      events: ['run.failed'],
      endpointUrl: 'https://x',
      secretRef: 'channel-ch-off',
      allowedSenderIds: ['u1'],
      projectIds: ['p1'],
      createdAt: 1,
      updatedAt: 1,
    }
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'channels.list') {
        return { safeMode: false, channels: [channel], recentDeliveries: [] }
      }
      if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 0 }
      if (method === 'channels.upsert') {
        channel.enabled = Boolean(params['enabled'])
        return { channel: { ...channel } }
      }
      return {}
    })

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ChannelsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByText('已停用')).toBeTruthy()
    })
    const testBtn = screen.getByRole('button', { name: '测试发送' })
    expect(testBtn).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('switch', { name: '启用' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'channels.upsert',
        expect.objectContaining({ enabled: true }),
      )
    })
  })

  it('handles a disappearing client and covers bidirectional and empty-event saves', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'ch-new' })
    vi.resetModules()
    let current: MainApi | undefined
    vi.doMock('../api.js', () => ({ getMainApi: () => current }))
    try {
      const { ChannelsSettings: DynamicChannels } = await import('./ChannelsSettings.js')
      const channel: ChannelConfig = {
        channelId: 'ch-live',
        type: 'telegram',
        name: 'TG',
        enabled: true,
        events: ['schedule.finished'],
        secretRef: 'channel-ch-live',
        allowedSenderIds: ['1'],
        createdAt: 1,
        updatedAt: 1,
      }
      const upserts: Array<Record<string, unknown>> = []
      const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
        if (method === 'channels.list') {
          return { safeMode: false, channels: [channel], recentDeliveries: [] }
        }
        if (method === 'channels.remoteStatus') return { paused: false, activeTokens: 1 }
        if (method === 'channels.upsert') {
          upserts.push(params)
          return { channel: { ...channel, ...params } }
        }
        if (method === 'credentials.set') return { ok: true }
        if (method === 'channels.setRemotePaused') return { paused: true, activeTokens: 0 }
        return {}
      })
      const client: MainApi = { request } as unknown as MainApi
      current = client
      render(
        <I18nextProvider i18n={createI18n('zh-CN')}>
          <DynamicChannels />
        </I18nextProvider>,
      )
      await waitFor(() => {
        expect(screen.getByTestId('channel-row-ch-live')).toBeTruthy()
      })
      const callsBefore = request.mock.calls.length
      current = undefined
      fireEvent.click(screen.getByRole('switch', { name: '启用' }))
      fireEvent.click(screen.getByRole('button', { name: '测试发送' }))
      fireEvent.click(screen.getByRole('button', { name: '删除通道' }))
      fireEvent.click(screen.getByRole('button', { name: '暂停所有远程控制' }))
      expect(request.mock.calls.length).toBe(callsBefore)

      fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Telegram' }))
      fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'New TG' } })
      fireEvent.change(screen.getByLabelText('Bot Token 或密钥'), { target: { value: 'tok' } })
      fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
      expect(screen.getByLabelText('通道名称')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '取消' }))

      current = client
      fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Telegram' }))
      fireEvent.click(screen.getByRole('button', { name: '审批请求' }))
      fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'Bi TG' } })
      fireEvent.change(screen.getByLabelText('Bot Token 或密钥'), { target: { value: 'tok' } })
      fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
      await waitFor(() => {
        expect(upserts).toHaveLength(1)
      })
      expect(upserts[0]?.['events']).toEqual(['schedule.finished', 'approval.requested'])

      fireEvent.click(screen.getByRole('button', { name: '新增通道' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Telegram' }))
      fireEvent.click(screen.getByRole('button', { name: '审批请求' }))
      fireEvent.click(screen.getByRole('button', { name: '定时任务完成' }))
      fireEvent.change(screen.getByLabelText('通道名称'), { target: { value: 'Empty TG' } })
      fireEvent.change(screen.getByLabelText('Bot Token 或密钥'), { target: { value: 'tok' } })
      fireEvent.click(screen.getByRole('button', { name: '保存通道' }))
      await waitFor(() => {
        expect(upserts).toHaveLength(2)
      })
      expect(upserts[1]?.['events']).toEqual(['approval.requested', 'schedule.finished'])
    } finally {
      vi.doUnmock('../api.js')
      vi.resetModules()
    }
  })
})
