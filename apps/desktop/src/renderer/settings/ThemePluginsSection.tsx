/**
 * 主题插件：切换已安装的主题插件配色。插件本身随应用数据目录提供，不含可执行代码。
 */
import { Check, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { DEFAULT_DARK_SWATCHES, DEFAULT_LIGHT_SWATCHES } from '@cairn/core'
import type { PluginOrigin, ThemePluginTheme, ThemeSwatches } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { DEFAULT_THEME, themeChoice } from '../theme.js'
import { Badge, cn } from '../ui/index.js'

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

const BUILTIN_THEMES: readonly {
  readonly value: 'light' | 'dark'
  readonly label: string
  readonly swatches: ThemeSwatches
}[] = [
  { value: 'light', label: 'general.theme.light', swatches: DEFAULT_LIGHT_SWATCHES },
  { value: 'dark', label: 'general.theme.dark', swatches: DEFAULT_DARK_SWATCHES },
]

export function ThemePluginsSection() {
  const { t } = useTranslation('settings')
  const themePlugins = useSessionStore((s) => s.themePlugins)
  const loadThemePlugins = useSessionStore((s) => s.loadThemePlugins)
  const currentTheme = useSessionStore((s) => themeChoice(s.settings?.theme ?? DEFAULT_THEME))
  const activeThemePlugin = useSessionStore((s) => s.settings?.themePlugin)
  const updateSettings = useSessionStore((s) => s.updateSettings)

  useEffect(() => {
    if (themePlugins === undefined) void loadThemePlugins()
  }, [themePlugins, loadThemePlugins])

  const plugins = themePlugins?.plugins ?? []
  const skipped = themePlugins?.skipped ?? []
  const installedThemes = plugins.flatMap((plugin) => plugin.themes)

  return (
    <>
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
              className="inline-flex items-center gap-1.5 rounded-full bg-sunk py-1 pr-2.5 pl-2.5 text-[12px] text-fg2 shadow-hair"
            >
              <span className="font-medium">{plugin.name}</span>
              <OriginBadge origin={plugin.origin} />
              {plugin.version && (
                <span className="font-mono text-[11px] text-faint">{plugin.version}</span>
              )}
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
    </>
  )
}
