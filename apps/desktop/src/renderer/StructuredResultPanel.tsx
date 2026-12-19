/**
 * 右侧工作台里的结构化结果详情：审查 findings、探索 output 等完整内容。
 * 由对话列的「在侧栏查看」打开；不是「+」菜单里的常驻入口。
 */
import { useTranslation } from 'react-i18next'
import { StructuredPayloadDetail, type StructuredPayload } from './StructuredReviewResult.js'
import { PanelEmpty } from './ui/index.js'

export function StructuredResultPanel({
  payload,
}: {
  readonly payload: StructuredPayload | undefined
}) {
  const { t } = useTranslation('session')
  if (payload === undefined) {
    return (
      <PanelEmpty hint={t('sidePanel.emptyResultHint')}>{t('sidePanel.emptyResult')}</PanelEmpty>
    )
  }
  return (
    <div
      className="h-full min-h-0 overflow-y-auto overscroll-contain px-3 pt-3 pb-10"
      data-testid="structured-result-panel"
    >
      <StructuredPayloadDetail payload={payload} />
    </div>
  )
}
