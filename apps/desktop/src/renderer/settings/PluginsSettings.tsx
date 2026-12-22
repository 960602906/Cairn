/**
 * 设置页「插件」（ADR-0072，M16-01）。
 */
import {
  ChevronDown,
  ChevronRight,
  Package,
  RefreshCw,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DEFAULT_PLUGIN_CATALOG_URL,
  type PluginBundleSummary,
  type PluginCatalogEntry,
} from '@cairn/protocol'
import { getMainApi, type MainApi } from '../api.js'
import { useSessionStore } from '../store-context.js'
import { Button, Switch, cn } from '../ui/index.js'
import { inputClass, SettingsCard } from './Field.js'
import { ListFilter } from './ListFilter.js'
import { SettingsHeader } from './SettingsPage.js'

const OFFICIAL_REPO_SLUG = '960602906/cairn-plugins'

export interface PluginsSettingsProps {
  readonly api?: MainApi
}

type CatalogFilter = 'all' | 'text_only' | 'executable'

function parseGitSourceRef(sourceRef: string): { repo?: string; ref?: string; subpath?: string } {
  try {
    const parsed = JSON.parse(sourceRef) as {
      repoUrl?: string
      ref?: string
      subpath?: string
    }
    return {
      ...(parsed.repoUrl ? { repo: parsed.repoUrl } : {}),
      ...(parsed.ref ? { ref: parsed.ref } : {}),
      ...(parsed.subpath ? { subpath: parsed.subpath } : {}),
    }
  } catch {
    return {}
  }
}

function entryHasExecutable(entry: PluginCatalogEntry): boolean {
  if (entry.capabilities?.hasExecutable) return true
  const hooks = entry.capabilities?.hookCommands?.length ?? 0
  const mcp = entry.capabilities?.mcpServers?.length ?? 0
  return hooks > 0 || mcp > 0
}

function CapabilityPill({ label, count }: { readonly label: string; readonly count: number }) {
  if (count <= 0) return null
  return (
    <span className="rounded-pill bg-sunk px-2 py-0.5 text-caption text-muted">
      {label} {count}
    </span>
  )
}

