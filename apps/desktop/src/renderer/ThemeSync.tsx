/**
 * 让界面主题跟随设置（M2-01 + 主题插件）：启动时读取设置与已安装主题插件，
 * 之后设置或主题插件变化即时生效。没有设置过主题时跟随系统。不渲染任何内容。
 */
import { useEffect, useMemo } from 'react'
import { useSessionStore } from './store-context.js'
import { applyTheme, DEFAULT_THEME, type ThemeEnvironment } from './theme.js'

export function ThemeSync({ env }: { readonly env?: ThemeEnvironment }) {
  const loadSettings = useSessionStore((s) => s.loadSettings)
  const loadThemePlugins = useSessionStore((s) => s.loadThemePlugins)
  const theme = useSessionStore((s) => s.settings?.theme ?? DEFAULT_THEME)
  const themePluginId = useSessionStore((s) => s.settings?.themePlugin)
  const themePlugins = useSessionStore((s) => s.themePlugins)

  useEffect(() => {
    void loadSettings()
    void loadThemePlugins()
  }, [loadSettings, loadThemePlugins])

  const activePluginTheme = useMemo(() => {
    if (!themePluginId || !themePlugins) return undefined
    for (const plugin of themePlugins.plugins) {
      const match = plugin.themes.find((item) => item.id === themePluginId)
      if (match) return match
    }
    return undefined
  }, [themePluginId, themePlugins])

  useEffect(
    () => applyTheme(theme, env, undefined, activePluginTheme),
    [theme, env, activePluginTheme],
  )
  return null
}
