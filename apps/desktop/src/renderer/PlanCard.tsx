/**
 * 计划卡片（M3-05）：对话里显示摘要与审批操作，右侧栏只展示完整内容。
 *
 * 步骤与待办条目的图标：未开始空心圆、进行中转圈、完成绿色对勾圆、跳过划线圆；执行中的标记也用转圈，
 * 不用品牌图形。
 */
import {
  Check,
  ChevronRight,
  CircleCheck,
  Copy,
  Download,
  Lightbulb,
  Maximize2,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sessionStatus, type PlanView, type TaskItemView } from '@cairn/core'
import { PLAN_FEEDBACK_MAX, SessionStatuses } from '@cairn/protocol'
import { StepRow, Spinner, TaskProgress, type StepStatus } from './ProgressCard.js'
import { useSessionStore } from './store-context.js'
import { preWrapBreakClass, breakLongUnbrokenClass } from './text-wrap.js'
import { Button, cn, FloatCard, IconButton } from './ui/index.js'

export { TaskProgress } from './ProgressCard.js'

/** 下载与复制使用的完整计划文本。 */
export interface PlanDocumentLabels {
  readonly files: string
  readonly steps: string
  readonly risks: string
  readonly verification: string
  readonly none: string
}

const DEFAULT_PLAN_LABELS: PlanDocumentLabels = {
  files: 'Files',
  steps: 'Steps',
  risks: 'Risks',
  verification: 'Verification',
  none: 'None',
}

export function planDocument(
  plan: PlanView,
  labels: PlanDocumentLabels = DEFAULT_PLAN_LABELS,
): string {
  // 执行时的修订会清掉旧 Markdown；复制/下载必须反映当前步骤。
  if (plan.content.markdown.trim() !== '') return plan.content.markdown.trim()
  const { goal, files, risks, verification } = plan.content
  return [
    `# ${goal}`,
    `## ${labels.files}`,
    ...(files.length === 0 ? [labels.none] : files.map((file) => `- ${file}`)),
    `## ${labels.steps}`,
    ...plan.steps.map((step, index) => `${index + 1}. ${step.title}`),
    `## ${labels.risks}`,
    risks.trim() || labels.none,
    `## ${labels.verification}`,
    verification.trim() || labels.none,
  ].join('\n\n')
}

