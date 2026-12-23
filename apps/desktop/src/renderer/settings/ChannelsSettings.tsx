/**
 * 设置页「通知与远程控制」（ADR-0073，M16-02 / M16-03）。
 */
import { Bell, Globe, MessageSquare, PauseCircle, Plus, Send, Trash2, Webhook } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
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
import { Button, Switch, cn } from '../ui/index.js'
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

function isImChannel(type: ChannelType): boolean {
  return type === 'telegram' || type === 'slack' || type === 'feishu'
}

function channelMode(ch: ChannelConfig): 'notify' | 'bidirectional' {
  if (!isImChannel(ch.type)) return 'notify'
  return ch.events.includes(EventTypes.APPROVAL_REQUESTED) ? 'bidirectional' : 'notify'
}

function channelIcon(type: ChannelType): ReactNode {
  switch (type) {
    case 'webhook':
      return <Webhook className="size-3.5" />
    case 'telegram':
    case 'slack':
    case 'feishu':
      return <MessageSquare className="size-3.5" />
    default:
      return <Globe className="size-3.5" />
  }
}

function emptyForm(type: ChannelType = 'webhook') {
  return {
    channelType: type,
    name: '',
    url: '',
    secret: '',
    allowedSenders: '',
    selectedEvents: defaultEventsForType(type),
    bidirectional: type !== 'webhook',
  }
}

export interface ChannelsSettingsProps {
  readonly api?: MainApi
}

