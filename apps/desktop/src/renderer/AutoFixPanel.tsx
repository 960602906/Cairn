/**
 * 自动修复详情面板（右侧工作台）：后台任务里点开后查看修复会话的对话流。
 * 不改变主聊天选中的会话；通过 store.watchSession 订阅修复会话的事件投影。
 */
import type { TFunction } from '@cairn/i18n'
import type { AutoFixJob, PullRequestWatch } from '@cairn/protocol'
import { FileDiff, Wrench } from 'lucide-react'
import { useContext, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  autoFixStatusView,
  isHandoffWatchActive,
  resolveWatchFromSelection,
  type AutoFixSidebarSelection,
} from './auto-fix-handoff.js'
import {
  autoFixDetailText,
  autoFixTone,
  pickAutoFixJob,
  pickLatestJobForWatch,
  watchTitle,
  type AutoFixDisplayStatus,
} from './auto-fix-background.js'
import { MessageStream } from './MessageStream.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { useStickToBottom } from './stick-to-bottom.js'
import { SessionStoreContext, useSessionStore } from './store-context.js'
import { cn, PanelEmpty, Spinner } from './ui/index.js'

function autoFixStatusLabel(status: AutoFixDisplayStatus, t: TFunction): string {
  if (status === 'watching') return t('autofix.handoff.status.watching')
  if (status === 'watch_paused') return t('autofix.handoff.status.paused')
  if (status === 'watch_stopped') return t('autofix.handoff.status.stopped')
  return t(`autofix.job.status.${status}`, { ns: 'settings' })
}