/** 摘要只保留标题和几行正文，避免计划占满整个对话区。 */
export function planPreview(
  plan: PlanView,
  labels: PlanDocumentLabels = DEFAULT_PLAN_LABELS,
): string {
  const markdown = planDocument(plan, labels)
  const lines = markdown.split('\n')
  if (lines[0]?.replace(/^#+\s*/, '').trim() === plan.content.goal.trim()) lines.shift()
  return lines.join('\n').trim()
}

/**
 * 待审批计划的操作条：浮在输入框上方，计划正文仍留在对话里。
 *
 * 「取消」放弃这份计划：不再开始新的一轮，也不执行；计划卡片留在对话里并标记为已取消。
 * 计划模式的那一轮在 `propose_plan` 之后已经结束，没有在等结果，所以取消不需要回传任何东西。
 */
export function PlanActions({ plan }: { readonly plan: PlanView | undefined }) {
  const { t } = useTranslation('session')
  const approvePlan = useSessionStore((s) => s.approvePlan)
  const replan = useSessionStore((s) => s.replan)
  const abandonPlan = useSessionStore((s) => s.abandonPlan)
  const [replanDraft, setReplanDraft] = useState<{
    readonly planId: string
    readonly feedback: string
  }>()
  // 草稿跟着计划走：旧计划被拒绝后组件可能短暂返回 null，不能把表单状态带到下一份计划。
  const replanning =
    plan !== undefined && plan.status === 'proposed' && replanDraft?.planId === plan.planId
  const feedback = replanning && replanDraft !== undefined ? replanDraft.feedback : ''
  const busy = useSessionStore((s) => {
    const id = s.activeSessionId
    if (id === undefined) return false
    if (s.awaitingTurn[id]) return true
    const view = s.views[id]
    if (!view) return false
    const status = sessionStatus(view)
    return status === 'running' || status === SessionStatuses.WAITING_APPROVAL
  })
  const note = feedback.trim()
  if (!plan || plan.status !== 'proposed') return null
  return (
    <FloatCard aria-label={t('plan.actions')}>
      <div className="flex items-center gap-2">
        <Lightbulb aria-hidden className="size-3.5 shrink-0 text-accent" />
        <span
          className="min-w-0 flex-1 truncate text-note font-medium text-fg"
          title={plan.content.goal}
        >
          {plan.content.goal}
        </span>
        {!replanning && (
          <span className="flex shrink-0 items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => void approvePlan(plan.planId)}
            >
              {t('plan.approve')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => setReplanDraft({ planId: plan.planId, feedback: '' })}
            >
              {t('plan.replan')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void abandonPlan(plan.planId)}
            >
              {t('plan.cancelPlan')}
            </Button>
          </span>
        )}
      </div>
      {replanning && (
        <form
          className="mt-2 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (note === '' || busy) return
            void replan(plan.planId, note)
          }}
        >
          <textarea
            aria-label={t('plan.replan')}
            rows={2}
            value={feedback}
            maxLength={PLAN_FEEDBACK_MAX}
            disabled={busy}
            placeholder={t('plan.replanPlaceholder')}
            onChange={(event) =>
              setReplanDraft({ planId: plan.planId, feedback: event.target.value })
            }
            className="w-full resize-none rounded-item bg-sunk px-3 py-2 text-ui text-fg outline-none placeholder:text-faint"
          />
          <div className="flex gap-2">
            <Button variant="primary" size="sm" type="submit" disabled={busy || note === ''}>
              {t('plan.replanSubmit')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              disabled={busy}
              onClick={() => setReplanDraft(undefined)}
            >
              {t('plan.replanBack')}
            </Button>
          </div>
        </form>
      )}
    </FloatCard>
  )
}

/** 对话里的计划只显示目标、摘要、下载/复制/侧栏入口和审批操作。 */
export function PlanSummaryCard({
  plan,
  onOpen,
  progressSteps,
}: {
  readonly plan: PlanView
  readonly onOpen: (planId: string) => void
  /** 执行进度（优先于计划快照上的步骤状态）。 */
  readonly progressSteps?: readonly TaskItemView[]
}) {
  const { t } = useTranslation('session')
  const [copied, setCopied] = useState(false)
  const steps = progressSteps ?? plan.steps
  const executing = plan.status === 'approved' && planInProgress(plan, steps)
  const status =
    plan.status === 'proposed'
      ? t('plan.short.proposed')
      : executing
        ? t('plan.short.approved')
        : plan.status === 'approved'
          ? t('plan.short.completed')
          : plan.feedback
            ? t('plan.short.replanned')
            : t('plan.short.rejected')
  const labels: PlanDocumentLabels = {
    files: t('plan.files'),
    steps: t('plan.steps'),
    risks: t('plan.risks'),
    verification: t('plan.verification'),
    none: t('plan.none'),
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(planDocument(plan, labels))
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([planDocument(plan, labels)], { type: 'text/markdown;charset=utf-8' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = `${plan.planId}.md`
    document.body.append(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }
  return (
    <article className="mt-3 overflow-hidden rounded-card border-hairline border-hair bg-raise shadow-hair2">
      <header className="flex h-10 items-center gap-2 border-b-hairline border-hair px-3">
        <Lightbulb aria-hidden className="size-3.5 text-faint" />
        <span className="text-note font-medium text-fg2">{t('plan.title')}</span>
        <span
          className={cn(
            'flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-micro',
            executing
              ? 'bg-accent-soft text-accent'
              : plan.status === 'approved'
                ? 'bg-sunk text-ok'
                : 'bg-sunk text-muted',
          )}
        >
          {executing ? (
            <Spinner size={11} />
          ) : plan.status === 'approved' ? (
            <CircleCheck aria-hidden className="size-3 shrink-0" />
          ) : null}
          {status}
        </span>
        <span className="ml-auto flex shrink-0 items-center">
          <IconButton label={t('plan.download')} size="icon-sm" onClick={download}>
            <Download />
          </IconButton>
          <IconButton
            label={copied ? t('plan.copied') : t('plan.copy')}
            size="icon-sm"
            onClick={() => void copy()}
          >
            {copied ? <Check /> : <Copy />}
          </IconButton>
          <IconButton label={t('plan.openSide')} size="icon-sm" onClick={() => onOpen(plan.planId)}>
            <Maximize2 />
          </IconButton>
        </span>
      </header>
      <button
        type="button"
        aria-label={t('plan.summary.open', { goal: plan.content.goal })}
        onClick={() => onOpen(plan.planId)}
        className="block w-full px-4 py-3 text-left transition-colors hover:bg-sunk"
      >
        <h3 className="text-heading text-fg">{plan.content.goal}</h3>
        <p className="mt-1.5 line-clamp-3 whitespace-pre-line text-ui text-fg2">
          {planPreview(plan, labels)}
        </p>
      </button>
    </article>
  )
}

/** 计划还有没做完的步骤；可传入关联待办列表里的进度（ADR-0038）。 */
export function planInProgress(
  plan: PlanView,
  steps: readonly { readonly status: StepStatus }[] = plan.steps,
): boolean {
  return steps.some((step) => step.status === 'pending' || step.status === 'in_progress')
}

/** 计划进度：沿用计划标题与步骤，内部与通用进度卡一致。 */
export function PlanProgress({
  plan,
  running,
  onOpen,
}: {
  readonly plan: PlanView
  /** 会话正在运行（Agent 正在执行步骤）。 */
  readonly running?: boolean
  readonly onOpen: () => void
}) {
  return (
    <TaskProgress
      list={{
        title: plan.content.goal,
        items: plan.steps.map((step) => ({
          itemId: step.id,
          title: step.title,
          status: step.status,
          ...(step.note ? { note: step.note } : {}),
        })),
      }}
      {...(running !== undefined ? { running } : {})}
      onOpen={onOpen}
    />
  )
}

/** 右侧栏的完整计划：只展示内容，不重复审批操作。铺在侧栏纸面上，不再套一层卡片。 */
export function PlanDetails({
  plan,
  steps,
  running,
}: {
  readonly plan: PlanView
  /** 执行中的步骤来自关联待办列表（ADR-0038）；省略时用计划快照。 */
  readonly steps?: readonly TaskItemView[]
  /** 会话正在运行（Agent 正在执行步骤）。 */
  readonly running?: boolean
}) {
  const { t } = useTranslation('session')
  const label = 'text-caption font-medium tracking-[0.02em] text-faint'
  const rows =
    steps ??
    plan.steps.map((step) => ({
      itemId: step.id,
      title: step.title,
      status: step.status,
      ...(step.note ? { note: step.note } : {}),
    }))
  return (
    <article aria-label={t('plan.title')} className="flex flex-col gap-5 px-4 pt-2 pb-5">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-heading leading-snug text-fg">{plan.content.goal}</h3>
        {running && (
          <span className="mt-1 flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-micro text-accent">
            <Spinner size={10} />
            {t('plan.progress.running')}
          </span>
        )}
      </div>
      <section>
        <h4 className={label}>{t('plan.steps')}</h4>
        <ol className="mt-2 flex flex-col gap-2.5">
          {rows.map((step) => (
            <StepRow
              key={step.itemId}
              status={step.status}
              title={step.title}
              {...(step.note !== undefined ? { note: step.note } : {})}
              {...(running !== undefined ? { running } : {})}
            />
          ))}
        </ol>
      </section>
      <section>
        <h4 className={label}>{t('plan.files')}</h4>
        {plan.content.files.length === 0 ? (
          <p className="mt-1.5 text-ui text-fg2">{t('plan.none')}</p>
        ) : (
          <ul className="mt-1.5 flex flex-col gap-1 font-mono text-note text-fg2">
            {plan.content.files.map((file) => (
              <li key={file} className="break-all">
                {file}
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-ui text-fg2">
        <span className={cn('block', label)}>{t('plan.risks')}</span>
        <span className={cn('mt-1.5 block', preWrapBreakClass)}>
          {plan.content.risks.trim() || t('plan.none')}
        </span>
      </p>
      <p className="text-ui text-fg2">
        <span className={cn('block', label)}>{t('plan.verification')}</span>
        <span className={cn('mt-1.5 block', preWrapBreakClass)}>
          {plan.content.verification.trim() || t('plan.none')}
        </span>
      </p>
      {plan.content.markdown.trim() !== '' && (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-note text-muted hover:text-fg2 [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform group-open:rotate-90"
            />
            {t('plan.markdown')}
          </summary>
          <pre className={cn('mt-2 font-sans text-ui text-fg2', preWrapBreakClass)}>
            {plan.content.markdown}
          </pre>
        </details>
      )}
      {plan.status === 'approved' && (
        <p className="text-note text-muted">{t('plan.status.approved')}</p>
      )}
      {plan.status === 'rejected' && (
        <p className="text-note text-muted">
          {plan.feedback ? t('plan.status.replanned') : t('plan.status.rejected')}
          {plan.feedback && (
            <span className={cn('mt-1 block text-fg2', breakLongUnbrokenClass)}>
              {t('plan.feedback', { feedback: plan.feedback })}
            </span>
          )}
        </p>
      )}
    </article>
  )
}
