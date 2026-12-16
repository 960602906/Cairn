/** 消息流末尾的轮次结果条：结局文案 + 可选的「继续」按钮。 */
import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { TONE_SOFT, type outcomePresentation } from '../status-presentation.js'
import { Button } from '../ui/index.js'

type OutcomePresentation = ReturnType<typeof outcomePresentation>

export interface TurnOutcomeProps {
  readonly outcome: ReactNode
  readonly presentation: OutcomePresentation
  readonly canContinue: boolean
  readonly onContinue: ((prompt: string) => void) | undefined
  readonly sendPrompt: (prompt: string) => void
}

export function TurnOutcome({
  outcome,
  presentation,
  canContinue,
  onContinue,
  sendPrompt,
}: TurnOutcomeProps) {
  const { t } = useTranslation('session')
  return (
    <div
      className={`flex items-center gap-3 rounded-card px-3.5 py-2.5 text-ui ${TONE_SOFT[presentation.tone]}`}
    >
      <span role="img" aria-label={t(presentation.iconLabelKey)} className="shrink-0">
        <presentation.Icon aria-hidden className="size-4" />
      </span>
      <p className="min-w-0 flex-1">{outcome}</p>
      {canContinue && (
        <Button
          size="sm"
          onClick={() => {
            const prompt = t('turn.continue.prompt')
            if (onContinue) onContinue(prompt)
            else void sendPrompt(prompt)
          }}
        >
          {t('turn.continue')}
        </Button>
      )}
    </div>
  )
}
