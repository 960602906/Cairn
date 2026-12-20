/**
 * Composer 的 placeholder 文案（E 方案）：按平台与会话状态区分。
 *
 * 运行中在空输入框里提示“中断并发送”；其余场景沿用原提示。
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { isMacPlatform } from './layout/shortcuts.js'

export type ComposerPlaceholderState = 'normal' | 'plan' | 'goal' | 'running'

/** 中断并发送的快捷键文案：macOS 用 ⌘Enter，其他平台用 Ctrl+Enter。 */
export const composerInterruptShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘Enter' : 'Ctrl+Enter'

/** 空输入框的提示文案。 */
export function useComposerPlaceholder(state: ComposerPlaceholderState): string {
  const { t } = useTranslation('session')
  const shortcut = useMemo(() => composerInterruptShortcut(), [])
  return useMemo(() => {
    if (state === 'plan') return t('composer.plan.placeholder')
    if (state === 'goal') return t('composer.goal.placeholder')
    if (state === 'running') return t('input.placeholder.running', { shortcut })
    return t('input.placeholder')
  }, [shortcut, state, t])
}
