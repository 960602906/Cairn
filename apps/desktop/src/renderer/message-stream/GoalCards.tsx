/** 消息流里的目标续轮提示行与目标结束卡片（ADR-0047）。 */
import { ChevronRight, CircleCheck, Target } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GoalView, SessionView, UserMessageView } from '@cairn/core'
import type { TokenUsage } from '@cairn/protocol'
import { formatGoalDuration, goalDetailText } from '../goal-display.js'
import { formatTokens } from '../settings/providers-model.js'
import { Button, CairnMark, cn } from '../ui/index.js'
import { textOf } from './model.js'

/**
 * 自动续轮消息（ADR-0047）：不显示成用户气泡，也不提供编辑 / 重新生成。
 */
export function GoalContinuationRow({
  message,
  view,
}: {
  readonly message: UserMessageView
  readonly view: SessionView
}) {
  const { t } = useTranslation('session')
  const [open, setOpen] = useState(false)
  const goal = message.goalId === undefined ? undefined : view.goals[message.goalId]
  const reason = goal?.evaluations.filter((item) => item.seq < message.seq).at(-1)?.reason
  return (
    <div className="w-full self-stretch rounded-card border-[0.5px] border-hair bg-sunk px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <CairnMark size={16} className="shrink-0 text-accent" />
        <span className="shrink-0 text-note font-medium text-fg2">
          {t('goal.continuation.label')}
        </span>
        <span className="min-w-0 flex-1 truncate text-note text-muted" title={reason}>
          {reason ?? t('goal.continuation.fallback')}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-label={t(open ? 'goal.continuation.collapse' : 'goal.continuation.expand')}
          onClick={() => setOpen((value) => !value)}
          className="grid size-6 shrink-0 place-items-center rounded-[5px] text-muted outline-none hover:bg-hover hover:text-fg2 focus-visible:ring-1 focus-visible:ring-accent"
        >
          <ChevronRight
            aria-hidden
            className={cn('size-3.5 transition-transform', open && 'rotate-90')}
          />
        </button>
      </div>
      {open && (
        <p className="mt-2 max-h-60 overflow-y-auto rounded-item bg-raise px-2.5 py-2 text-note whitespace-pre-wrap break-words text-fg2">
          {textOf(message.content)}
        </p>
      )}
    </div>
  )
}

/** 目标结束卡：挂在结束那一轮的消息后面，只在有 `endedTurnId` 时显示。 */
export function GoalEndedCard({
  goal,
  usage,
  onOpen,
}: {
  readonly goal: GoalView
  readonly usage: TokenUsage
  readonly onOpen?: (() => void) | undefined
}) {
  const { t } = useTranslation('session')
  const met = goal.endReason === 'met'
  const warn = goal.endReason === 'impossible' || goal.endReason === 'budget'
  const ended = goal.lifecycle.find((item) => item.kind === 'ended')
  const detail = goalDetailText(goal.endDetail, t)
  const used = ended?.tokens ?? usage.inputTokens + usage.outputTokens
  const tokenBudget = goal.limits.maxTokens
  const tokenText =
    tokenBudget !== undefined
      ? t('goal.panel.tokensBudget', {
          used: formatTokens(used),
          max: formatTokens(tokenBudget),
        })
      : used > 0
        ? t('goal.panel.tokens', { tokens: formatTokens(used) })
        : undefined
  return (
    <section
      aria-label={t('goal.endedCard.label')}
      data-goal={goal.goalId}
      className={cn(
        'flex flex-col gap-1.5 rounded-card border-[0.5px] px-3.5 py-3',
        met
          ? 'border-ok/40 bg-ok-soft'
          : warn
            ? 'border-warn/40 bg-warn-soft'
            : 'border-hair bg-sunk',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {met ? (
          <CircleCheck aria-hidden className="size-4 shrink-0 text-ok" />
        ) : (
          <Target
            aria-hidden
            className={cn('size-4 shrink-0', warn ? 'text-warn' : 'text-muted')}
          />
        )}
        <span className="min-w-0 flex-1 truncate text-note font-medium text-fg">
          {t(`goal.end.${goal.endReason ?? 'user'}`)}
        </span>
        <span className="shrink-0 text-[11px] text-muted">
          {t('goal.panel.endedSummary', {
            turns: ended?.turns ?? goal.turnIds.length,
            duration: formatGoalDuration(ended?.durationMs ?? goal.activeMs),
          })}
        </span>
      </div>
      <p className="line-clamp-2 text-note text-fg2" title={goal.condition}>
        {goal.condition}
      </p>
      {detail !== undefined && (
        <p className="text-note whitespace-pre-wrap break-words text-muted">{detail}</p>
      )}
      {tokenText !== undefined && <p className="text-note text-muted">{tokenText}</p>}
      {onOpen !== undefined && (
        <Button size="sm" variant="ghost" className="self-start" onClick={onOpen}>
          {t('goal.endedCard.open')}
        </Button>
      )}
    </section>
  )
}
