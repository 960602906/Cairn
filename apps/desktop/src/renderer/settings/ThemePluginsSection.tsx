/**
 * 主题插件（与 ADR-0050 官方插件目录共用仓库）：
 * 浏览官方主题目录、从本地 JSON 安装/预览、切换已安装的主题插件配色与卸载。
 */
import { Check, ExternalLink, Palette, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PluginCatalogMarket,
  type PluginCatalogMarketLabels,
} from '../catalog/PluginCatalogMarket.js'
import { catalogRowAction, exactCatalogVersionSame } from '../catalog/catalog-install-state.js'
import { DEFAULT_DARK_SWATCHES, DEFAULT_LIGHT_SWATCHES } from '@cairn/core'
import type {
  ErrorInfo,
  PluginOrigin,
  ProviderCatalogItem,
  ThemePluginInfo,
  ThemePluginTheme,
  ThemeSwatches,
} from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { DEFAULT_THEME, themeChoice } from '../theme.js'
import {
  Badge,
  Button,
  cn,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  IconButton,
  Spinner,
} from '../ui/index.js'
import { hostOf } from './providers-model.js'
import { useErrorText } from './providers/shared.js'

export interface ThemePreview {
  readonly plugin: ThemePluginInfo
  readonly replaces: boolean
  readonly install: () => Promise<{ readonly ok: true } | { readonly ok: false; error: ErrorInfo }>
}

function SwatchBar({ swatches }: { readonly swatches: ThemeSwatches }) {
  return (
    <span
      aria-hidden
      className="inline-flex h-5 w-14 shrink-0 overflow-hidden rounded-[6px] shadow-hair2"
    >
      <span className="h-full flex-1" style={{ background: swatches.chrome }} />
      <span className="h-full flex-[1.4]" style={{ background: swatches.paper }} />
      <span className="h-full flex-1" style={{ background: swatches.raise }} />
      <span className="h-full w-2.5" style={{ background: swatches.accent }} />
    </span>
  )
}

function ThemePreviewSwatches({ theme }: { readonly theme: ThemePluginTheme }) {
  if (theme.mode === 'adaptive' && theme.lightSwatches && theme.darkSwatches) {
    return (
      <span className="inline-flex items-center gap-1" aria-hidden>
        <SwatchBar swatches={theme.lightSwatches} />
        <SwatchBar swatches={theme.darkSwatches} />
      </span>
    )
  }
  return <SwatchBar swatches={theme.swatches} />
}

function OriginBadge({ origin }: { readonly origin: PluginOrigin | undefined }) {
  const { t } = useTranslation('settings')
  const value = origin ?? 'local'
  if (value === 'official') {
    return (
      <Badge tone="ok" size="xs" className="[&_svg]:size-3">
        <ShieldCheck />
        {t('providers.plugins.origin.official')}
      </Badge>
    )
  }
  return (
    <Badge tone="paper" size="xs">
      {t(`providers.plugins.origin.${value}`)}
    </Badge>
  )
}

function HomepageLink({ href }: { readonly href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex min-w-0 items-center gap-0.5 text-accent underline-offset-2 hover:underline [&_svg]:size-3 [&_svg]:shrink-0"
    >
      <span className="truncate">{hostOf(href)}</span>
      <ExternalLink />
    </a>
  )
}

