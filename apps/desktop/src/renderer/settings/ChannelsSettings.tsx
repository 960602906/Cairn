/**
 * 设置页「通知与通道（Channels）」面板（ADR-0073，M16-02 / M16-03）。
 */
import { Bell, PauseCircle, Send, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  EventTypes,
  type ChannelConfig,
  type ChannelDeliveryLog,
  type ChannelEventType,
  type ChannelType,
  type RemoteControlStatus,
} from '@cairn/protocol'
import { getMainApi, type MainApi } from '../api.js'
import { Button, cn } from '../ui/index.js'
import { inputClass, SettingsCard } from './Field.js'
import { SettingsHeader } from './SettingsPage.js'

const ALL_EVENTS: readonly ChannelEventType[] = [
  EventTypes.APPROVAL_REQUESTED,
  'goal.completed',
  'goal.failed',
  'schedule.finished',
  'run.failed',
]

const CHANNEL_TYPES: readonly ChannelType[] = ['webhook', 'telegram', 'slack', 'feishu']

function defaultEventsForType(type: ChannelType): ChannelEventType[] {
  return type === 'webhook' ? [...ALL_EVENTS] : [EventTypes.APPROVAL_REQUESTED, 'schedule.finished']
}

export interface ChannelsSettingsProps {
  readonly api?: MainApi
}

