/**
 * 主题插件（与 ADR-0050 官方插件目录共用仓库）：
 * 浏览官方主题目录、从本地 JSON 安装/预览、切换已安装的主题插件配色与卸载。
 */
import {
  Check,
  ExternalLink,
  Palette,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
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
  DialogTrigger,
  IconButton,
  Spinner,
} from '../ui/index.js'
import { hostOf, OFFICIAL_CATALOG_PAGE } from './providers-model.js'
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
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<
    | { readonly status: 'loading' }
    | { readonly status: 'failed'; readonly error: ErrorInfo }
    | {
        readonly status: 'ready'
        readonly source: string
        readonly plugins: readonly ProviderCatalogItem[]
      }
  >({ status: 'loading' })
  const [opening, setOpening] = useState<string>()
  const [failure, setFailure] = useState<ErrorInfo>()

  const refresh = async () => {
    setState({ status: 'loading' })
    setFailure(undefined)
    const outcome = await load()
    setState(
      outcome.ok
        ? { status: 'ready', source: outcome.result.source, plugins: outcome.result.plugins }
        : { status: 'failed', error: outcome.error },
    )
  }

  const show = async (item: ProviderCatalogItem) => {
    setFailure(undefined)
    setOpening(item.id)
    const outcome = await previewPlugin(item.id)
    setOpening(undefined)
    if (!outcome.ok) {
      setFailure(outcome.error)
      return
    }
    const { replaces, sha256, plugin } = outcome.result
    setOpen(false)
    onPreview({
      plugin,
      replaces,
      install: async () => {
        const res = await installPlugin(item.id, sha256)
        return res.ok ? { ok: true } : { ok: false, error: res.error }
      },
    })
  }

  const installedById = new Map(installed.map((plugin) => [plugin.id, plugin]))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void refresh()
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Palette className="size-3.5" />
          {t('general.themePlugins.catalogOpen')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg" icon={<Palette className="size-5 text-accent" />}>
        <div className="flex items-center justify-between gap-2">
          <DialogTitle>{t('general.themePlugins.catalogTitle')}</DialogTitle>
          <IconButton
            size="sm"
            label={t('general.themePlugins.catalogRefresh')}
            disabled={state.status === 'loading'}
            onClick={() => void refresh()}
          >
            <RefreshCw className={cn(state.status === 'loading' && 'animate-spin')} />
          </IconButton>
        </div>
        <DialogDescription>
          {t('general.themePlugins.catalogDescription')}{' '}
          <a
            href={state.status === 'ready' ? state.source : OFFICIAL_CATALOG_PAGE}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-accent underline-offset-2 hover:underline [&_svg]:size-3"
          >
            <span>{hostOf(state.status === 'ready' ? state.source : OFFICIAL_CATALOG_PAGE)}</span>
            <ExternalLink />
          </a>
        </DialogDescription>

        {failure && (
          <p className="mt-3 rounded-[9px] bg-danger-soft px-3 py-2 text-note text-danger">
            {errorText(failure)}
          </p>
        )}

        <div className="mt-4 max-h-80 overflow-y-auto">
          {state.status === 'loading' && (
            <div className="flex items-center justify-center gap-2 py-8 text-note text-muted">
              <Spinner />
              <span>{t('general.themePlugins.catalogLoading')}</span>
            </div>
          )}

          {state.status === 'failed' && (
            <div className="rounded-card bg-sunk p-4 text-center">
              <p className="text-note text-danger">{errorText(state.error)}</p>
              <Button size="sm" className="mt-3" onClick={() => void refresh()}>
                {t('general.themePlugins.catalogRetry')}
              </Button>
            </div>
          )}

          {state.status === 'ready' && state.plugins.length === 0 && (
            <p className="rounded-card bg-sunk px-4 py-6 text-center text-note text-muted">
              {t('general.themePlugins.catalogEmpty')}
            </p>
          )}

          {state.status === 'ready' && state.plugins.length > 0 && (
            <ul className="flex flex-col gap-2">
              {state.plugins.map((item) => {
                const existing = installedById.get(item.id)
                const hasUpdate =
                  existing !== undefined &&
                  item.version !== undefined &&
                  existing.version !== item.version
                return (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-card bg-sunk px-3 py-2.5 shadow-hair"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-ui font-medium text-fg">{item.name}</span>
                        <OriginBadge origin={item.source} />
                        {item.version && (
                          <span className="font-mono text-[11px] text-faint">{item.version}</span>
                        )}
                      </div>
                      {item.description && (
                        <p className="mt-0.5 truncate text-note text-muted">{item.description}</p>
                      )}
                      {(item.author || item.homepage) && (
                        <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-muted">
                          {item.author && (
                            <span>{t('providers.plugins.author', { author: item.author })}</span>
                          )}
                          {item.author && item.homepage && <span aria-hidden>·</span>}
                          {item.homepage && <HomepageLink href={item.homepage} />}
                        </div>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant={hasUpdate || !existing ? 'primary' : 'secondary'}
                      disabled={opening === item.id}
                      onClick={() => void show(item)}
                    >
                      {opening === item.id && <Spinner />}
                      {hasUpdate
                        ? t('general.themePlugins.catalogUpdate')
                        : existing
                          ? t('general.themePlugins.catalogReinstall')
                          : t('general.themePlugins.catalogInspect')}
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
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
