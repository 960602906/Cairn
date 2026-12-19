/**
 * 目标面板（ADR-0047）：条件、状态与原因、预算、判定时间线与操作。
 *
 * 面板读取当前会话的目标投影；回退移除目标、清除或换成新目标时随投影一起更新，
 * 不保留旧引用。已结束的目标留在历史里，未结束的目标同时显示在输入框上方的目标条里。
 */
import {
  ChevronRight,
  CirclePause,
  Pencil,
  Play,
  Target,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { Children, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { goalUsage, openGoal, type GoalView } from '@cairn/core'
import type { TFunction } from '@cairn/i18n'
import { GOAL_CONDITION_MAX, type GoalVerdict, type TokenUsage } from '@cairn/protocol'
import { goalErrorNoticeKey } from './composer-commands.js'
import { formatGoalDuration, goalDetailText } from './goal-display.js'
import { goalSessionBusy, useGoalElapsed } from './GoalBar.js'
import { modelLabel } from './model-labels.js'
import { ProgressPanel } from './ProgressCard.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { formatTokens } from './settings/providers-model.js'
import { useSessionStore } from './store-context.js'
import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  PanelEmpty,
  PanelSectionTitle,
} from './ui/index.js'

const VERDICT_CLASS: Readonly<Record<GoalVerdict, string>> = {
  met: 'bg-ok-soft text-ok',
  not_met: 'bg-warn-soft text-warn',
  impossible: 'bg-danger-soft text-danger',
}

const STATUS_CLASS = {
  active: 'bg-accent-soft text-accent',
  paused: 'bg-warn-soft text-warn',
  ended: 'bg-sunk text-muted',
} as const

export function reasonText(goal: GoalView, t: (key: string) => string): string | undefined {
  if (goal.status === 'paused' && goal.pauseReason !== undefined) {
    return t(`goal.pause.${goal.pauseReason}`)
  }
  if (goal.status === 'ended' && goal.endReason !== undefined) {
    return t(`goal.end.${goal.endReason}`)
  }
  return undefined
}

function GoalEvaluations({ goal }: { readonly goal: GoalView }) {
  const { t } = useTranslation('session')
  const providers = useSessionStore((s) => s.settings?.providers) ?? []
  return (
    <section aria-label={t('goal.panel.evaluations')} className="border-t-hairline border-hair p-3">
      <PanelSectionTitle title={t('goal.panel.evaluations')} count={goal.evaluations.length} />
      {goal.evaluations.length === 0 ? (
        <p className="mt-2 text-note text-muted">{t('goal.panel.noEvaluations')}</p>
      ) : (
        <ol className="mt-2 flex flex-col gap-2">
          {goal.evaluations.map((evaluation, index) => {
            // 判定模型通常整段不变；只在换模型的那次判定上再说一遍，省掉每行重复的噪音。
            const previous = goal.evaluations[index - 1]
            const showModel =
              previous === undefined ||
              previous.model.providerId !== evaluation.model.providerId ||
              previous.model.modelId !== evaluation.model.modelId
            return (
              <li
                key={`${evaluation.seq}-${index}`}
                className="rounded-item bg-sunk px-3 py-2 text-note"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'rounded-xs px-1.5 py-0.5 text-micro',
                      VERDICT_CLASS[evaluation.verdict],
                    )}
                  >
                    {t(`goal.verdict.${evaluation.verdict}`)}
                  </span>
                  {showModel && (
                    <span className="text-micro text-muted">
                      {t('goal.panel.modelValue', {
                        model: modelLabel(evaluation.model, providers),
                      })}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 whitespace-pre-wrap break-words text-fg2">
                  {evaluation.reason}
                </p>
                {evaluation.evidence.length > 0 && (
                  <div className="mt-1.5">
                    <span className="text-micro text-muted">{t('goal.panel.evidenceLabel')}</span>
                    <ul className="mt-1 flex flex-wrap gap-1">
                      {evaluation.evidence.map((item, evidenceIndex) => (
                        <li
                          key={`${item.kind}-${item.ref}-${evidenceIndex}`}
                          title={item.note}
                          className="max-w-full truncate rounded-xs bg-raise px-1.5 py-0.5 font-mono text-micro text-fg2"
                        >
                          {t(`goal.evidence.kind.${item.kind}`)} · {item.ref}
                          {item.note !== undefined && (
                            <span className="ml-1 font-sans text-muted">{item.note}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

const NO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 }

const usageTotal = (usage: TokenUsage): number => usage.inputTokens + usage.outputTokens

/** 目标用量的展示文案：用量大于 0 时显示已用量，避免给没有用量记录的目标凭空加一项。 */
function goalTokenText(used: number, t: TFunction): string | undefined {
  return used > 0 ? t('goal.panel.tokens', { tokens: formatTokens(used) }) : undefined
}

/** 元信息的一行：各项之间用淡色圆点隔开；圆点跟着前一项走，窄栏换行时不会落到行首。 */
function GoalMeta({ children }: { readonly children: ReactNode }) {
  const items = Children.toArray(children)
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-muted">
      {items.map((item, index) => (
        <span key={index} className="inline-flex items-center gap-x-1.5">
          {item}
          {index < items.length - 1 && (
            <span aria-hidden className="text-faint">
              ·
            </span>
          )}
        </span>
      ))}
    </div>
  )
}

/** 最近一次已结束目标的只读摘要：条件、结局与判定时间线，供结果卡「查看目标」跳进面板后阅读。 */
function EndedGoalSummary({
  goal,
  usage,
}: {
  readonly goal: GoalView
  readonly usage: TokenUsage
}) {
  const { t } = useTranslation('session')
  const ended = goal.lifecycle.find((item) => item.kind === 'ended')
  const detail = goalDetailText(goal.endDetail, t)
  const reason = reasonText(goal, t)
  const tokenText = goalTokenText(ended?.tokens ?? usageTotal(usage), t)
  return (
    <div>
      <section aria-label={t('goal.panel.label')} className="p-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
          <span className="text-muted">{t('goal.panel.condition')}</span>
          <span className={cn('rounded-xs px-1.5 py-0.5', STATUS_CLASS.ended)}>
            {t('goal.status.ended')}
          </span>
          {reason !== undefined && <span className="text-muted">{reason}</span>}
        </div>
        <p className="mt-1.5 whitespace-pre-wrap break-words text-ui text-fg">{goal.condition}</p>
        <GoalMeta>
          {t('goal.panel.endedSummary', {
            turns: ended?.turns ?? goal.turnIds.length,
            duration: formatGoalDuration(ended?.durationMs ?? goal.activeMs),
          })}
          {tokenText}
        </GoalMeta>
        {detail !== undefined && (
          <p className="mt-1.5 whitespace-pre-wrap break-words text-note text-muted">{detail}</p>
        )}
        <p className="mt-2 text-caption text-faint">{t('goal.panel.evidenceDisclaimer')}</p>
        <p className="mt-1 text-caption text-faint">{t('goal.panel.newHint')}</p>
      </section>
      <GoalEvaluations goal={goal} />
    </div>
  )
}

function GoalHistoryItem({ goal, usage }: { readonly goal: GoalView; readonly usage: TokenUsage }) {
  const { t } = useTranslation('session')
  const [open, setOpen] = useState(false)
  const ended = goal.lifecycle.find((item) => item.kind === 'ended')
  const detail = goalDetailText(goal.endDetail, t)
  const tokenText = goalTokenText(ended?.tokens ?? usageTotal(usage), t)
  return (
    <li className="rounded-item bg-sunk">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-2 rounded-item px-3 py-2 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
      >
        <ChevronRight
          aria-hidden
          className={cn('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-90')}
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-note text-fg2" title={goal.condition}>
              {goal.condition}
            </span>
            <span className="shrink-0 rounded-xs bg-raise px-1.5 py-0.5 text-micro text-muted">
              {t(`goal.end.${goal.endReason ?? 'user'}`)}
            </span>
          </span>
          <span className="mt-0.5 block text-micro text-muted">
            {t('goal.panel.endedSummary', {
              turns: ended?.turns ?? goal.turnIds.length,
              duration: formatGoalDuration(ended?.durationMs ?? goal.activeMs),
            })}
            {tokenText !== undefined && ` · ${tokenText}`}
          </span>
        </span>
      </button>
      {open && (
        <div className="pr-3 pb-2 pl-8">
          {detail !== undefined && (
            <p className="whitespace-pre-wrap break-words text-note text-muted">{detail}</p>
          )}
          <p className="mt-1.5 text-micro text-faint">{t('goal.panel.evidenceDisclaimer')}</p>
        </div>
      )}
      {open && <GoalEvaluations goal={goal} />}
    </li>
  )
}

function GoalHistory({
  goals,
  view,
}: {
  readonly goals: readonly GoalView[]
  readonly view: SessionPanelContext['view']
}) {
  const { t } = useTranslation('session')
  return (
    <section aria-label={t('goal.panel.history')} className="border-t-hairline border-hair p-3">
      <PanelSectionTitle title={t('goal.panel.history')} count={goals.length} />
      <ul className="mt-2 flex flex-col gap-1.5">
        {goals.map((goal) => (
          <GoalHistoryItem
            key={goal.goalId}
            goal={goal}
            usage={view === undefined ? NO_USAGE : goalUsage(view, goal)}
          />
        ))}
      </ul>
    </section>
  )
}

function OpenGoal({
  sessionId,
  status,
  goal,
  usage,
}: {
  readonly sessionId: string
  readonly status: SessionPanelContext['status']
  readonly goal: GoalView
  readonly usage: TokenUsage
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const pauseGoal = useSessionStore((s) => s.pauseGoal)
  const resumeGoal = useSessionStore((s) => s.resumeGoal)
  const clearGoal = useSessionStore((s) => s.clearGoal)
  const updateGoalCondition = useSessionStore((s) => s.updateGoalCondition)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [confirmClear, setConfirmClear] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const elapsed = useGoalElapsed(goal)
  const tokenText = goalTokenText(usageTotal(usage), t)
  const busy = goalSessionBusy(status)
  const paused = goal.status === 'paused'
  const reason = reasonText(goal, t)
  const detail = goalDetailText(paused ? goal.pauseDetail : goal.endDetail, t)
  const run = async (action: () => Promise<{ ok: boolean; code?: string }>) => {
    if (pending) return
    setPending(true)
    setError(undefined)
    const outcome = await action()
    setPending(false)
    if (!outcome.ok) setError(goalErrorNoticeKey(outcome.code ?? 'unknown'))
  }
  const startEdit = () => {
    setDraft(goal.condition)
    setError(undefined)
    setEditing(true)
    queueMicrotask(() => inputRef.current?.select())
  }
  const cancelEdit = () => {
    setEditing(false)
    setDraft('')
    setError(undefined)
  }
  const saveEdit = async () => {
    const next = draft.trim()
    if (next.length === 0) {
      setError('goal.bar.conditionEmpty')
      return
    }
    if (next.length > GOAL_CONDITION_MAX) {
      setError('goal.bar.conditionTooLong')
      return
    }
    if (next === goal.condition) {
      cancelEdit()
      return
    }
    if (pending) return
    setPending(true)
    setError(undefined)
    const outcome = await updateGoalCondition(sessionId, next)
    setPending(false)
    if (!outcome.ok) {
      setError(goalErrorNoticeKey(outcome.code ?? 'unknown'))
      return
    }
    setEditing(false)
    setDraft('')
  }
  return (
    <div>
      <section aria-label={t('goal.panel.label')} className="p-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
          <span className="text-muted">{t('goal.panel.condition')}</span>
          <span className={cn('rounded-xs px-1.5 py-0.5', STATUS_CLASS[goal.status])}>
            {t(`goal.status.${goal.status}`)}
          </span>
          {reason !== undefined && <span className="text-muted">{reason}</span>}
        </div>
        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            aria-label={t('goal.bar.conditionInput')}
            disabled={pending}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // 输入法组字中的 Enter 用于选词，不保存。
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                void saveEdit()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                cancelEdit()
              }
            }}
            className="mt-1.5 w-full rounded-xs border-hairline border-hair bg-sunk px-2 py-1.5 text-ui text-fg outline-none focus-visible:ring-1 focus-visible:ring-accent"
          />
        ) : (
          <p className="mt-1.5 whitespace-pre-wrap break-words text-ui text-fg">{goal.condition}</p>
        )}
        <GoalMeta>
          {t('goal.panel.turnsUsed', { used: goal.turnIds.length })}
          {`${t('goal.panel.duration')} ${formatGoalDuration(elapsed)}`}
          {tokenText}
        </GoalMeta>
        {detail !== undefined && (
          <p className="mt-1.5 whitespace-pre-wrap break-words text-note text-muted">{detail}</p>
        )}
        {paused && goal.pauseReason === 'judge_error' && (
          <p className="mt-1 whitespace-pre-wrap break-words text-caption text-muted">
            {t('goal.panel.judgeErrorHint')}
          </p>
        )}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {editing ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={pending}
                onClick={() => void saveEdit()}
              >
                {t('goal.panel.saveCondition')}
              </Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={cancelEdit}>
                {t('goal.panel.cancelCondition')}
              </Button>
            </>
          ) : (
            <>
              {paused ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || pending}
                  title={busy ? t('goal.panel.resumeBlocked') : undefined}
                  onClick={() => void run(() => resumeGoal(sessionId))}
                >
                  <Play aria-hidden className="size-3.5" />
                  {t('goal.panel.resume')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => void run(() => pauseGoal(sessionId))}
                >
                  <CirclePause aria-hidden className="size-3.5" />
                  {t('goal.panel.pause')}
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={pending} onClick={startEdit}>
                <Pencil aria-hidden className="size-3.5" />
                {t('goal.panel.editCondition')}
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={pending || editing}
            className="text-danger hover:bg-danger-soft hover:text-danger"
            onClick={() => setConfirmClear(true)}
          >
            <Trash2 aria-hidden className="size-3.5" />
            {t('goal.panel.clear')}
          </Button>
        </div>
        {error !== undefined && (
          <p role="status" className="mt-2 text-note text-muted">
            {t(error)}
          </p>
        )}
        <p className="mt-2 text-caption text-faint">{t('goal.panel.evidenceDisclaimer')}</p>
        <p className="mt-1 text-caption text-faint">{t('goal.panel.clearHint')}</p>
      </section>
      <GoalEvaluations goal={goal} />
      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent tone="danger" icon={<TriangleAlert />}>
          <DialogTitle>{t('goal.panel.clearConfirmTitle')}</DialogTitle>
          <DialogDescription>{t('goal.panel.clearConfirmDescription')}</DialogDescription>
          <DialogFooter>
            <DialogClose asChild>
              <Button size="lg">{tc('action.cancel')}</Button>
            </DialogClose>
            <Button
              size="lg"
              variant="danger"
              onClick={() => {
                setConfirmClear(false)
                void run(() => clearGoal(sessionId))
              }}
            >
              {t('goal.panel.clearConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 目标区块内容：无进行中与历史目标时返回 `null`，供统一进度面板按需拼装。 */
export function GoalSection({ sessionId, view, status }: SessionPanelContext) {
  const goal = view === undefined ? undefined : openGoal(view)
  const history =
    view === undefined
      ? []
      : view.goalOrder.flatMap((goalId) => {
          const item = view.goals[goalId]
          return item !== undefined && item.status === 'ended' ? [item] : []
        })
  history.reverse()
  if (goal !== undefined) {
    return (
      <>
        <OpenGoal
          sessionId={sessionId}
          status={status}
          goal={goal}
          usage={view === undefined ? NO_USAGE : goalUsage(view, goal)}
        />
        {history.length > 0 && <GoalHistory goals={history} view={view} />}
      </>
    )
  }
  if (history.length === 0) return null
  // history.length > 0：第一条是最近结束的目标，其余进历史列表。
  const latestEnded = history[0] as GoalView
  const olderHistory = history.slice(1)
  return (
    <>
      <EndedGoalSummary
        goal={latestEnded}
        usage={view === undefined ? NO_USAGE : goalUsage(view, latestEnded)}
      />
      {olderHistory.length > 0 && <GoalHistory goals={olderHistory} view={view} />}
    </>
  )
}

export function GoalPanel(context: SessionPanelContext) {
  const { t } = useTranslation('session')
  const body = GoalSection(context)
  if (body === null) {
    return (
      <PanelEmpty icon={<Target />} hint={t('goal.panel.newHint')}>
        {t('goal.panel.empty')}
      </PanelEmpty>
    )
  }
  return <ProgressPanel label={t('sidePanel.goal')}>{body}</ProgressPanel>
}