export function ChannelsSettings({ api }: ChannelsSettingsProps) {
  const { t } = useTranslation('settings')
  const typeId = useId()
  const [safeMode, setSafeMode] = useState(false)
  const [remote, setRemote] = useState<RemoteControlStatus>({ paused: false, activeTokens: 0 })
  const [channels, setChannels] = useState<ChannelConfig[]>([])
  const [deliveries, setDeliveries] = useState<ChannelDeliveryLog[]>([])
  const [channelType, setChannelType] = useState<ChannelType>('webhook')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [allowedSenders, setAllowedSenders] = useState('')
  const [selectedEvents, setSelectedEvents] = useState<ChannelEventType[]>(
    defaultEventsForType('webhook'),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const client = api ?? getMainApi()
    if (!client) return
    try {
      const [listRes, remoteRes] = await Promise.all([
        client.request('channels.list', {}),
        client.request('channels.remoteStatus', {}),
      ])
      setSafeMode(listRes.safeMode)
      setChannels(listRes.channels)
      setDeliveries(listRes.recentDeliveries)
      setRemote(remoteRes)
    } catch {
      setError(t('channels.error.load'))
    }
  }, [api, t])

  useEffect(() => {
    void load()
  }, [load])

  const toggleEvent = (event: ChannelEventType) => {
    setSelectedEvents((prev) =>
      prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event],
    )
  }

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault()
    const client = api ?? getMainApi()
    if (!client || !name.trim()) return
    setBusy(true)
    setError(null)
    try {
      const channelId = crypto.randomUUID()
      const secretRef =
        secret.trim().length > 0 || channelType !== 'webhook' ? `channel-${channelId}` : undefined
      if (secretRef && secret.trim()) {
        await client.request('credentials.set', { ref: secretRef, secret: secret.trim() })
      }
      const allowedSenderIds =
        allowedSenders.trim().length > 0
          ? allowedSenders
              .split(/[,;\s]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined
      await client.request('channels.upsert', {
        channelId,
        type: channelType,
        name: name.trim(),
        enabled: true,
        events: selectedEvents.length > 0 ? selectedEvents : [...defaultEventsForType(channelType)],
        ...(url.trim() ? { endpointUrl: url.trim() } : {}),
        ...(secretRef ? { secretRef } : {}),
        ...(allowedSenderIds ? { allowedSenderIds } : {}),
      })
      setName('')
      setUrl('')
      setSecret('')
      setAllowedSenders('')
      setSelectedEvents(defaultEventsForType(channelType))
      await load()
    } catch {
      setError(t('channels.error.save'))
    } finally {
      setBusy(false)
    }
  }

  const handleToggleEnabled = async (channel: ChannelConfig) => {
    const client = api ?? getMainApi()
    if (!client) return
    await client.request('channels.upsert', {
      channelId: channel.channelId,
      type: channel.type,
      name: channel.name,
      enabled: !channel.enabled,
      events: [...channel.events],
      ...(channel.endpointUrl ? { endpointUrl: channel.endpointUrl } : {}),
      ...(channel.secretRef ? { secretRef: channel.secretRef } : {}),
      ...(channel.allowedSenderIds ? { allowedSenderIds: [...channel.allowedSenderIds] } : {}),
      ...(channel.projectIds ? { projectIds: [...channel.projectIds] } : {}),
    })
    await load()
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

  const handleRemotePause = async (paused: boolean) => {
    const client = api ?? getMainApi()
    if (!client) return
    const next = await client.request('channels.setRemotePaused', { paused })
    setRemote(next)
  }

  const needsEndpoint = channelType === 'webhook' || channelType === 'feishu'
  const needsSecret = channelType !== 'webhook'
  const canSubmit =
    name.trim().length > 0 &&
    (channelType !== 'webhook' || url.trim().length > 0) &&
    (channelType !== 'feishu' || url.trim().length > 0) &&
    (channelType === 'webhook' || secret.trim().length > 0)

  return (
  <section className="flex flex-col gap-6" aria-label={t('section.channels.title')}>
    <SettingsHeader
      icon={<Bell />}
      title={t('section.channels.title')}
      description={t('section.channels.description')}
    />

    <SettingsCard>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-item border border-line bg-paper px-3 py-2">
          <div className="min-w-0">
            <p className="text-ui font-medium text-fg">{t('channels.remote.title')}</p>
            <p className="text-note text-muted">{t('channels.remote.hint')}</p>
            <p className="text-caption text-faint">
              {t('channels.remote.activeTokens', { count: remote.activeTokens })}
            </p>
          </div>
          <Button
            type="button"
            variant={remote.paused ? 'primary' : 'ghost'}
            size="sm"
            onClick={() => void handleRemotePause(!remote.paused)}
          >
            <PauseCircle className="size-3.5" />
            {remote.paused ? t('channels.remote.resume') : t('channels.remote.pause')}
          </Button>
        </div>

        {safeMode && (
          <div className="rounded-item bg-warn-soft px-3 py-2 text-note text-fg">
            {t('channels.safeModeBanner')}
          </div>
        )}

        <form onSubmit={(e) => void handleAdd(e)} className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <label htmlFor={typeId} className="sr-only">
              {t('channels.form.typeLabel')}
            </label>
            <select
              id={typeId}
              value={channelType}
              onChange={(e) => {
                const next = e.target.value as ChannelType
                setChannelType(next)
                setSelectedEvents(defaultEventsForType(next))
              }}
              className={cn(inputClass, 'w-44')}
            >
              {CHANNEL_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`channels.type.${type}`)}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('channels.form.namePlaceholder')}
              aria-label={t('channels.form.nameLabel')}
              className={cn(inputClass, 'min-w-[10rem] flex-1')}
            />
          </div>
          {needsEndpoint && (
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t(`channels.form.urlPlaceholder.${channelType}`)}
              aria-label={t('channels.form.urlLabel')}
              className={cn(inputClass, 'font-mono text-ui')}
            />
          )}
          {channelType === 'telegram' && !needsEndpoint && (
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t('channels.form.urlPlaceholder.telegramOptional')}
              aria-label={t('channels.form.apiBaseLabel')}
              className={cn(inputClass, 'font-mono text-ui')}
            />
          )}
          {needsSecret && (
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={t(`channels.form.secretPlaceholder.${channelType}`)}
              aria-label={t('channels.form.secretLabel')}
              className={cn(inputClass, 'font-mono text-ui')}
              autoComplete="off"
            />
          )}
          {(channelType === 'telegram' ||
            channelType === 'slack' ||
            channelType === 'feishu') && (
            <input
              type="text"
              value={allowedSenders}
              onChange={(e) => setAllowedSenders(e.target.value)}
              placeholder={t('channels.form.allowedSendersPlaceholder')}
              aria-label={t('channels.form.allowedSendersLabel')}
              className={cn(inputClass, 'font-mono text-ui')}
            />
          )}
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-note font-medium text-fg2">{t('channels.form.events')}</legend>
            <div className="flex flex-wrap gap-2">
              {ALL_EVENTS.map((eventType) => (
                <label
                  key={eventType}
                  className="flex items-center gap-1.5 rounded-item border border-line px-2 py-1 text-caption"
                >
                  <input
                    type="checkbox"
                    checked={selectedEvents.includes(eventType)}
                    onChange={() => toggleEvent(eventType)}
                  />
                  <span className="font-mono">{eventType}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" variant="primary" size="sm" disabled={busy || !canSubmit}>
            {t('channels.form.add')}
          </Button>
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
                className="flex flex-col gap-2 rounded-item border border-line bg-paper px-3 py-2"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-fg">{ch.name}</span>
                      <span className="rounded-pill bg-sunk px-2 py-0.5 text-caption text-muted">
                        {t(`channels.type.${ch.type}`)}
                      </span>
                      {!ch.enabled && (
                        <span className="text-caption text-warn">{t('channels.disabled')}</span>
                      )}
                    </div>
                    {ch.endpointUrl && (
                      <div className="truncate font-mono text-caption text-muted">
                        {ch.endpointUrl}
                      </div>
                    )}
                    {ch.allowedSenderIds && ch.allowedSenderIds.length > 0 && (
                      <div className="text-caption text-muted">
                        {t('channels.allowedSenders', {
                          ids: ch.allowedSenderIds.join(', '),
                        })}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <label className="flex items-center gap-1 text-caption text-muted">
                      <input
                        type="checkbox"
                        checked={ch.enabled}
                        onChange={() => void handleToggleEnabled(ch)}
                        aria-label={t('channels.action.enable')}
                      />
                      {t('channels.action.enable')}
                    </label>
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
      </div>
    </SettingsCard>
  </section>
  )
}