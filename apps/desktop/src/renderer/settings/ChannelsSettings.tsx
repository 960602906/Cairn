/**
 * 设置页「通知与通道（Channels）」面板（ADR-0073，M16-02）：
 * 管理出站签名 Webhook 通道、订阅事件、连通测试与最近 20 条投递记录。
 */
import { Bell, Send, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  EventTypes,
  type ChannelConfig,
  type ChannelDeliveryLog,
  type ChannelEventType,
} from '@cairn/protocol'
import { getMainApi, type MainApi } from '../api.js'
import { Button, cn } from '../ui/index.js'
import { inputClass, SettingsCard } from './Field.js'

const ALL_EVENTS: readonly ChannelEventType[] = [
  EventTypes.APPROVAL_REQUESTED,
  'goal.completed',
  'goal.failed',
  'schedule.finished',
  'run.failed',
]

export interface ChannelsSettingsProps {
  readonly api?: MainApi
}

export function ChannelsSettings({ api }: ChannelsSettingsProps) {
  const { t } = useTranslation('settings')
  const [safeMode, setSafeMode] = useState(false)
  const [channels, setChannels] = useState<ChannelConfig[]>([])
  const [deliveries, setDeliveries] = useState<ChannelDeliveryLog[]>([])
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const client = api ?? getMainApi()
    if (!client) return
    try {
      const res = await client.request('channels.list', {})
      setSafeMode(res.safeMode)
      setChannels(res.channels)
      setDeliveries(res.recentDeliveries)
    } catch {
      setError(t('channels.error.load'))
    }
  }, [api, t])

  useEffect(() => {
    void load()
  }, [load])

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault()
    const client = api ?? getMainApi()
    if (!client || !name.trim() || !url.trim()) return
    setBusy(true)
    setError(null)
    try {
      await client.request('channels.upsert', {
        type: 'webhook',
        name: name.trim(),
        enabled: true,
        events: [...ALL_EVENTS],
        endpointUrl: url.trim(),
      })
      setName('')
      setUrl('')
      await load()
    } catch {
      setError(t('channels.error.save'))
    } finally {
      setBusy(false)
    }
  }

  const handleTest = async (channelId: string) => {
    const client = api ?? getMainApi()
    if (!client) return
    setError(null)
    try {
      await client.request('channels.test', { channelId })
      await load()
    } catch {
      setError(t('channels.error.test'))
    }
  }

  const handleRemove = async (channelId: string) => {
    const client = api ?? getMainApi()
    if (!client) return
    await client.request('channels.remove', { channelId })
    await load()
  }

  return (
    <SettingsCard aria-label={t('channels.title')}>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Bell className="size-4 text-fg2" />
          <h3 className="text-heading text-fg">{t('channels.title')}</h3>
        </div>
        <p className="text-note text-muted">{t('channels.hint')}</p>
      </div>

      {safeMode && (
        <div className="rounded-item bg-warn-soft px-3 py-2 text-note text-fg">
          {t('channels.safeModeBanner')}
        </div>
      )}

      <form onSubmit={(e) => void handleAdd(e)} className="flex flex-col gap-2">
        <div className="flex gap-2 max-[640px]:flex-col">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('channels.form.namePlaceholder')}
            aria-label={t('channels.form.nameLabel')}
            className={cn(inputClass, 'w-44 max-[640px]:w-full')}
          />
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t('channels.form.urlPlaceholder')}
            aria-label={t('channels.form.urlLabel')}
            className={cn(inputClass, 'flex-1 font-mono text-ui')}
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={busy || !name.trim() || !url.trim()}
          >
            {t('channels.form.add')}
          </Button>
        </div>
      </form>

      {error && (
        <p role="alert" className="text-note text-danger">
          {error}
        </p>
      )}

      {channels.length === 0 ? (
        <p className="text-note text-muted">{t('channels.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {channels.map((ch) => (
            <li
              key={ch.channelId}
              data-testid={`channel-row-${ch.channelId}`}
              className="flex items-center justify-between gap-3 rounded-item border border-line bg-paper px-3 py-2"
            >
              <div className="min-w-0">
                <div className="font-medium text-fg">{ch.name}</div>
                {ch.endpointUrl && (
                  <div className="truncate font-mono text-caption text-muted">{ch.endpointUrl}</div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleTest(ch.channelId)}
                >
                  <Send className="size-3.5" />
                  {t('channels.action.test')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={t('channels.action.remove')}
                  onClick={() => void handleRemove(ch.channelId)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {deliveries.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-note font-medium text-fg2">{t('channels.deliveries.title')}</h4>
          <ul className="flex flex-col gap-1 text-caption">
            {deliveries.slice(0, 5).map((d) => (
              <li key={d.deliveryId} className="flex items-center justify-between text-muted">
                <span className="font-mono">{d.eventType}</span>
                <span className={d.ok ? 'text-ok' : 'text-danger'}>
                  {d.ok ? t('channels.deliveries.ok') : t('channels.deliveries.failed')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SettingsCard>
  )
}
