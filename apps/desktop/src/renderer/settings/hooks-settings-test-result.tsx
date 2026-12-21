import type { HooksTestResult } from '@cairn/protocol'
import { useTranslation } from 'react-i18next'

export function HooksTestResultLine({ result }: { readonly result: HooksTestResult }) {
  const { t } = useTranslation('settings')
  const label =
    result.decision === 'block'
      ? t('hooks.test.blocked', { durationMs: result.durationMs })
      : result.decision === 'error'
        ? t('hooks.test.error', { durationMs: result.durationMs })
        : t('hooks.test.passed', { durationMs: result.durationMs })
  return (
    <div className="mt-2 border-t border-hair pt-2 text-note text-muted">
      <span>{label}</span>
      {result.reasonSummary && (
        <div className="mt-0.5 truncate font-mono text-micro text-fg2">{result.reasonSummary}</div>
      )}
    </div>
  )
}
