import type { HookEvent, HookSettingsEntry } from '@cairn/protocol'
import type { TFunction } from 'i18next'

export function hookEventLabel(event: HookEvent | undefined, t: TFunction<'settings'>): string {
  if (event === undefined) return ''
  const key = `hooks.event.${event}` as const
  return t(key)
}

export function hookEntryDetail(entry: HookSettingsEntry, t: TFunction<'settings'>): string {
  const parts: string[] = []
  if (entry.matcher && entry.matcher.trim() !== '') {
    parts.push(t('hooks.entry.matcher', { matcher: entry.matcher }))
  } else {
    parts.push(t('hooks.entry.matcherAny'))
  }
  if (entry.timeoutMs !== undefined) {
    parts.push(t('hooks.entry.timeout', { seconds: Math.round(entry.timeoutMs / 1000) }))
  }
  if (entry.allowUnattended === true) {
    parts.push(t('hooks.entry.allowUnattended'))
  } else if (entry.event === 'beforeToolCall' || entry.event === 'afterToolCall') {
    parts.push(t('hooks.entry.noUnattended'))
  }
  if (entry.event === 'beforeToolCall') {
    parts.push(t('hooks.entry.beforeToolDenyHint'))
  }
  return parts.join(' · ')
}
