/**
 * 插件入口：暂未开放。当前版本的 Agent、模型供应商与主题都由应用内置，
 * 插件能力之后重新规划时从这里接入。
 */
import { Puzzle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { SettingsEmpty } from './Field.js'
import { SettingsHeader } from './SettingsPage.js'

export function PluginsSettings() {
  const { t } = useTranslation('settings')
  return (
    <>
      <SettingsHeader
        icon={<Puzzle />}
        title={t('section.plugins.title')}
        description={t('section.plugins.description')}
      />
      <SettingsEmpty
        icon={<Puzzle />}
        title={t('plugins.title')}
        description={t('plugins.description')}
      />
    </>
  )
}
