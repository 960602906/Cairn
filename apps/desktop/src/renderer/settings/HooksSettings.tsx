/**
 * 生命周期 Hooks 设置：M14 信任 / 试运行（hooks.status）+ 列表启用与配置文件（hooks.list）。
 */
import type {
  HookSettingsEntry,
  HookSettingsGroup,
  HookSettingsView,
  HooksStatusResult,
  HooksTestResult,
} from '@cairn/protocol'
import { RefreshCw, ShieldAlert, Webhook } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getMainApi, type MainApi } from '../api.js'
import { useSessionStore } from '../store-context.js'
import { Button, Spinner, Switch, cn } from '../ui/index.js'
import { SettingsEmpty, SettingsGroup } from './Field.js'
import { hookEntryDetail, hookEventLabel } from './hooks-settings-model.js'
import { HooksProjectTrustActions } from './hooks-settings-project-trust.js'
import { HooksTestResultLine } from './hooks-settings-test-result.js'
import { SettingsHeader } from './SettingsPage.js'
import { useSettingsData } from './settings-data-cache.js'

function HookRow({
  entry,
  group,
  busy,
  onToggle,
  canTest,
  testing,
  testResult,
  onTest,
}: {
  readonly entry: HookSettingsEntry
  readonly group: HookSettingsGroup
  readonly busy: boolean
  readonly onToggle: (entry: HookSettingsEntry, enabled: boolean) => void
  readonly canTest: boolean
  readonly testing: boolean
  readonly testResult: HooksTestResult | undefined
  readonly onTest: (() => void) | undefined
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

  const showTest =
    canTest &&
    onTest !== undefined &&
    entry.event !== undefined &&
    entry.command !== undefined &&
    entry.command.length > 0

  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-item border border-hair bg-paper px-4 py-3',
        entry.state === 'disabled' || entry.state === 'not_loaded' ? 'opacity-80' : undefined,
      )}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <span className="shrink-0 self-start rounded-pill bg-sunk px-2 py-1 text-caption font-medium text-fg2">
          {hookEventLabel(entry.event, t)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-ui text-fg">{entry.command}</p>
          <p className="mt-1 text-note leading-relaxed text-muted">{hookEntryDetail(entry, t)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
          {showTest && (
            <Button size="sm" variant="ghost" disabled={testing} onClick={onTest}>
              {testing ? t('hooks.test.running') : t('hooks.test.run')}
            </Button>
          )}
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
      {testResult && <HooksTestResultLine result={testResult} />}
    </div>
  )
}

