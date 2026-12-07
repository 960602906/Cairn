/**
 * 主进程里的界面文案（通知、原生对话框）。与渲染层共用 `@cairn/i18n` 的文案资源，
 * 按语言缓存实例，避免每次通知都重新解析资源。
 */
import { createI18n, type I18nInstance, type Locale } from '@cairn/i18n'

const instances = new Map<Locale, I18nInstance>()

function instance(locale: Locale): I18nInstance {
  const cached = instances.get(locale)
  if (cached !== undefined) return cached
  const created = createI18n(locale)
  instances.set(locale, created)
  return created
}

export function mainT(
  locale: Locale,
  key: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  return instance(locale).t(key, { ns: 'session', ...params })
}
