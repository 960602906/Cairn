/**
 * 设置页「Hooks」：只读展示 hooks.json，支持按条目启用/停用与打开配置文件。
 */
import { RefreshCw, Webhook } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HookSettingsEntry, HookSettingsGroup, HookSettingsView } from '@cairn/protocol'
import { getMainApi } from '../api.js'
import { useSessionStore } from '../store-context.js'
import { Button, Spinner, Switch, cn } from '../ui/index.js'
import { SettingsEmpty, SettingsGroup } from './Field.js'
import { SettingsHeader } from './SettingsPage.js'
import { useSettingsData } from './settings-data-cache.js'
import { hookEntryDetail, hookEventLabel } from './hooks-settings-model.js'

async function loadHooks(sessionId: string | undefined): Promise<HookSettingsView | undefined> {
  return getMainApi()?.request('hooks.list', sessionId ? { sessionId } : {})
}

function HookRow({
  entry,
  group,
  busy,
  onToggle,
}: {
  readonly entry: HookSettingsEntry
  readonly group: HookSettingsGroup
  readonly busy: boolean
  readonly onToggle: (entry: HookSettingsEntry, enabled: boolean) => void
}) {
  const { t } = useTranslation('settings')
  if (entry.state === 'skipped') {
    return (
      <div className="rounded-item border border-danger/20 bg-danger-soft px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-pill bg-danger/15 px-2 py-0.5 text-caption font-medium text-danger">
            {t('hooks.skipped.badge')}
          </span>
          <span className="text-note text-danger">
            {t('hooks.skipped.message', { index: entry.index })}
            {entry.skipReason ? ` ${entry.skipReason}` : ''}
          </span>
        </div>
      </div>
    )
  }

  const switchDisabled =
    busy ||
    entry.fingerprint === undefined ||
    entry.state === 'not_loaded' ||
    (group.source === 'project' && !group.loaded)

  const statusLabel =
    entry.state === 'not_loaded'
      ? t('hooks.status.notLoaded')
      : entry.state === 'disabled'
        ? t('hooks.status.disabled')
        : undefined

  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-item border border-hair bg-paper px-4 py-3 sm:flex-row sm:items-center sm:gap-4',
        entry.state === 'disabled' || entry.state === 'not_loaded' ? 'opacity-80' : undefined,
      )}
    >
      <span className="shrink-0 self-start rounded-pill bg-sunk px-2 py-1 text-caption font-medium text-fg2">
        {hookEventLabel(entry.event, t)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-ui text-fg">{entry.command}</p>
        <p className="mt-1 text-note leading-relaxed text-muted">{hookEntryDetail(entry, t)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
        {statusLabel && (
          <span
            className={cn(
              'text-caption',
              entry.state === 'not_loaded' ? 'text-warn' : 'text-muted',
            )}
          >
            {statusLabel}
          </span>
        )}
        <Switch
          checked={entry.enabled !== false && entry.state === 'active'}
          disabled={switchDisabled}
          aria-label={t('hooks.toggle', { command: entry.command ?? entry.hookId })}
          onCheckedChange={(checked) => onToggle(entry, checked)}
        />
      </div>
    </div>
  )
}

function HookGroupSection({
  group,
  projectTitle,
  busy,
  onOpenFile,
  onToggle,
}: {
  readonly group: HookSettingsGroup
  readonly projectTitle?: string
  readonly busy: boolean
  readonly onOpenFile: (source: HookSettingsGroup['source']) => void
  readonly onToggle: (entry: HookSettingsEntry, enabled: boolean) => void
}) {
  const { t } = useTranslation('settings')
  const title =
    group.source === 'global'
      ? t('hooks.group.global')
      : t('hooks.group.project', { name: projectTitle ?? t('hooks.group.projectFallback') })
  const untrusted = group.blockedReason === 'untrusted'
  const safeMode = group.blockedReason === 'safe_mode'

  return (
    <SettingsGroup
      title={title}
      action={
        <Button type="button" size="sm" variant="ghost" onClick={() => onOpenFile(group.source)}>
          {t('hooks.openFile')}
        </Button>
      }
    >
      <p className="-mt-2 font-mono text-caption text-muted">{group.displayPath}</p>
      {untrusted && (
        <p className="rounded-item border border-warn/25 bg-warn-soft px-3 py-2 text-note text-warn">
          {t('hooks.warning.untrusted')}
        </p>
      )}
      {safeMode && (
        <p className="rounded-item border border-warn/25 bg-warn-soft px-3 py-2 text-note text-warn">
          {t('hooks.warning.safeMode')}
        </p>
      )}
      {group.entries.length === 0 ? (
        <SettingsEmpty
          icon={<Webhook />}
          title={t('hooks.empty.title')}
          description={t('hooks.empty.hint')}
        />
      ) : (
        <div className="flex flex-col gap-2">
          {group.entries.map((entry) => (
            <HookRow
              key={entry.hookId}
              entry={entry}
              group={group}
              busy={busy}
              onToggle={onToggle}
            />
          ))}
        </div>
      )}
    </SettingsGroup>
  )
}

export function HooksSettings() {
  const { t } = useTranslation('settings')
  const sessionId = useSessionStore((s) => s.activeSessionId)
  const fetchView = useCallback(() => loadHooks(sessionId), [sessionId])
  const { value: view, failed, reload } = useSettingsData('settings:hooks', fetchView)
  const [busy, setBusy] = useState(false)

  const onRefresh = () => void reload()

  const onOpenFile = (source: HookSettingsGroup['source']) => {
    void getMainApi()?.request('hooks.revealFile', {
      ...(sessionId ? { sessionId } : {}),
      source,
    })
  }

  const onToggle = async (entry: HookSettingsEntry, enabled: boolean) => {
    if (!entry.fingerprint) return
    setBusy(true)
    try {
      await getMainApi()?.request('hooks.setEnabled', {
        ...(sessionId ? { sessionId } : {}),
        hookId: entry.hookId,
        fingerprint: entry.fingerprint,
        enabled,
      })
      await reload()
    } finally {
      setBusy(false)
    }
  }

  const data: HookSettingsView | undefined = view

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <SettingsHeader
          icon={<Webhook />}
          title={t('section.hooks.title')}
          description={t('section.hooks.description')}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="shrink-0"
          onClick={onRefresh}
        >
          <RefreshCw className={cn(busy && 'animate-spin')} />
          {t('hooks.refresh')}
        </Button>
      </div>

      {failed && <p className="text-ui text-danger">{t('hooks.loadFailed')}</p>}

      {!failed && data === undefined && (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      )}

      {data?.groups.map((group) => (
        <HookGroupSection
          key={group.source}
          group={group}
          {...(data.projectName ? { projectTitle: data.projectName } : {})}
          busy={busy}
          onOpenFile={onOpenFile}
          onToggle={onToggle}
        />
      ))}

      <p className="text-note leading-relaxed text-muted">{t('hooks.footer')}</p>
    </div>
  )
}
