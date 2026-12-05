import { ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TeamSource } from '@cairn/protocol'
import { Badge } from '../ui/index.js'

/** 团队来源标记：内置（绿色盾牌）；用户模板不显示；旧插件来源保留兼容展示。 */
export function TeamOriginBadge({ source }: { readonly source: TeamSource }) {
  const { t } = useTranslation('teams')
  if (source === 'user') return null
  if (source === 'builtin' || source === 'official') {
    return (
      <Badge tone="ok" size="xs" className="[&_svg]:size-3">
        <ShieldCheck />
        {t(source === 'builtin' ? 'source.builtin' : 'source.official')}
      </Badge>
    )
  }
  return (
    <Badge tone="paper" size="xs">
      {t(`source.${source === 'third-party' ? 'thirdParty' : 'local'}`)}
    </Badge>
  )
}