export function ChannelsSettings({ api }: ChannelsSettingsProps) {
  const { t, i18n } = useTranslation('settings')
  const typeGroupId = useId()
  const [safeMode, setSafeMode] = useState(false)
  const [remote, setRemote] = useState<RemoteControlStatus>({ paused: false, activeTokens: 0 })
  const [channels, setChannels] = useState<ChannelConfig[]>([])
  const [deliveries, setDeliveries] = useState<ChannelDeliveryLog[]>([])
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState(emptyForm())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const channelNameById = useMemo(
    () => new Map(channels.map((c) => [c.channelId, c.name])),
    [channels],
  )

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
      setError(null)
    } catch {
      setError(t('channels.error.load'))
    }
  }, [api, t])

  useEffect(() => {
    void load()
  }, [load])

  const openAddForm = () => {
    setEditingId(null)
    setForm(emptyForm())
    setFormOpen(true)
  }

  const openEditForm = (ch: ChannelConfig) => {
    setEditingId(ch.channelId)
    setForm({
      channelType: ch.type,
      name: ch.name,
      url: ch.endpointUrl ?? '',
      secret: '',
      allowedSenders: (ch.allowedSenderIds ?? []).join(', '),
      selectedEvents: [...ch.events],
      bidirectional: channelMode(ch) === 'bidirectional',
    })
    setFormOpen(true)
  }

  const closeForm = () => {
    setFormOpen(false)
    setEditingId(null)
    setForm(emptyForm())
  }

  const setChannelType = (next: ChannelType) => {
    setForm((prev) => ({
      ...prev,
      channelType: next,
      selectedEvents: defaultEventsForType(next),
      bidirectional: isImChannel(next),
    }))
  }

  const toggleEvent = (event: ChannelEventType) => {
    setForm((prev) => ({
      ...prev,
      selectedEvents: prev.selectedEvents.includes(event)
        ? prev.selectedEvents.filter((e) => e !== event)
        : [...prev.selectedEvents, event],
    }))
  }

  const applyBidirectional = (enabled: boolean, type: ChannelType, events: ChannelEventType[]) => {
    if (!isImChannel(type)) return events
    const has = events.includes(EventTypes.APPROVAL_REQUESTED)
    if (enabled && !has) return [...events, EventTypes.APPROVAL_REQUESTED]
    if (!enabled && has) return events.filter((e) => e !== EventTypes.APPROVAL_REQUESTED)
    return events
  }

  const handleSave = async (event: FormEvent) => {
    event.preventDefault()
    const client = api ?? getMainApi()
    if (!client || !form.name.trim()) return
    setBusy(true)
    setError(null)
    try {
      const channelId = editingId ?? crypto.randomUUID()
      const secretRef =
        form.secret.trim().length > 0 || (isImChannel(form.channelType) && !editingId)
          ? `channel-${channelId}`
          : editingId
            ? channels.find((c) => c.channelId === editingId)?.secretRef
            : form.channelType === 'webhook' && form.secret.trim()
              ? `channel-${channelId}`
              : undefined
      if (secretRef && form.secret.trim()) {
        await client.request('credentials.set', { ref: secretRef, secret: form.secret.trim() })
      }
      const allowedSenderIds =
        form.allowedSenders.trim().length > 0
          ? form.allowedSenders
              .split(/[,;\s]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined
      const events = applyBidirectional(
        form.bidirectional,
        form.channelType,
        form.selectedEvents.length > 0
          ? form.selectedEvents
          : defaultEventsForType(form.channelType),
      )
      await client.request('channels.upsert', {
        channelId,
        type: form.channelType,
        name: form.name.trim(),
        enabled: true,
        events,
        ...(form.url.trim() ? { endpointUrl: form.url.trim() } : {}),
        ...(secretRef ? { secretRef } : {}),
        ...(allowedSenderIds ? { allowedSenderIds } : {}),
      })
      closeForm()
      await load()
    } catch {
      setError(t('channels.error.save'))
    } finally {
      setBusy(false)
    }
  }

  const handleToggleEnabled = async (channel: ChannelConfig, enabled: boolean) => {
    const client = api ?? getMainApi()
    if (!client) return
    await client.request('channels.upsert', {
      channelId: channel.channelId,
      type: channel.type,
      name: channel.name,
      enabled,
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
    if (editingId === channelId) closeForm()
    await client.request('channels.remove', { channelId })
    await load()
  }

  const handleRemotePause = async (paused: boolean) => {
    const client = api ?? getMainApi()
    if (!client) return
    const next = await client.request('channels.setRemotePaused', { paused })
    setRemote(next)
  }

  const needsEndpoint = form.channelType === 'webhook' || form.channelType === 'feishu'
  const needsSecretForNew =
    isImChannel(form.channelType) && !editingId ? form.secret.trim().length > 0 : true
  const canSubmit =
    form.name.trim().length > 0 &&
    needsSecretForNew &&
    (form.channelType !== 'webhook' || form.url.trim().length > 0) &&
    (form.channelType !== 'feishu' || form.url.trim().length > 0)

  const securitySummary = (ch: ChannelConfig) => {
    if (ch.type === 'webhook') {
      return ch.secretRef ? t('channels.row.hmacConfigured') : t('channels.row.hmacMissing')
    }
    const ids = ch.allowedSenderIds ?? []
    return ids.length > 0
      ? t('channels.allowedSenders', { ids: ids.join(', ') })
      : t('channels.row.allowlistOpen')
  }

  return (
    <section className="flex flex-col gap-6" aria-label={t('section.channels.title')}>
      <SettingsHeader
        icon={<Bell />}
        title={t('section.channels.title')}
        description={t('section.channels.description')}
      />

      {safeMode && (
        <div className="rounded-item bg-warn-soft px-3 py-2 text-note text-fg">
          {t('channels.safeModeBanner')}
        </div>
      )}

      {error && (
        <p role="alert" className="text-note text-danger">
          {error}
        </p>
      )}

      <SettingsCard aria-label={t('channels.remote.cardTitle')}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span
              className={cn(
                'mt-1.5 size-2.5 shrink-0 rounded-full',
                remote.paused ? 'bg-warn' : 'bg-ok',
              )}
              aria-hidden
            />
            <div>
              <p className="text-ui font-medium text-fg">
                {remote.paused
                  ? t('channels.remote.statusPaused')
                  : t('channels.remote.statusActive')}
              </p>
              <p className="text-note text-muted">{t('channels.remote.tokenPolicy')}</p>
              <p className="text-caption text-faint">
                {t('channels.remote.activeTokens', { count: remote.activeTokens })}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant={remote.paused ? 'primary' : 'ghost'}
            size="sm"
            onClick={() => void handleRemotePause(!remote.paused)}
          >
            <PauseCircle className="size-3.5" />
            {remote.paused ? t('channels.remote.resume') : t('channels.remote.pauseAll')}
          </Button>
        </div>
      </SettingsCard>

      <SettingsCard aria-label={t('channels.list.cardTitle')}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-heading text-fg">{t('channels.list.cardTitle')}</h3>
          <Button type="button" size="sm" variant="primary" onClick={openAddForm}>
            <Plus className="size-3.5" />
            {t('channels.list.add')}
          </Button>
        </div>
        {channels.length === 0 ? (
          <p className="mt-3 text-note text-muted">{t('channels.empty')}</p>
        ) : (
          <ul className="mt-3 divide-y divide-hair">
            {channels.map((ch) => (
              <li
                key={ch.channelId}
                data-testid={`channel-row-${ch.channelId}`}
                className="flex flex-col gap-2 py-3 first:pt-0"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunk px-2 py-0.5 text-caption text-fg2">
                        {channelIcon(ch.type)}
                        {t(`channels.type.${ch.type}`)}
                      </span>
                      <span className="font-medium text-fg">{ch.name}</span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-caption',
                          channelMode(ch) === 'bidirectional'
                            ? 'bg-accent-soft text-accent'
                            : 'bg-sunk text-fg2',
                        )}
                      >
                        {channelMode(ch) === 'bidirectional'
                          ? t('channels.mode.bidirectional')
                          : t('channels.mode.notify')}
                      </span>
                      {!ch.enabled && (
                        <span className="text-caption text-warn">{t('channels.disabled')}</span>
                      )}
                    </div>
                    <p className="mt-0.5 text-caption text-muted">{securitySummary(ch)}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {ch.events.map((ev) => (
                        <span
                          key={ev}
                          className="rounded-full bg-sunk/80 px-2 py-0.5 font-mono text-caption text-fg2"
                        >
                          {t(`channels.events.${ev}`)}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Switch
                      checked={ch.enabled}
                      onCheckedChange={(checked) => void handleToggleEnabled(ch, checked)}
                      aria-label={t('channels.action.enable')}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!ch.enabled}
                      title={!ch.enabled ? t('channels.action.testDisabled') : undefined}
                      onClick={() => void handleTest(ch.channelId)}
                    >
                      <Send className="size-3.5" />
                      {t('channels.action.test')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => openEditForm(ch)}
                    >
                      {t('channels.action.edit')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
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
      </SettingsCard>

      {formOpen && (
        <SettingsCard
          aria-label={editingId ? t('channels.form.editTitle') : t('channels.form.addTitle')}
        >
          <h3 className="text-heading text-fg">
            {editingId ? t('channels.form.editTitle') : t('channels.form.addTitle')}
          </h3>
          <form onSubmit={(e) => void handleSave(e)} className="mt-3 flex flex-col gap-3">
            <div
              role="tablist"
              aria-labelledby={typeGroupId}
              className="inline-flex flex-wrap gap-0.5 rounded-item bg-sunk p-0.5"
            >
              <span id={typeGroupId} className="sr-only">
                {t('channels.form.typeLabel')}
              </span>
              {CHANNEL_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  role="tab"
                  aria-selected={form.channelType === type}
                  className={cn(
                    'rounded-item px-3 py-1.5 text-caption transition-colors',
                    form.channelType === type
                      ? 'bg-paper font-medium text-fg shadow-1'
                      : 'text-muted hover:text-fg',
                  )}
                  onClick={() => setChannelType(type)}
                >
                  {t(`channels.type.${type}`)}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              placeholder={t('channels.form.namePlaceholder')}
              aria-label={t('channels.form.nameLabel')}
              className={cn(inputClass, 'min-w-[10rem]')}
            />
            {needsEndpoint && (
              <input
                type="url"
                value={form.url}
                onChange={(e) => setForm((p) => ({ ...p, url: e.target.value }))}
                placeholder={t(`channels.form.urlPlaceholder.${form.channelType}`)}
                aria-label={t('channels.form.urlLabel')}
                className={cn(inputClass, 'font-mono text-ui')}
              />
            )}
            {form.channelType === 'telegram' && (
              <input
                type="url"
                value={form.url}
                onChange={(e) => setForm((p) => ({ ...p, url: e.target.value }))}
                placeholder={t('channels.form.urlPlaceholder.telegramOptional')}
                aria-label={t('channels.form.apiBaseLabel')}
                className={cn(inputClass, 'font-mono text-ui')}
              />
            )}
            {(form.channelType === 'webhook' || isImChannel(form.channelType)) && (
              <input
                type="password"
                value={form.secret}
                onChange={(e) => setForm((p) => ({ ...p, secret: e.target.value }))}
                placeholder={
                  form.channelType === 'webhook'
                    ? t('channels.form.hmacPlaceholder')
                    : t(`channels.form.secretPlaceholder.${form.channelType}`)
                }
                aria-label={
                  form.channelType === 'webhook'
                    ? t('channels.form.hmacLabel')
                    : t('channels.form.secretLabel')
                }
                className={cn(inputClass, 'font-mono text-ui')}
                autoComplete="off"
              />
            )}
            {isImChannel(form.channelType) && (
              <>
                <input
                  type="text"
                  value={form.allowedSenders}
                  onChange={(e) => setForm((p) => ({ ...p, allowedSenders: e.target.value }))}
                  placeholder={t('channels.form.allowedSendersPlaceholder')}
                  aria-label={t('channels.form.allowedSendersLabel')}
                  className={cn(inputClass, 'font-mono text-ui')}
                />
                <p className="text-caption text-muted">{t('channels.form.allowlistHint')}</p>
                <label className="flex items-start gap-2 text-note text-fg2">
                  <input
                    type="checkbox"
                    checked={form.bidirectional}
                    onChange={(e) => setForm((p) => ({ ...p, bidirectional: e.target.checked }))}
                  />
                  <span>
                    <span className="font-medium">{t('channels.form.bidirectionalLabel')}</span>
                    <span className="mt-0.5 block text-caption text-muted">
                      {t('channels.form.bidirectionalHint')}
                    </span>
                  </span>
                </label>
              </>
            )}
            <fieldset className="flex flex-col gap-1.5">
              <legend className="text-note font-medium text-fg2">
                {t('channels.form.events')}
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {ALL_EVENTS.map((eventType) => (
                  <button
                    key={eventType}
                    type="button"
                    onClick={() => toggleEvent(eventType)}
                    className={cn(
                      'rounded-full px-2.5 py-1 text-caption transition-colors',
                      form.selectedEvents.includes(eventType)
                        ? 'bg-accent-soft text-accent'
                        : 'bg-sunk text-muted hover:text-fg',
                    )}
                  >
                    {t(`channels.events.${eventType}`)}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={closeForm}>
                {t('channels.form.cancel')}
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={busy || !canSubmit}>
                {t('channels.form.save')}
              </Button>
            </div>
          </form>
        </SettingsCard>
      )}

      <SettingsCard aria-label={t('channels.deliveries.title')}>
        <h3 className="text-heading text-fg">{t('channels.deliveries.title')}</h3>
        {deliveries.length === 0 ? (
          <p className="mt-2 text-note text-muted">{t('channels.deliveries.empty')}</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[32rem] border-collapse text-caption">
              <thead>
                <tr className="border-b border-hair text-left text-muted">
                  <th className="py-1.5 pr-3 font-medium">{t('channels.deliveries.colTime')}</th>
                  <th className="py-1.5 pr-3 font-medium">{t('channels.deliveries.colChannel')}</th>
                  <th className="py-1.5 pr-3 font-medium">{t('channels.deliveries.colEvent')}</th>
                  <th className="py-1.5 pr-3 font-medium">{t('channels.deliveries.colStatus')}</th>
                  <th className="py-1.5 font-medium">{t('channels.deliveries.colSummary')}</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.slice(0, 20).map((d) => (
                  <tr key={d.deliveryId} className="border-b border-hair/60 text-fg2">
                    <td className="py-1.5 pr-3 font-mono tabular text-muted">
                      {new Date(d.deliveredAt).toLocaleString(i18n.language)}
                    </td>
                    <td className="py-1.5 pr-3">
                      {channelNameById.get(d.channelId) ?? d.channelId}
                    </td>
                    <td className="py-1.5 pr-3 font-mono">{t(`channels.events.${d.eventType}`)}</td>
                    <td className="py-1.5 pr-3">
                      {d.ok ? (
                        <span className="text-ok">
                          {t('channels.deliveries.statusOk', { code: d.statusCode ?? 200 })}
                        </span>
                      ) : (
                        <span className="text-danger">{t('channels.deliveries.failed')}</span>
                      )}
                    </td>
                    <td className="max-w-[14rem] truncate py-1.5 text-muted">
                      {d.error ?? d.eventType}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>
    </section>
  )
}