export function PluginsSettings({ api }: PluginsSettingsProps) {
  const { t } = useTranslation('settings')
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

  const [safeMode, setSafeMode] = useState(false)
  const [plugins, setPlugins] = useState<PluginBundleSummary[]>([])
  const [effectiveCatalogUrl, setEffectiveCatalogUrl] = useState(DEFAULT_PLUGIN_CATALOG_URL)
  const [customCatalogDraft, setCustomCatalogDraft] = useState('')
  const [catalogSyncedAt, setCatalogSyncedAt] = useState<string | null>(null)
  const [catalogEntries, setCatalogEntries] = useState<PluginCatalogEntry[]>([])
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('all')
  const [manageSourcesOpen, setManageSourcesOpen] = useState(false)
  const [gitFormOpen, setGitFormOpen] = useState(false)
  const [gitRepo, setGitRepo] = useState('')
  const [gitRef, setGitRef] = useState('')
  const [gitSubpath, setGitSubpath] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const client = () => api ?? getMainApi()

  const load = useCallback(async () => {
    const main = client()
    if (!main) return
    try {
      const [list, catalogMeta] = await Promise.all([
        main.request('plugins.list', projectId === undefined ? {} : { projectId }),
        main.request('plugins.getCatalogUrl', {}),
      ])
      setSafeMode(list.safeMode)
      setPlugins(list.plugins)
      setEffectiveCatalogUrl(catalogMeta.catalogUrl)
      setCustomCatalogDraft(catalogMeta.configuredCatalogUrl ?? '')
      setError(null)
    } catch {
      setError(t('plugins.error.load'))
    }
  }, [api, projectId, t])

  const refreshCatalog = useCallback(async () => {
    const main = client()
    if (!main) return
    setBusy(true)
    setError(null)
    try {
      const res = await main.request('plugins.fetchCatalog', {})
      setCatalogEntries(res.catalog.plugins)
      setCatalogSyncedAt(res.catalog.updatedAt ?? new Date().toISOString())
    } catch {
      setError(t('plugins.error.catalog'))
    } finally {
      setBusy(false)
    }
  }, [api, t])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    void refreshCatalog()
  }, [refreshCatalog, effectiveCatalogUrl])

  const installedIds = useMemo(() => new Set(plugins.map((p) => p.id)), [plugins])

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLocaleLowerCase()
    return catalogEntries.filter((entry) => {
      if (catalogFilter === 'text_only' && entryHasExecutable(entry)) return false
      if (catalogFilter === 'executable' && !entryHasExecutable(entry)) return false
      if (q === '') return true
      const hay =
        `${entry.name} ${entry.id} ${entry.description} ${(entry.tags ?? []).join(' ')}`.toLocaleLowerCase()
      return hay.includes(q)
    })
  }, [catalogEntries, catalogFilter, catalogQuery])

  const handleResetOfficial = async () => {
    const main = client()
    if (!main) return
    setBusy(true)
    setError(null)
    try {
      const res = await main.request('plugins.setCatalogUrl', { catalogUrl: null })
      setCustomCatalogDraft('')
      setEffectiveCatalogUrl(res.catalogUrl ?? DEFAULT_PLUGIN_CATALOG_URL)
      setCatalogEntries([])
      setManageSourcesOpen(false)
      await refreshCatalog()
    } catch {
      setError(t('plugins.error.catalog'))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveCatalogUrl = async () => {
    const main = client()
    if (!main) return
    setBusy(true)
    setError(null)
    try {
      const res = await main.request('plugins.setCatalogUrl', {
        catalogUrl: customCatalogDraft.trim() === '' ? null : customCatalogDraft.trim(),
      })
      setEffectiveCatalogUrl(res.catalogUrl ?? DEFAULT_PLUGIN_CATALOG_URL)
      setCustomCatalogDraft(res.configuredCatalogUrl ?? '')
      setCatalogEntries([])
      setManageSourcesOpen(false)
      await refreshCatalog()
    } catch {
      setError(t('plugins.error.catalog'))
    } finally {
      setBusy(false)
    }
  }

  const handleInstallCatalog = async (entry: PluginCatalogEntry) => {
    const main = client()
    if (!main) return
    setBusy(true)
    setError(null)
    try {
      await main.request('plugins.installCatalogEntry', { entry })
      await load()
    } catch {
      setError(t('plugins.error.install'))
    } finally {
      setBusy(false)
    }
  }

  const handleGitInstall = async (event: FormEvent) => {
    event.preventDefault()
    const main = client()
    if (!main || !gitRepo.trim() || !gitRef.trim()) return
    setBusy(true)
    setError(null)
    try {
      const source = {
        repoUrl: gitRepo.trim(),
        ref: gitRef.trim(),
        ...(gitSubpath.trim() ? { subpath: gitSubpath.trim() } : {}),
      }
      await main.request('plugins.install', {
        sourceType: 'git',
        sourceRef: JSON.stringify(source),
      })
      setGitRepo('')
      setGitRef('')
      setGitSubpath('')
      setGitFormOpen(false)
      await load()
    } catch {
      setError(t('plugins.error.gitInstall'))
    } finally {
      setBusy(false)
    }
  }

  const handleToggleGlobal = async (plugin: PluginBundleSummary, enabled: boolean) => {
    const main = client()
    if (!main) return
    await main.request('plugins.setEnabled', { pluginId: plugin.id, enabled })
    await load()
  }

  const handleToggleProject = async (plugin: PluginBundleSummary, enabled: boolean) => {
    const main = client()
    if (!main || projectId === undefined) return
    await main.request('plugins.setEnabled', { pluginId: plugin.id, enabled, projectId })
    await load()
  }

  const handleTrust = async (plugin: PluginBundleSummary) => {
    const main = client()
    if (!main) return
    await main.request('plugins.trust', {
      pluginId: plugin.id,
      contentSha256: plugin.contentSha256,
    })
    await load()
  }

  const handleRevoke = async (plugin: PluginBundleSummary) => {
    const main = client()
    if (!main) return
    await main.request('plugins.revokeTrust', { pluginId: plugin.id })
    await load()
  }

  const handleRemove = async (pluginId: string) => {
    const main = client()
    if (!main) return
    await main.request('plugins.remove', { pluginId })
    if (expandedId === pluginId) setExpandedId(null)
    await load()
  }

  const usingOfficialDefault =
    effectiveCatalogUrl === DEFAULT_PLUGIN_CATALOG_URL && customCatalogDraft.trim() === ''

  const catalogSyncLabel =
    catalogSyncedAt === null
      ? t('plugins.source.syncPending')
      : t('plugins.source.syncedAt', { time: catalogSyncedAt })

  return (
    <section className="flex flex-col gap-6" aria-label={t('section.plugins.title')}>
      <SettingsHeader
        icon={<Package />}
        title={t('section.plugins.title')}
        description={t('section.plugins.description')}
      />

      {safeMode && (
        <div className="rounded-item bg-warn-soft px-3 py-2 text-note text-fg">
          {t('plugins.safeModeBanner')}
        </div>
      )}

      {error && (
        <p role="alert" className="text-note text-danger">
          {error}
        </p>
      )}

      <SettingsCard aria-label={t('plugins.source.cardTitle')}>
        <div className="flex flex-col gap-3">
          <ResourceHeader
            title={t('plugins.source.cardTitle')}
            hint={t('plugins.source.cardHint')}
          />
          <div className="rounded-item border border-line bg-sunk/30 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-ui text-fg">
              <span className="font-medium">
                {usingOfficialDefault
                  ? t('plugins.source.officialLabel')
                  : t('plugins.source.customLabel')}
              </span>
              <span className="text-muted">·</span>
              <span className="font-mono text-caption text-muted">{OFFICIAL_REPO_SLUG}</span>
            </div>
            <p className="mt-1 break-all font-mono text-caption text-muted">
              {effectiveCatalogUrl}
            </p>
            <p className="mt-1 text-caption text-faint">{catalogSyncLabel}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => void refreshCatalog()}
            >
              <RefreshCw className="size-3.5" />
              {t('plugins.source.refreshIndex')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setManageSourcesOpen((v) => !v)}
            >
              <Settings2 className="size-3.5" />
              {t('plugins.source.manageSources')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setGitFormOpen((v) => !v)}
            >
              {t('plugins.source.installFromGit')}
            </Button>
          </div>
          {manageSourcesOpen && (
            <div className="flex flex-col gap-2 rounded-item border border-line bg-paper p-3">
              <label className="flex flex-col gap-1">
                <span className="text-caption text-muted">
                  {t('plugins.source.customUrlLabel')}
                </span>
                <input
                  type="url"
                  value={customCatalogDraft}
                  onChange={(e) => setCustomCatalogDraft(e.target.value)}
                  placeholder={t('plugins.source.customUrlPlaceholder')}
                  className={cn(inputClass, 'font-mono text-ui')}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleSaveCatalogUrl()}
                >
                  {t('plugins.source.saveSource')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleResetOfficial()}
                >
                  {t('plugins.source.resetOfficial')}
                </Button>
              </div>
            </div>
          )}
          {gitFormOpen && (
            <form
              onSubmit={(e) => void handleGitInstall(e)}
              className="flex flex-col gap-2 rounded-item border border-line bg-paper p-3"
            >
              <input
                type="url"
                value={gitRepo}
                onChange={(e) => setGitRepo(e.target.value)}
                placeholder={t('plugins.git.repoPlaceholder')}
                aria-label={t('plugins.git.repoLabel')}
                className={cn(inputClass, 'font-mono text-ui')}
              />
              <input
                type="text"
                value={gitRef}
                onChange={(e) => setGitRef(e.target.value)}
                placeholder={t('plugins.git.refPlaceholder')}
                aria-label={t('plugins.git.refLabel')}
                className={cn(inputClass, 'font-mono text-ui')}
              />
              <input
                type="text"
                value={gitSubpath}
                onChange={(e) => setGitSubpath(e.target.value)}
                placeholder={t('plugins.git.subpathHint')}
                aria-label={t('plugins.git.subpathLabel')}
                className={cn(inputClass, 'font-mono text-ui')}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={busy || !gitRepo.trim() || !gitRef.trim()}
              >
                {t('plugins.git.install')}
              </Button>
            </form>
          )}
        </div>
      </SettingsCard>

      <SettingsCard aria-label={t('plugins.installed.cardTitle')}>
        <ResourceHeader
          title={t('plugins.installed.cardTitle')}
          hint={t('plugins.installed.cardHint')}
        />
        {plugins.length === 0 ? (
          <p className="text-note text-muted">{t('plugins.empty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {plugins.map((plugin) => {
              const git = parseGitSourceRef(plugin.sourceRef)
              const expanded = expandedId === plugin.id
              const caps = plugin.capabilities
              return (
                <li
                  key={plugin.id}
                  data-testid={`plugin-row-${plugin.id}`}
                  className="rounded-item border border-line bg-paper"
                >
                  <div className="flex flex-col gap-2 p-3">
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        className="mt-0.5 text-muted hover:text-fg"
                        aria-expanded={expanded}
                        aria-label={t('plugins.installed.expand')}
                        onClick={() => setExpandedId(expanded ? null : plugin.id)}
                      >
                        {expanded ? (
                          <ChevronDown className="size-4" />
                        ) : (
                          <ChevronRight className="size-4" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-fg">{plugin.name}</span>
                          <span className="font-mono text-caption text-muted">
                            {t('plugins.version', { version: plugin.version })}
                          </span>
                          <TrustBadge
                            trustState={plugin.trustState}
                            hasExecutable={caps.hasExecutable}
                            t={t}
                          />
                        </div>
                        <p className="mt-0.5 font-mono text-caption text-muted">
                          {git.repo ?? plugin.sourceRef}
                          {git.ref ? ` @ ${git.ref}` : ''}
                          {git.subpath ? ` / ${git.subpath}` : ''}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <CapabilityPill
                            label={t('plugins.pill.skills')}
                            count={caps.skills.length}
                          />
                          <CapabilityPill
                            label={t('plugins.pill.rules')}
                            count={caps.rules.length}
                          />
                          <CapabilityPill
                            label={t('plugins.pill.commands')}
                            count={caps.commands.length}
                          />
                          <CapabilityPill
                            label={t('plugins.pill.agents')}
                            count={caps.agents.length}
                          />
                          <CapabilityPill
                            label={t('plugins.pill.hooks')}
                            count={caps.hookCommands.length}
                          />
                          <CapabilityPill
                            label={t('plugins.pill.mcp')}
                            count={caps.mcpServers.length}
                          />
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <label className="flex items-center gap-2 text-caption text-muted">
                          <Switch
                            checked={plugin.enabledGlobal}
                            onCheckedChange={(checked) => void handleToggleGlobal(plugin, checked)}
                            aria-label={
                              plugin.enabledGlobal
                                ? t('plugins.action.disable')
                                : t('plugins.action.enable')
                            }
                          />
                          <span>
                            {plugin.enabledGlobal
                              ? t('plugins.action.disable')
                              : t('plugins.action.enable')}
                          </span>
                        </label>
                        <div className="flex flex-wrap justify-end gap-1">
                          {caps.hasExecutable && plugin.trustState !== 'trusted' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="primary"
                              onClick={() => void handleTrust(plugin)}
                            >
                              {t('plugins.action.trust')}
                            </Button>
                          )}
                          {caps.hasExecutable && plugin.trustState === 'trusted' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => void handleRevoke(plugin)}
                            >
                              {t('plugins.action.revoke')}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={t('plugins.action.remove')}
                            onClick={() => void handleRemove(plugin.id)}
                          >
                            {t('plugins.action.remove')}
                          </Button>
                        </div>
                      </div>
                    </div>
                    {expanded && (
                      <div className="ml-6 flex flex-col gap-2 border-t border-line pt-2 text-caption text-muted">
                        {caps.skills.length > 0 && (
                          <p>{t('plugins.capability.skills', { items: caps.skills.join(', ') })}</p>
                        )}
                        {caps.rules.length > 0 && (
                          <p>
                            {t('plugins.capability.rules', { count: caps.rules.length })}:{' '}
                            {caps.rules.join(', ')}
                          </p>
                        )}
                        {caps.commands.length > 0 && (
                          <p>
                            {t('plugins.capability.commands', { items: caps.commands.join(', ') })}
                          </p>
                        )}
                        {caps.agents.length > 0 && (
                          <p>{t('plugins.capability.agents', { items: caps.agents.join(', ') })}</p>
                        )}
                        {caps.hookCommands.length > 0 && (
                          <p>
                            {t('plugins.capability.hooks', {
                              commands: caps.hookCommands.join(', '),
                            })}
                          </p>
                        )}
                        {caps.mcpServers.length > 0 && (
                          <p>
                            {t('plugins.capability.mcp', { servers: caps.mcpServers.join(', ') })}
                          </p>
                        )}
                        {projectId !== undefined && (
                          <label className="flex items-center gap-2 text-ui text-fg2">
                            <Switch
                              checked={plugin.projectEnabled !== false}
                              onCheckedChange={(checked) =>
                                void handleToggleProject(plugin, checked)
                              }
                              aria-label={t('plugins.installed.projectToggle')}
                            />
                            <span>
                              {t('plugins.installed.projectToggle')}
                              {activeProject?.name ? ` (${activeProject.name})` : ''}
                            </span>
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard aria-label={t('plugins.market.cardTitle')}>
        <ResourceHeader title={t('plugins.market.cardTitle')} hint={t('plugins.market.cardHint')} />
        <div className="flex flex-col gap-3">
          <ListFilter
            value={catalogQuery}
            onChange={setCatalogQuery}
            label={t('plugins.market.search')}
            placeholder={t('plugins.market.search')}
          />
          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label={t('plugins.market.filterLabel')}
          >
            {(['all', 'text_only', 'executable'] as const).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setCatalogFilter(id)}
                className={cn(
                  'rounded-pill border px-2.5 py-1 text-caption transition-colors',
                  catalogFilter === id
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line bg-paper text-muted hover:bg-hover',
                )}
              >
                {t(`plugins.market.filter.${id}`)}
              </button>
            ))}
          </div>
          {filteredCatalog.length === 0 ? (
            <p className="text-note text-muted">{t('plugins.market.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {filteredCatalog.map((entry) => {
                const installed = installedIds.has(entry.id)
                const executable = entryHasExecutable(entry)
                return (
                  <li
                    key={entry.id}
                    className="flex items-start justify-between gap-3 rounded-item border border-line bg-paper px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-fg">{entry.name}</span>
                        <span className="font-mono text-caption text-muted">
                          {t('plugins.version', { version: entry.version })}
                        </span>
                        {executable && (
                          <span
                            className="inline-flex items-center gap-1 text-caption text-warn"
                            title={t('plugins.market.executableHint')}
                          >
                            <Shield className="size-3" />
                            {t('plugins.market.executable')}
                          </span>
                        )}
                      </div>
                      {entry.description && (
                        <p className="mt-0.5 text-note text-muted">{entry.description}</p>
                      )}
                      {(entry.tags ?? []).length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {(entry.tags ?? []).map((tag) => (
                            <span
                              key={tag}
                              className="rounded-pill bg-sunk px-2 py-0.5 text-caption text-muted"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={installed ? 'ghost' : 'primary'}
                      disabled={busy || installed}
                      onClick={() => void handleInstallCatalog(entry)}
                    >
                      {installed ? t('plugins.market.installed') : t('plugins.market.install')}
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </SettingsCard>
    </section>
  )
}

function ResourceHeader({ title, hint }: { readonly title: string; readonly hint: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <h3 className="text-heading text-fg">{title}</h3>
      <p className="text-note text-muted">{hint}</p>
    </div>
  )
}

function TrustBadge({
  trustState,
  hasExecutable,
  t,
}: {
  readonly trustState: PluginBundleSummary['trustState']
  readonly hasExecutable: boolean
  readonly t: (key: string) => string
}) {
  const ok = trustState === 'trusted' || trustState === 'text_only'
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-item px-1.5 py-0.5 text-caption',
        ok ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
      )}
    >
      {ok ? <ShieldCheck className="size-3" /> : <ShieldAlert className="size-3" />}
      {hasExecutable && trustState === 'untrusted'
        ? t('plugins.trust.untrusted')
        : t(`plugins.trust.${trustState}`)}
    </span>
  )
}