function HookGroupSection({
  group,
  projectTitle,
  projectStatus,
  statusSafeMode,
  projectId,
  busyTrust,
  busyList,
  testResults,
  testingKey,
  onOpenFile,
  onToggle,
  onTrust,
  onRevoke,
  onTest,
}: {
  readonly group: HookSettingsGroup
  readonly projectTitle?: string
  readonly projectStatus: HooksStatusResult['project'] | undefined
  readonly statusSafeMode: boolean | undefined
  readonly projectId: string | undefined
  readonly busyTrust: boolean
  readonly busyList: boolean
  readonly testResults: Readonly<Record<string, HooksTestResult>>
  readonly testingKey: string | undefined
  readonly onOpenFile: (source: HookSettingsGroup['source']) => void
  readonly onToggle: (entry: HookSettingsEntry, enabled: boolean) => void
  readonly onTrust: (sha256: string) => void
  readonly onRevoke: () => void
  readonly onTest: (key: string, entry: HookSettingsEntry) => void
}) {
  const { t } = useTranslation('settings')
  const title =
    group.source === 'global'
      ? t('hooks.group.global')
      : t('hooks.group.project', { name: projectTitle ?? t('hooks.group.projectFallback') })
  const untrusted = group.blockedReason === 'untrusted'
  const safeMode = group.blockedReason === 'safe_mode'

  const canTestEntry = (_entry: HookSettingsEntry) => {
    if (statusSafeMode === true || projectId === undefined) return false
    if (group.source === 'global') return true
    return projectStatus?.trustStatus === 'trusted' && group.loaded
  }

  return (
    <SettingsGroup
      title={title}
      action={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {group.source === 'project' && (
            <HooksProjectTrustActions
              status={projectStatus}
              busy={busyTrust}
              onTrust={onTrust}
              onRevoke={onRevoke}
            />
          )}
          <Button type="button" size="sm" variant="ghost" onClick={() => onOpenFile(group.source)}>
            {t('hooks.openFile')}
          </Button>
        </div>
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
      {group.source === 'project' && projectId === undefined && (
        <p className="text-note text-muted">{t('hooks.project.noProject')}</p>
      )}
      {group.source === 'project' &&
        projectId !== undefined &&
        projectStatus?.trustStatus === 'none' &&
        group.entries.length === 0 && (
          <p className="text-note text-muted">{t('hooks.project.none')}</p>
        )}
      {group.entries.length === 0 && group.source === 'global' ? (
        <SettingsEmpty
          icon={<Webhook />}
          title={t('hooks.empty.title')}
          description={t('hooks.empty.hint')}
        />
      ) : group.entries.length === 0 ||
        (group.source === 'project' && projectId === undefined) ? null : (
        <div className="flex flex-col gap-2">
          {group.entries.map((entry) => {
            const testKey = `${group.source}:${entry.hookId}`
            const entryCanTest = canTestEntry(entry)
            return (
              <HookRow
                key={entry.hookId}
                entry={entry}
                group={group}
                busy={busyList}
                onToggle={onToggle}
                canTest={entryCanTest}
                testing={testingKey === testKey}
                testResult={testResults[testKey]}
                onTest={
                  entryCanTest
                    ? () => {
                        onTest(testKey, entry)
                      }
                    : undefined
                }
              />
            )
          })}
        </div>
      )}
    </SettingsGroup>
  )
}

export function HooksSettings({
  api,
}: {
  readonly api?: Pick<MainApi, 'request'> | undefined
} = {}) {
  const { t } = useTranslation('settings')
  const client = api ?? getMainApi()
  const sessionId = useSessionStore((s) => s.activeSessionId)
  const activeSession = useSessionStore((s) =>
    s.activeSessionId === undefined
      ? undefined
      : s.sessions.find((item) => item.sessionId === s.activeSessionId),
  )
  const activeProject = useSessionStore((s) =>
    activeSession === undefined
      ? s.projects[0]
      : (s.projects.find((item) => item.path === activeSession.projectPath) ?? s.projects[0]),
  )
  const projectId = activeProject?.projectId

  const [status, setStatus] = useState<HooksStatusResult>()
  const [statusFailed, setStatusFailed] = useState(false)
  const [busyTrust, setBusyTrust] = useState(false)
  const [busyList, setBusyList] = useState(false)
  const [testingKey, setTestingKey] = useState<string>()
  const [testResults, setTestResults] = useState<Readonly<Record<string, HooksTestResult>>>({})

  const loadStatus = useCallback(async () => {
    if (!client) return
    setStatusFailed(false)
    try {
      const next = await client.request('hooks.status', {
        ...(projectId === undefined ? {} : { projectId }),
        ...(sessionId === undefined ? {} : { sessionId }),
      })
      setStatus(next)
    } catch {
      setStatusFailed(true)
    }
  }, [client, projectId, sessionId])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const fetchList = useCallback(async (): Promise<HookSettingsView | undefined> => {
    if (!client) return undefined
    return client.request('hooks.list', sessionId ? { sessionId } : {})
  }, [client, sessionId])

  const { value: view, failed: listFailed, reload } = useSettingsData('settings:hooks', fetchList)

  const refreshAll = () => {
    void reload()
    void loadStatus()
  }

  const onOpenFile = (source: HookSettingsGroup['source']) => {
    void client?.request('hooks.revealFile', {
      ...(sessionId ? { sessionId } : {}),
      source,
    })
  }

  const onToggle = async (entry: HookSettingsEntry, enabled: boolean) => {
    if (!entry.fingerprint || !client) return
    setBusyList(true)
    try {
      await client.request('hooks.setEnabled', {
        ...(sessionId ? { sessionId } : {}),
        hookId: entry.hookId,
        fingerprint: entry.fingerprint,
        enabled,
      })
      await reload()
    } finally {
      setBusyList(false)
    }
  }

  const onTrust = async (sha256: string) => {
    if (!client || projectId === undefined) return
    setBusyTrust(true)
    try {
      await client.request('hooks.trust', { projectId, sha256 })
      await loadStatus()
      await reload()
    } finally {
      setBusyTrust(false)
    }
  }

  const onRevoke = async () => {
    if (!client || projectId === undefined) return
    setBusyTrust(true)
    try {
      await client.request('hooks.revoke', { projectId })
      await loadStatus()
      await reload()
    } finally {
      setBusyTrust(false)
    }
  }

  const onTest = async (key: string, entry: HookSettingsEntry) => {
    if (!client || projectId === undefined || entry.event === undefined || !entry.command) return
    setTestingKey(key)
    try {
      const result = await client.request('hooks.test', {
        projectId,
        ...(sessionId === undefined ? {} : { sessionId }),
        event: entry.event,
        command: entry.command,
        ...(entry.timeoutMs === undefined ? {} : { timeoutMs: entry.timeoutMs }),
      })
      setTestResults((prev) => ({ ...prev, [key]: result }))
    } finally {
      setTestingKey(undefined)
    }
  }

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
          onClick={refreshAll}
        >
          <RefreshCw className={cn(busyList && 'animate-spin')} />
          {t('hooks.refresh')}
        </Button>
      </div>

      {status?.safeMode && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-item border border-warn/30 bg-warn-soft px-3 py-2 text-note text-fg"
        >
          <ShieldAlert className="size-4 shrink-0 text-warn" />
          <span>{t('hooks.safeModeNotice')}</span>
        </div>
      )}

      {statusFailed && <p className="text-ui text-danger">{t('hooks.statusLoadFailed')}</p>}
      {listFailed && <p className="text-ui text-danger">{t('hooks.loadFailed')}</p>}

      {!listFailed && view === undefined && (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      )}

      {view?.groups.map((group) => (
        <HookGroupSection
          key={group.source}
          group={group}
          {...(view.projectName ? { projectTitle: view.projectName } : {})}
          projectStatus={status?.project}
          statusSafeMode={status?.safeMode}
          projectId={projectId}
          busyTrust={busyTrust}
          busyList={busyList}
          testResults={testResults}
          testingKey={testingKey}
          onOpenFile={onOpenFile}
          onToggle={onToggle}
          onTrust={(sha) => {
            void onTrust(sha)
          }}
          onRevoke={() => {
            void onRevoke()
          }}
          onTest={(key, entry) => {
            void onTest(key, entry)
          }}
        />
      ))}

      <p className="text-note leading-relaxed text-muted">{t('hooks.footer')}</p>
    </div>
  )
}
