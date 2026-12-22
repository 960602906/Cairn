/**
 * 设置页「插件包（Plugins）」分区（ADR-0072，M16-01）：
 * 浏览已安装声明式插件包、查看 6 类能力与可执行能力信任态、从本地目录安装、启停与卸载。
 */
import { Package, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { PluginBundleSummary } from '@cairn/protocol'
import { getMainApi, type MainApi } from '../api.js'
import { Button, cn } from '../ui/index.js'
import { inputClass, SettingsCard } from './Field.js'

export interface PluginsSettingsProps {
  readonly api?: MainApi
}

export function PluginsSettings({ api }: PluginsSettingsProps) {
  const { t } = useTranslation('settings')
  const [safeMode, setSafeMode] = useState(false)
  const [plugins, setPlugins] = useState<PluginBundleSummary[]>([])
  const [localPath, setLocalPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const client = api ?? getMainApi()
    if (!client) return
    try {
      const res = await client.request('plugins.list', {})
      setSafeMode(res.safeMode)
      setPlugins(res.plugins)
    } catch {
      setError(t('plugins.error.load'))
    }
  }, [api, t])

  useEffect(() => {
    void load()
  }, [load])

  const handleInstall = async (event: FormEvent) => {
    event.preventDefault()
    const client = api ?? getMainApi()
    const trimmed = localPath.trim()
    if (!client || !trimmed) return
    setBusy(true)
    setError(null)
    try {
      await client.request('plugins.install', { sourceType: 'local', sourceRef: trimmed })
      setLocalPath('')
      await load()
    } catch {
      setError(t('plugins.error.install'))
    } finally {
      setBusy(false)
    }
  }

  const handleToggle = async (plugin: PluginBundleSummary) => {
    const client = api ?? getMainApi()
    if (!client) return
    await client.request('plugins.setEnabled', {
      pluginId: plugin.id,
      enabled: !plugin.enabledGlobal,
    })
    await load()
  }

  const handleTrust = async (plugin: PluginBundleSummary) => {
    const client = api ?? getMainApi()
    if (!client) return
    await client.request('plugins.trust', {
      pluginId: plugin.id,
      contentSha256: plugin.contentSha256,
    })
    await load()
  }

  const handleRevoke = async (plugin: PluginBundleSummary) => {
    const client = api ?? getMainApi()
    if (!client) return
    await client.request('plugins.revokeTrust', { pluginId: plugin.id })
    await load()
  }

  const handleRemove = async (pluginId: string) => {
    const client = api ?? getMainApi()
    if (!client) return
    await client.request('plugins.remove', { pluginId })
    await load()
  }

  return (
    <SettingsCard aria-label={t('plugins.title')}>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Package className="size-4 text-fg2" />
          <h3 className="text-heading text-fg">{t('plugins.title')}</h3>
        </div>
        <p className="text-note text-muted">{t('plugins.hint')}</p>
      </div>

      {safeMode && (
        <div className="rounded-item bg-warn-soft px-3 py-2 text-note text-fg">
          {t('plugins.safeModeBanner')}
        </div>
      )}

      <form onSubmit={(e) => void handleInstall(e)} className="flex items-center gap-2">
        <input
          type="text"
          value={localPath}
          onChange={(e) => setLocalPath(e.target.value)}
          placeholder={t('plugins.install.placeholder')}
          aria-label={t('plugins.install.label')}
          className={cn(inputClass, 'flex-1 font-mono text-ui')}
        />
        <Button type="submit" variant="primary" size="sm" disabled={busy || !localPath.trim()}>
          {t('plugins.install.button')}
        </Button>
      </form>

      {error && (
        <p role="alert" className="text-note text-danger">
          {error}
        </p>
      )}

      {plugins.length === 0 ? (
        <p className="text-note text-muted">{t('plugins.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {plugins.map((plugin) => (
            <li
              key={plugin.id}
              data-testid={`plugin-row-${plugin.id}`}
              className="flex flex-col gap-2 rounded-item border border-line bg-paper p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-fg">{plugin.name}</span>
                    <span className="font-mono text-caption text-muted">
                      {t('plugins.version', { version: plugin.version })}
                    </span>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-item px-1.5 py-0.5 text-caption',
                        plugin.trustState === 'trusted' || plugin.trustState === 'text_only'
                          ? 'bg-ok-soft text-ok'
                          : 'bg-warn-soft text-warn',
                      )}
                    >
                      {plugin.trustState === 'trusted' || plugin.trustState === 'text_only' ? (
                        <ShieldCheck className="size-3" />
                      ) : (
                        <ShieldAlert className="size-3" />
                      )}
                      {t(`plugins.trust.${plugin.trustState}`)}
                    </span>
                  </div>
                  {plugin.description && (
                    <p className="mt-0.5 text-note text-muted">{plugin.description}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {plugin.capabilities.hasExecutable && plugin.trustState !== 'trusted' && (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => void handleTrust(plugin)}
                    >
                      {t('plugins.action.trust')}
                    </Button>
                  )}
                  {plugin.capabilities.hasExecutable && plugin.trustState === 'trusted' && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleRevoke(plugin)}
                    >
                      {t('plugins.action.revoke')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleToggle(plugin)}
                  >
                    {plugin.enabledGlobal
                      ? t('plugins.action.disable')
                      : t('plugins.action.enable')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={t('plugins.action.remove')}
                    onClick={() => void handleRemove(plugin.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
              {plugin.capabilities.hookCommands.length > 0 && (
                <div className="text-caption text-muted">
                  {t('plugins.capability.hooks', {
                    commands: plugin.capabilities.hookCommands.join(', '),
                  })}
                </div>
              )}
              {plugin.capabilities.mcpServers.length > 0 && (
                <div className="text-caption text-muted">
                  {t('plugins.capability.mcp', {
                    servers: plugin.capabilities.mcpServers.join(', '),
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  )
}
