/**
 * 统一的进度展示（M11-07）：计划步骤、任务列表与目标面板共用同一套步骤行、状态与卡片外壳。
 *
 * 只统一展示层，不合并三种机制：计划仍有审批与只读轮次，任务列表仍由宿主推进，目标模式仍有独立
 * 判定与续轮。这里的组件不读取任何 store，只接收已经算好的状态。
 */
import {
  ChevronDown,
  Circle,
  CircleCheck,
  CirclePause,
  CircleSlash,
  ListTodo,
  LoaderCircle,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TaskListView } from '@cairn/core'
import { IconButton, cn } from './ui/index.js'

export type StepStatus = 'pending' | 'in_progress' | 'done' | 'skipped'

/** 执行中的转圈（步骤状态、进度卡的“执行中”标记）。 */
export function Spinner({ size }: { readonly size: number }) {
  return (
    <LoaderCircle
      aria-hidden
      style={{ width: size, height: size, animationDuration: '1.4s' }}
      strokeWidth={2.4}
      className="shrink-0 animate-spin"
    />
  )
}

export function isStepPaused(status: StepStatus, running: boolean | undefined): boolean {
  return status === 'in_progress' && running === false
}

/** 步骤与待办条目的图标：未开始空心圆、进行中转圈（停止时显示暂停）、完成绿色对勾圆、跳过划线圆。 */
export function StepIcon({
  status,
  running,
}: {
  readonly status: StepStatus
  readonly running?: boolean | undefined
}) {
  if (isStepPaused(status, running)) {
    return <CirclePause aria-hidden className="size-3.5 shrink-0 text-muted" />
  }
  switch (status) {
    case 'in_progress':
      return (
        <LoaderCircle
          aria-hidden
          strokeWidth={2.4}
          style={{ animationDuration: '1.4s' }}
          className="size-3.5 shrink-0 animate-spin text-accent"
        />
      )
    case 'done':
      return <CircleCheck aria-hidden className="size-3.5 shrink-0 text-ok" />
    case 'skipped':
      return <CircleSlash aria-hidden className="size-3.5 shrink-0 text-faint" />
    default:
      return <Circle aria-hidden className="size-3.5 shrink-0 text-faint" />
  }
}

/** 一行步骤：图标、标题、备注与状态文案。计划详情与进度卡共用。 */
export function StepRow({
  status,
  title,
  note,
  running,
  align = 'start',
}: {
  readonly status: StepStatus
  readonly title: string
  readonly note?: string | undefined
  /** 会话正在运行；`false` 时把进行中的步骤显示为暂停。 */
  readonly running?: boolean | undefined
  readonly align?: 'start' | 'center' | undefined
}) {
  const { t } = useTranslation('session')
  return (
    <li className={cn('flex gap-2.5 text-ui', align === 'center' ? 'items-center' : 'items-start')}>
      <span className="mt-[3px] flex">
        <StepIcon status={status} running={running} />
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            status === 'done' || status === 'skipped' ? 'text-muted' : 'text-fg',
            'break-words',
          )}
        >
          {title}
        </p>
        {note !== undefined && note !== '' && (
          <p className="mt-1 text-note text-muted">{t('plan.note', { note })}</p>
        )}
      </div>
      <span className="mt-px shrink-0 text-caption text-muted">
        {t(isStepPaused(status, running) ? 'plan.step.paused' : `plan.step.${status}`)}
      </span>
    </li>
  )
}

/** 进度卡只需要标题与条目；计划视图与待办列表都能直接传入。 */
export type ProgressList = Pick<TaskListView, 'title' | 'items'>

/**
 * 待办列表进度卡（ADR-0038）：在 840px 消息列末尾展示，计划关联列表与普通轮次的临时列表共用。
 * 默认展开完整列表；标题行可选手动收起。只有计划来源的列表提供 `onOpen`（打开完整计划）。
 */
export function TaskProgress({
  list,
  running,
  onOpen,
  labelKey = 'plan.progress.label',
}: {
  readonly list: ProgressList
  /** 会话正在运行（Agent 正在执行）。 */
  readonly running?: boolean
  /** 打开计划侧栏；临时列表没有可打开的详情。 */
  readonly onOpen?: () => void
  readonly labelKey?: 'plan.progress.label' | 'taskList.progress.label'
}) {
  const { t } = useTranslation('session')
  const [expanded, setExpanded] = useState(true)
  const finished = list.items.filter(
    (item) => item.status === 'done' || item.status === 'skipped',
  ).length
  const allDone = finished === list.items.length && list.items.length > 0
  const current =
    list.items.find((item) => item.status === 'in_progress') ??
    list.items.find((item) => item.status === 'pending')
  const title = expanded || !current ? list.title : current.title
  return (
    <section
      data-chat-task-progress=""
      aria-label={t(labelKey)}
      className="w-full overflow-hidden rounded-card bg-sunk shadow-hair"
    >
      <div className="flex h-9 items-center gap-2 pr-1.5 pl-3">
        <ListTodo
          aria-hidden
          className={cn('size-3.5 shrink-0', running ? 'text-accent' : 'text-muted')}
        />
        {onOpen ? (
          <button
            type="button"
            title={t('plan.openSide')}
            onClick={onOpen}
            className="min-w-0 flex-1 truncate rounded-xs text-left text-note font-medium text-fg outline-none hover:underline focus-visible:ring-1 focus-visible:ring-accent"
          >
            {title}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-note font-medium text-fg">{title}</span>
        )}
        {running ? (
          <span className="flex shrink-0 items-center gap-1 text-micro text-accent">
            <Spinner size={12} />
            {t('plan.progress.running')}
          </span>
        ) : allDone ? (
          <span className="flex shrink-0 items-center gap-1 text-micro text-ok">
            <CircleCheck aria-hidden className="size-3 shrink-0" />
            {t('plan.step.done')}
          </span>
        ) : null}
        <span className="tabular shrink-0 text-note text-muted">
          {t('plan.progress.count', { done: finished, total: list.items.length })}
        </span>
        <IconButton
          label={t(expanded ? 'plan.progress.collapse' : 'plan.progress.expand')}
          size="icon-sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronDown className={cn('transition-transform', !expanded && 'rotate-180')} />
        </IconButton>
      </div>
      {expanded && (
        <ol className="flex max-h-[220px] flex-col gap-1.5 overflow-y-auto overscroll-contain border-t-hairline border-hair px-3 py-2.5">
          {list.items.map((item) => (
            <StepRow
              key={item.itemId}
              status={item.status}
              title={item.title}
              running={running}
              align="center"
            />
          ))}
        </ol>
      )}
    </section>
  )
}

/**
 * 右侧进度面板的统一外壳：计划与目标都铺在同一个可滚动的侧栏纸面上，只负责滚动与无障碍名称。
 * 内容仍由各自的组件提供，机制不合并。
 */
export function ProgressPanel({
  label,
  children,
}: {
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <div aria-label={label} className="h-full overflow-y-auto">
      {children}
    </div>
  )
}
