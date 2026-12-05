/**
 * 主题：跟随系统、浅色 / 深色基础配色，以及从旧主题插件内置的 Prism 冷调 / 暖调套装。
 */
import { Check } from 'lucide-react'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useSessionStore } from '../store-context.js'
import {
  DEFAULT_THEME,
  previewPalettes,
  THEME_CHOICES,
  themeChoice,
  type ThemeChoice,
} from '../theme.js'
import { cn } from '../ui/index.js'

/** 用目标主题的令牌画预览：在子树里覆盖 `data-theme`，颜色随当前令牌定义解析。 */
function SwatchBar({ theme }: { readonly theme: ThemeChoice }) {
  return (
    <span
      aria-hidden
      className="inline-flex h-5 w-14 shrink-0 overflow-hidden rounded-[6px] shadow-hair2"
    >
      {previewPalettes(theme).map((palette) => (
        <span key={palette} data-theme={palette} className="flex h-full flex-1">
          <span className="h-full flex-1 bg-chrome" />
          <span className="h-full flex-[1.4] bg-paper" />
          <span className="h-full flex-1 bg-raise" />
          <span className="h-full w-2 shrink-0 bg-accent" />
        </span>
      ))}
    </span>
  )
}

export function ThemeSection() {
  const { t } = useTranslation('settings')
  const currentTheme = useSessionStore((s) => themeChoice(s.settings?.theme ?? DEFAULT_THEME))
  const loaded = useSessionStore((s) => s.settings !== undefined)
  const loadSettings = useSessionStore((s) => s.loadSettings)
  const updateSettings = useSessionStore((s) => s.updateSettings)

  useEffect(() => {
    if (!loaded) void loadSettings()
  }, [loaded, loadSettings])

  return (
    <div
      role="radiogroup"
      aria-label={t('general.theme.label')}
      className="grid grid-cols-1 gap-2 min-[700px]:grid-cols-2"
    >
      {THEME_CHOICES.map(({ value, label }) => {
        const active = currentTheme === value
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => void updateSettings({ theme: value })}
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
              <SwatchBar theme={value} />
              {active && <Check className="size-4 text-accent" />}
            </span>
          </button>
        )
      })}
    </div>
  )
}