function ThemePreviewDialog({
  preview,
  onClose,
  onFailed,
}: {
  readonly preview: ThemePreview | undefined
  readonly onClose: () => void
  readonly onFailed: (error: ErrorInfo) => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const [busy, setBusy] = useState(false)

  const confirm = async () => {
    if (!preview) return
    setBusy(true)
    const outcome = await preview.install()
    setBusy(false)
    onClose()
    if (!outcome.ok) onFailed(outcome.error)
  }

  return (
    <Dialog open={preview !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent icon={<Palette className="size-5 text-accent" />}>
        <div className="flex items-center gap-2">
          <DialogTitle>
            {t('general.themePlugins.previewTitle', { name: preview?.plugin.name ?? '' })}
          </DialogTitle>
          {preview && <OriginBadge origin={preview.plugin.origin} />}
        </div>
        <DialogDescription>{t('general.themePlugins.previewFromCatalog')}</DialogDescription>
        {preview && (preview.plugin.author || preview.plugin.homepage) && (
          <div className="mt-2 flex items-center gap-1.5 text-note text-muted">
            {preview.plugin.author && (
              <span>{t('providers.plugins.author', { author: preview.plugin.author })}</span>
            )}
            {preview.plugin.author && preview.plugin.homepage && <span aria-hidden>·</span>}
            {preview.plugin.homepage && <HomepageLink href={preview.plugin.homepage} />}
          </div>
        )}
        <ul className="mt-4 flex max-h-64 flex-col gap-1.5 overflow-y-auto">
          {preview?.plugin.themes.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-[9px] bg-sunk px-3 py-2"
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium text-fg">{item.name}</span>
                  <Badge tone="paper" size="xs">
                    {t(`general.themePlugins.mode.${item.mode}`)}
                  </Badge>
                </span>
                {item.description && (
                  <span className="mt-0.5 block truncate text-[12px] text-muted">
                    {item.description}
                  </span>
                )}
              </span>
              <ThemePreviewSwatches theme={item} />
            </li>
          ))}
        </ul>
        {preview?.replaces && (
          <p className="mt-3 text-note text-warn">{t('general.themePlugins.previewReplaces')}</p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
            {busy && <Spinner />}
            {t('providers.plugins.installConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function filterThemeCatalogItems(
  items: readonly ProviderCatalogItem[],
  query: string,
): ProviderCatalogItem[] {
  const text = query.trim().toLowerCase()
  if (text === '') return [...items]
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(text) ||
      item.id.toLowerCase().includes(text) ||
      item.description?.toLowerCase().includes(text),
  )
}

function ThemePluginMeta({
  author,
  homepage,
}: {
  readonly author: string | undefined
  readonly homepage: string | undefined
}) {
  const { t } = useTranslation('settings')
  if (!author && !homepage) return null
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted">
      {author && <span className="truncate">{t('providers.plugins.author', { author })}</span>}
      {author && homepage && <span aria-hidden>·</span>}
      {homepage && <HomepageLink href={homepage} />}
    </span>
  )
}

function OfficialThemeCatalog({
  installed,
  onPreview,
}: {
  readonly installed: readonly ThemePluginInfo[]
  readonly onPreview: (preview: ThemePreview) => void
}) {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const load = useSessionStore((s) => s.loadThemeCatalog)
  const previewPlugin = useSessionStore((s) => s.previewThemeCatalogPlugin)
  const installPlugin = useSessionStore((s) => s.installThemeCatalogPlugin)
  const [dialogError, setDialogError] = useState<ErrorInfo>()

  const installedById = new Map(installed.map((plugin) => [plugin.id, plugin]))

  const labels: PluginCatalogMarketLabels = {
    loading: t('general.themePlugins.catalogLoading'),
    empty: t('general.themePlugins.catalogEmpty'),
    failed: t('general.themePlugins.catalogFailed'),
    failedBoth: t('general.themePlugins.catalogFailedBoth'),
    fallbackGithub: t('general.themePlugins.catalogFallbackGithub'),
    fallbackGitee: t('general.themePlugins.catalogFallbackGitee'),
    retry: t('general.themePlugins.catalogRetry'),
    previewFailed: t('general.themePlugins.catalogPreviewFailed'),
    groupOfficial: t('general.themePlugins.catalogGroupOfficial'),
    groupThirdParty: t('general.themePlugins.catalogGroupThirdParty'),
    thirdPartyHint: t('general.themePlugins.catalogThirdPartyHint'),
    officialCatalog: t('general.themePlugins.catalogOfficialCatalog'),
    installFromFile: t('providers.plugins.install'),
    searchPlaceholder: t('general.themePlugins.catalogSearch'),
  }

  const show = async (item: ProviderCatalogItem) => {
    setDialogError(undefined)
    const installed = installedById.get(item.id)
    const action = catalogRowAction(installed, item.version, exactCatalogVersionSame)
    if (action === 'installed') return
    const outcome = await previewPlugin(item.id)
    if (!outcome.ok) {
      setDialogError(outcome.error)
      return
    }
    const { replaces, sha256, plugin } = outcome.result
    onPreview({
      plugin,
      replaces,
      install: async () => {
        const res = await installPlugin(item.id, sha256)
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      },
    })
  }

  return (
    <PluginCatalogMarket
      trigger={
        <Button size="sm">
          <Palette className="size-3.5" />
          {t('general.themePlugins.catalogOpen')}
        </Button>
      }
      title={t('general.themePlugins.catalogTitle')}
      description={t('general.themePlugins.catalogDescription')}
      labels={labels}
      footerStart={<></>}
      loadCatalog={async (pin) => {
        const outcome = await load(pin)
        return outcome.ok ? { ok: true, result: outcome.result } : outcome
      }}
      filterItems={filterThemeCatalogItems}
      onItemAction={show}
      onDialogError={setDialogError}
      topAlert={
        dialogError ? (
          <p
            role="alert"
            className="mt-2 rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
          >
            {t('general.themePlugins.catalogPreviewFailed', { reason: errorText(dialogError) })}
          </p>
        ) : undefined
      }
      renderRow={(item, { busy, onAction }) => {
        const existing = installedById.get(item.id)
        const action = catalogRowAction(existing, item.version, exactCatalogVersionSame)
        const group = item.source
        return (
          <div className="flex items-center gap-2.5 rounded-[9px] bg-sunk px-2.5 py-2">
            <span
              aria-hidden
              className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-accent-soft text-accent [&_svg]:size-4"
            >
              <Palette />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg">
                <span className="truncate">{item.name}</span>
                {item.version && (
                  <span className="shrink-0 font-normal text-faint">
                    {t('providers.plugins.version', { version: item.version })}
                  </span>
                )}
                {group === 'official' && <OriginBadge origin="official" />}
                {action !== 'install' && (
                  <Badge tone="paper" size="xs">
                    {action === 'update'
                      ? t('general.themePlugins.catalogUpdate')
                      : t('providers.catalog.installed')}
                  </Badge>
                )}
              </span>
              <ThemePluginMeta author={item.author} homepage={item.homepage} />
              {item.description && (
                <span className="block truncate text-[11.5px] text-muted">{item.description}</span>
              )}
            </span>
            <Button
              size="sm"
              disabled={busy || action === 'installed'}
              aria-label={t('providers.catalog.details', { name: item.name })}
              onClick={action === 'installed' ? undefined : onAction}
            >
              {busy && <Spinner />}
              {action === 'install'
                ? t('general.themePlugins.catalogInstall')
                : action === 'update'
                  ? t('general.themePlugins.catalogUpdate')
                  : t('providers.catalog.installed')}
            </Button>
          </div>
        )
      }}
    />
  )
}

const BUILTIN_THEMES: readonly {
  readonly value: 'light' | 'dark'
  readonly label: string
  readonly swatches: ThemeSwatches
}[] = [
  { value: 'light', label: 'general.theme.light', swatches: DEFAULT_LIGHT_SWATCHES },
  { value: 'dark', label: 'general.theme.dark', swatches: DEFAULT_DARK_SWATCHES },
]

export function ThemeMarketplaceActions({
  onPreview,
}: {
  readonly onPreview: (preview: ThemePreview) => void
}) {
  const themePlugins = useSessionStore((s) => s.themePlugins)
  const plugins = themePlugins?.plugins ?? []
  return <OfficialThemeCatalog installed={plugins} onPreview={onPreview} />
}

export function ThemePluginsSection({
  preview,
  onPreviewChange,
}: {
  readonly preview?: ThemePreview | undefined
  readonly onPreviewChange?: ((next: ThemePreview | undefined) => void) | undefined
} = {}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const errorText = useErrorText()
  const themePlugins = useSessionStore((s) => s.themePlugins)
  const loadThemePlugins = useSessionStore((s) => s.loadThemePlugins)
  const removeThemePlugin = useSessionStore((s) => s.removeThemePlugin)
  const currentTheme = useSessionStore((s) => themeChoice(s.settings?.theme ?? DEFAULT_THEME))
  const activeThemePlugin = useSessionStore((s) => s.settings?.themePlugin)
  const updateSettings = useSessionStore((s) => s.updateSettings)

  const [localPreview, setLocalPreview] = useState<ThemePreview>()
  const [removing, setRemoving] = useState<ThemePluginInfo>()
  const [error, setError] = useState<ErrorInfo>()

  const controlled = onPreviewChange !== undefined
  const activePreview = controlled ? preview : localPreview
  const setPreview = controlled ? onPreviewChange : setLocalPreview

  useEffect(() => {
    if (themePlugins === undefined) void loadThemePlugins()
  }, [themePlugins, loadThemePlugins])

  const plugins = themePlugins?.plugins ?? []
  const skipped = themePlugins?.skipped ?? []
  const installedThemes = plugins.flatMap((plugin) => plugin.themes)

  return (
    <>
      {!controlled && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <ThemeMarketplaceActions onPreview={setPreview} />
        </div>
      )}

      {error && (
        <p className="rounded-[9px] bg-danger-soft px-3 py-2 text-note text-danger">
          {errorText(error)}
        </p>
      )}

      <div
        role="radiogroup"
        aria-label={t('general.theme.label')}
        className="grid grid-cols-1 gap-2 min-[700px]:grid-cols-2"
      >
        {BUILTIN_THEMES.map(({ value, label, swatches }) => {
          const active = activeThemePlugin === undefined && currentTheme === value
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() =>
                void updateSettings(
                  activeThemePlugin !== undefined
                    ? { theme: value, themePlugin: null }
                    : { theme: value },
                )
              }
              className={cn(
                'flex items-center justify-between gap-2.5 rounded-card bg-paper px-3 py-2.5 text-left shadow-hair transition-colors hover:bg-hover',
                active && 'bg-accent-soft shadow-[0_0_0_1.5px_var(--accent)] hover:bg-accent-soft',
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium text-fg">{t(label)}</span>
                <span className="mt-0.5 block truncate text-note text-muted">
                  {t(`${label}.hint`)}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <SwatchBar swatches={swatches} />
                {active && <Check className="size-4 text-accent" />}
              </span>
            </button>
          )
        })}

        {installedThemes.map((item) => {
          const active = activeThemePlugin === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => void updateSettings({ themePlugin: item.id })}
              className={cn(
                'flex items-center justify-between gap-2.5 rounded-card bg-paper px-3 py-2.5 text-left shadow-hair transition-colors hover:bg-hover',
                active && 'bg-accent-soft shadow-[0_0_0_1.5px_var(--accent)] hover:bg-accent-soft',
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-ui font-medium text-fg">{item.name}</span>
                  <Badge tone="paper" size="xs">
                    {t(`general.themePlugins.mode.${item.mode}`)}
                  </Badge>
                </span>
                {item.description && (
                  <span className="mt-0.5 block truncate text-note text-muted">
                    {item.description}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <ThemePreviewSwatches theme={item} />
                {active && <Check className="size-4 text-accent" />}
              </span>
            </button>
          )
        })}
      </div>

      {plugins.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {plugins.map((plugin) => (
            <div
              key={plugin.id}
              className="inline-flex items-center gap-1.5 rounded-full bg-sunk py-1 pr-1 pl-2.5 text-[12px] text-fg2 shadow-hair"
            >
              <span className="font-medium">{plugin.name}</span>
              <OriginBadge origin={plugin.origin} />
              {plugin.version && (
                <span className="font-mono text-[11px] text-faint">{plugin.version}</span>
              )}
              <IconButton
                size="sm"
                label={t('general.themePlugins.removeLabel', { name: plugin.name })}
                onClick={() => setRemoving(plugin)}
              >
                <Trash2 />
              </IconButton>
            </div>
          ))}
        </div>
      )}

      {skipped.length > 0 && (
        <div className="rounded-card bg-warn-soft px-3 py-2 text-note text-warn">
          <div className="flex items-center gap-1.5 font-medium">
            <TriangleAlert className="size-3.5" />
            <span>{t('general.themePlugins.skippedTitle', { count: skipped.length })}</span>
          </div>
          <ul className="mt-1 space-y-0.5 font-mono text-[11.5px]">
            {skipped.map((entry) => (
              <li key={entry.file}>
                {entry.file} ({entry.code})
              </li>
            ))}
          </ul>
        </div>
      )}

      <ThemePreviewDialog
        preview={activePreview}
        onClose={() => setPreview(undefined)}
        onFailed={setError}
      />

      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(next) => !next && setRemoving(undefined)}
        title={t('general.themePlugins.removeTitle', { name: removing?.name ?? '' })}
        description={t('general.themePlugins.removeDescription')}
        confirmLabel={t('providers.plugins.removeConfirm')}
        cancelLabel={tc('action.cancel')}
        confirmVariant="danger"
        tone="danger"
        onConfirm={async () => {
          if (!removing) return
          await removeThemePlugin(removing.id)
          setRemoving(undefined)
        }}
      />
    </>
  )
}