/** 所有面板状态共用的头部：标题、状态、尝试次数、触发原因与可选改动入口。 */
function AutoFixHeader({
  label,
  status,
  watch,
  paused,
  attempt,
  maxAttempts,
  trigger,
  detail,
  changeSetId,
  onOpenChanges,
}: {
  readonly label: string
  readonly status?: AutoFixDisplayStatus | undefined
  readonly watch: PullRequestWatch | undefined
  readonly paused: boolean
  readonly attempt?: number | undefined
  readonly maxAttempts?: number | undefined
  readonly trigger?: AutoFixJob['trigger'] | undefined
  readonly detail?: string | undefined
  readonly changeSetId?: string | undefined
  readonly onOpenChanges?: ((changeSetId: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const detailText =
    detail === undefined || detail === '' ? undefined : autoFixDetailText(detail, t)
  const showStoppedBadge =
    status !== undefined && status !== 'watch_stopped' && (watch === undefined || !watch.enabled)
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b-[0.5px] border-hair px-3 py-3">
      <div className="flex items-center gap-2">
        <Wrench aria-hidden className="size-4 shrink-0 text-muted" />
        <h3 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{label}</h3>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {showStoppedBadge && (
            <span
              className={cn(
                'rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium',
                autoFixTone('watch_stopped'),
              )}
            >
              {t('autofix.handoff.status.stopped')}
            </span>
          )}
          {paused && status !== 'watch_paused' && (
            <span
              className={cn(
                'rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium',
                autoFixTone('watch_paused'),
              )}
            >
              {t('autofix.watch.paused', { ns: 'settings' })}
            </span>
          )}
          {status !== undefined && (
            <span
              className={cn(
                'rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium',
                autoFixTone(status),
              )}
            >
              {autoFixStatusLabel(status, t)}
            </span>
          )}
        </div>
      </div>
      {(attempt !== undefined || trigger !== undefined) && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-note text-muted">
          {attempt !== undefined && (
            <span>
              {maxAttempts === undefined
                ? t('autofix.panel.attemptOnly', { attempt })
                : t('autofix.panel.attempt', { attempt, max: maxAttempts })}
            </span>
          )}
          {attempt !== undefined && trigger !== undefined && <span aria-hidden>·</span>}
          {trigger !== undefined && (
            <span>
              {t('activity.autoFixTrigger', {
                trigger: t(`autofix.trigger.${trigger}`, { ns: 'settings' }),
              })}
            </span>
          )}
        </p>
      )}
      {detailText !== undefined && (
        <p className="line-clamp-2 break-words text-note text-fg2" title={detailText}>
          {detailText}
        </p>
      )}
      {showStoppedBadge && (
        <p className="text-note text-muted">{t('autofix.panel.watchStoppedHint')}</p>
      )}
      {changeSetId !== undefined && onOpenChanges !== undefined && (
        <button
          type="button"
          onClick={() => onOpenChanges(changeSetId)}
          className="flex h-7 w-fit items-center gap-1.5 rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          <FileDiff aria-hidden className="size-3.5" />
          {t('autofix.panel.openChangeSet')}
        </button>
      )}
    </div>
  )
}

function AutoFixWatchWaiting({
  watch,
  paused,
}: {
  readonly watch: PullRequestWatch
  readonly paused: boolean
}) {
  const { t } = useTranslation('session')
  return (
    <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
      <AutoFixHeader
        label={watchTitle(watch, watch.watchId)}
        status={paused ? 'watch_paused' : 'watching'}
        watch={watch}
        paused={paused}
        maxAttempts={watch.maxAttempts}
      />
      <div className="flex flex-1 items-start px-4 py-6">
        <p className="text-note text-fg2">
          {paused ? t('autofix.panel.paused') : t('autofix.panel.waiting')}
        </p>
      </div>
    </section>
  )
}

function AutoFixWatchStopped({
  repo,
  prNumber,
  watch,
  paused,
}: {
  readonly repo: string
  readonly prNumber: number
  readonly watch: PullRequestWatch | undefined
  readonly paused: boolean
}) {
  const { t } = useTranslation('session')
  const label = watch !== undefined ? watchTitle(watch, watch.watchId) : `${repo}#${prNumber}`
  return (
    <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
      <AutoFixHeader label={label} status="watch_stopped" watch={watch} paused={paused} />
      <div className="flex flex-1 items-start px-4 py-6">
        <p className="text-note text-fg2">{t('autofix.panel.stopped')}</p>
      </div>
    </section>
  )
}

function noSessionHintKey(status: AutoFixJob['status'], paused: boolean): string {
  if (status === 'queued') return 'autofix.panel.status.queued'
  if (status === 'cancelled') {
    return paused ? 'autofix.panel.status.paused' : 'autofix.panel.status.cancelled'
  }
  if (status === 'gave_up') return 'autofix.panel.status.gaveUp'
  if (status === 'failed') return 'autofix.panel.status.failed'
  return 'autofix.panel.status.noSession'
}

/** 任务已经产生、但还没有可订阅的修复会话（排队、准备失败、暂停取消、放弃）。 */
function AutoFixJobWithoutSession({
  job,
  label,
  watch,
  paused,
}: {
  readonly job: AutoFixJob
  readonly label: string
  readonly watch: PullRequestWatch | undefined
  readonly paused: boolean
}) {
  const { t } = useTranslation('session')
  return (
    <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
      <AutoFixHeader
        label={label}
        status={autoFixStatusView(watch, job, paused).status}
        watch={watch}
        paused={paused}
        attempt={job.attempt}
        maxAttempts={watch?.maxAttempts}
        trigger={job.trigger}
        detail={job.detail}
      />
      <div className="flex flex-1 items-start px-4 py-6">
        <p className="text-note text-fg2">{t(noSessionHintKey(job.status, paused))}</p>
      </div>
    </section>
  )
}

export function pickAutoFixSessionId(
  jobs: readonly AutoFixJob[] | undefined,
  preferred?: {
    readonly sessionId?: string | undefined
    readonly jobId?: string | undefined
    readonly watchId?: string | undefined
  },
): string | undefined {
  if (jobs === undefined) return undefined
  return pickAutoFixJob(jobs, preferred)?.sessionId
}

function hasAutoFixHandoffSelection(selection: AutoFixSidebarSelection): boolean {
  return (
    selection.watchId !== undefined ||
    selection.jobId !== undefined ||
    selection.sessionId !== undefined ||
    (selection.repo !== undefined && selection.prNumber !== undefined)
  )
}

export function AutoFixPanel({
  selectedAutoFixSessionId,
  selectedAutoFixJobId,
  selectedAutoFixWatchId,
  selectedAutoFixRepo,
  selectedAutoFixPrNumber,
  view,
  onOpenFile,
  onOpenPanel,
}: SessionPanelContext) {
  const { t } = useTranslation('session')
  const autofix = useSessionStore((state) => state.autofix)
  const store = useContext(SessionStoreContext)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const selection: AutoFixSidebarSelection = {
    watchId: selectedAutoFixWatchId,
    jobId: selectedAutoFixJobId,
    sessionId: selectedAutoFixSessionId,
    repo: selectedAutoFixRepo,
    prNumber: selectedAutoFixPrNumber,
  }
  const jobs = autofix?.jobs ?? []
  const watches = autofix?.watches ?? []
  const paused = autofix?.paused === true
  const watch = resolveWatchFromSelection(watches, view?.info?.projectPath, selection)
  const hasJobSelection =
    selectedAutoFixWatchId !== undefined ||
    selectedAutoFixJobId !== undefined ||
    selectedAutoFixSessionId !== undefined
  // 选中了某个监视时只展示它自己的任务；该监视还没有任务就停在“监视中”，
  // 不要退回任务列表里任一最新记录（否则标题是 #425、内容是 #424）。
  const job = !hasJobSelection
    ? undefined
    : watch !== undefined
      ? pickLatestJobForWatch(jobs, watch.watchId)
      : selectedAutoFixWatchId !== undefined
        ? undefined
        : pickAutoFixJob(jobs, {
            sessionId: selectedAutoFixSessionId,
            jobId: selectedAutoFixJobId,
          })
  const autoFixSessionId =
    job === undefined
      ? selectedAutoFixWatchId === undefined
        ? selectedAutoFixSessionId
        : undefined
      : watch === undefined
        ? (job.sessionId ?? selectedAutoFixSessionId)
        : job.sessionId
  useStickToBottom(
    scroller,
    content,
    autoFixSessionId ?? selectedAutoFixJobId ?? selectedAutoFixWatchId ?? '',
  )
  const panelView = useSessionStore((state) =>
    autoFixSessionId === undefined ? undefined : state.views[autoFixSessionId],
  )
  const changeSets = useSessionStore((state) =>
    autoFixSessionId === undefined ? undefined : state.changeSets?.[autoFixSessionId],
  )

  const changeSetId = useMemo(() => {
    const list = changeSets ?? []
    return (
      list.findLast((item) => item.status === 'applied')?.changeSetId ?? list.at(-1)?.changeSetId
    )
  }, [changeSets])

  useEffect(() => {
    if (autoFixSessionId === undefined || store === undefined) return
    void store.getState().watchSession(autoFixSessionId)
    return () => {
      void store.getState().unwatchSession(autoFixSessionId)
    }
  }, [autoFixSessionId, store])

  const headerJob = job
  const headerWatch =
    watch ??
    (headerJob === undefined
      ? undefined
      : watches.find((item) => item.watchId === headerJob.watchId))
  const jobLabel =
    headerJob === undefined
      ? ''
      : headerWatch !== undefined
        ? watchTitle(headerWatch, headerJob.watchId)
        : selection.repo !== undefined && selection.prNumber !== undefined
          ? `${selection.repo}#${selection.prNumber}`
          : headerJob.watchId
  const openChanges = (id: string | undefined, sessionId: string) =>
    onOpenPanel('diff', {
      ...(id === undefined ? {} : { changeSetId: id }),
      changeSetSessionId: sessionId,
    })

  if (autofix === undefined) {
    const pendingLabel =
      selection.repo !== undefined && selection.prNumber !== undefined
        ? `${selection.repo}#${selection.prNumber}`
        : ''
    return (
      <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
        {pendingLabel !== '' && (
          <AutoFixHeader label={pendingLabel} watch={undefined} paused={false} />
        )}
        <p role="status" className="flex items-center gap-2 px-3 py-4 text-note text-muted">
          <Spinner className="size-3.5" />
          {t('autofix.panel.loading')}
        </p>
      </section>
    )
  }

  if (job === undefined && hasAutoFixHandoffSelection(selection)) {
    if (watch !== undefined && isHandoffWatchActive(watch)) {
      return <AutoFixWatchWaiting watch={watch} paused={paused} />
    }
    if (selection.repo !== undefined && selection.prNumber !== undefined) {
      return (
        <AutoFixWatchStopped
          repo={selection.repo}
          prNumber={selection.prNumber}
          watch={watch}
          paused={paused}
        />
      )
    }
  }

  if (job === undefined) {
    return (
      <PanelEmpty icon={<Wrench />} hint={t('autofix.panel.emptyHint')}>
        {t('autofix.panel.empty')}
      </PanelEmpty>
    )
  }

  if (autoFixSessionId === undefined) {
    return (
      <AutoFixJobWithoutSession job={job} label={jobLabel} watch={headerWatch} paused={paused} />
    )
  }

  const header = (
    <AutoFixHeader
      label={jobLabel}
      status={autoFixStatusView(headerWatch, job, paused).status}
      watch={headerWatch}
      paused={paused}
      attempt={job.attempt}
      maxAttempts={headerWatch?.maxAttempts}
      trigger={job.trigger}
      detail={job.detail}
      changeSetId={changeSetId}
      onOpenChanges={(id) => openChanges(id, autoFixSessionId)}
    />
  )

  if (panelView === undefined) {
    return (
      <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
        {header}
        <p role="status" className="flex items-center gap-2 px-3 py-4 text-note text-muted">
          <Spinner className="size-3.5" />
          {t('autofix.panel.loading')}
        </p>
      </section>
    )
  }

  return (
    <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
      {header}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-2 pb-6"
      >
        <div ref={content}>
          <MessageStream
            sessionId={autoFixSessionId}
            view={panelView}
            readOnly
            emptyTitle={t('autofix.panel.noMessagesTitle')}
            emptyHint={t('autofix.panel.noMessagesHint')}
            onOpenPlan={(planId) => onOpenPanel('plan', { planId })}
            onOpenFile={onOpenFile}
            onOpenChanges={(id) => openChanges(id, autoFixSessionId)}
          />
        </div>
      </div>
    </section>
  )
}
