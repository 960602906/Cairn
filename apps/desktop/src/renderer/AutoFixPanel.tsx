/**
 * 自动修复详情面板（右侧工作台）：后台任务里点开后查看修复会话的对话流。
 * 不改变主聊天选中的会话；通过 store.watchSession 订阅修复会话的事件投影。
 */
import { FileDiff, Wrench } from 'lucide-react'
import { useContext, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { AutoFixJob, PullRequestWatch } from '@cairn/protocol'
import {
  isHandoffWatchActive,
  resolveWatchFromSelection,
  type AutoFixSidebarSelection,
} from './auto-fix-handoff.js'
import { autoFixTone, pickAutoFixJob, watchTitle } from './auto-fix-background.js'
import { MessageStream } from './MessageStream.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { useStickToBottom } from './stick-to-bottom.js'
import { SessionStoreContext, useSessionStore } from './store-context.js'
import { cn, PanelEmpty, Spinner } from './ui/index.js'

function AutoFixHeader({
  job,
  watch,
  changeSetId,
  onOpenChanges,
}: {
  readonly job: AutoFixJob
  readonly watch: PullRequestWatch | undefined
  readonly changeSetId: string | undefined
  readonly onOpenChanges: (changeSetId: string) => void
}) {
  const { t } = useTranslation('session')
  const label = watchTitle(watch, job.watchId)
  const max = watch?.maxAttempts ?? job.attempt
  return (
    <div className="flex flex-col gap-2 border-b-[0.5px] border-hair px-3 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Wrench aria-hidden className="size-4 shrink-0 text-muted" />
        <h3 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{label}</h3>
        <span
          className={cn(
            'rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium',
            autoFixTone(job.status),
          )}
        >
          {t(`autofix.job.status.${job.status}`, { ns: 'settings' })}
        </span>
      </div>
      <p className="text-note text-muted">
        {t('autofix.panel.attempt', { attempt: job.attempt, max })}
      </p>
      <p className="text-note text-fg2">
        {t('activity.autoFixTrigger', {
          trigger: t(`autofix.trigger.${job.trigger}`, { ns: 'settings' }),
        })}
        {job.detail !== undefined && job.detail !== '' ? ` · ${job.detail}` : ''}
      </p>
      {changeSetId !== undefined && (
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

function AutoFixWatchWaiting({ watch }: { readonly watch: PullRequestWatch }) {
  const { t } = useTranslation('session')
  const label = watchTitle(watch, watch.watchId)
  return (
    <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2 border-b-[0.5px] border-hair px-3 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Wrench aria-hidden className="size-4 shrink-0 text-muted" />
          <h3 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">
            {t('autofix.handoff.title')} {label}
          </h3>
          <span
            className={cn(
              'rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium',
              autoFixTone('watching'),
            )}
          >
            {t('autofix.handoff.status.watching')}
          </span>
        </div>
      </div>
      <div className="flex flex-1 items-center px-4 py-6">
        <p className="text-note text-fg2">{t('autofix.panel.waiting')}</p>
      </div>
    </section>
  )
}

function AutoFixWatchStopped({
  repo,
  prNumber,
  watch,
}: {
  readonly repo: string
  readonly prNumber: number
  readonly watch: PullRequestWatch | undefined
}) {
  const { t } = useTranslation('session')
  const label = watch !== undefined ? watchTitle(watch, watch.watchId) : `${repo}#${prNumber}`
  return (
    <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2 border-b-[0.5px] border-hair px-3 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Wrench aria-hidden className="size-4 shrink-0 text-muted" />
          <h3 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">
            {t('autofix.handoff.title')} {label}
          </h3>
          <span
            className={cn(
              'rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium',
              autoFixTone('watch_stopped'),
            )}
          >
            {t('autofix.handoff.status.stopped')}
          </span>
        </div>
      </div>
      <div className="flex flex-1 items-center px-4 py-6">
        <p className="text-note text-fg2">{t('autofix.panel.stopped')}</p>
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
  if (preferred?.sessionId !== undefined) return preferred.sessionId
  const job = jobs === undefined ? undefined : pickAutoFixJob(jobs, preferred)
  return job?.sessionId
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
  const autoFixSessionId = selectedAutoFixSessionId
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

  const selection: AutoFixSidebarSelection = {
    watchId: selectedAutoFixWatchId,
    jobId: selectedAutoFixJobId,
    sessionId: selectedAutoFixSessionId,
    repo: selectedAutoFixRepo,
    prNumber: selectedAutoFixPrNumber,
  }

  const jobs = autofix?.jobs ?? []
  const job = pickAutoFixJob(jobs, {
    sessionId: selectedAutoFixSessionId,
    jobId: selectedAutoFixJobId,
    watchId: selectedAutoFixWatchId,
  })
  const watch = resolveWatchFromSelection(
    autofix?.watches ?? [],
    view?.info?.projectPath,
    selection,
  )
  const changeSetId = useMemo(() => {
    const list = changeSets ?? []
    return list.find((item) => item.status === 'applied')?.changeSetId ?? list[0]?.changeSetId
  }, [changeSets])

  useEffect(() => {
    if (autoFixSessionId === undefined || store === undefined) return
    void store.getState().watchSession(autoFixSessionId)
    return () => {
      void store.getState().unwatchSession(autoFixSessionId)
    }
  }, [autoFixSessionId, store])

  if (
    job === undefined &&
    autoFixSessionId === undefined &&
    hasAutoFixHandoffSelection(selection)
  ) {
    if (watch !== undefined && isHandoffWatchActive(watch)) {
      return <AutoFixWatchWaiting watch={watch} />
    }
  }

  if (
    job === undefined &&
    autoFixSessionId === undefined &&
    hasAutoFixHandoffSelection(selection) &&
    selection.repo !== undefined &&
    selection.prNumber !== undefined
  ) {
    return <AutoFixWatchStopped repo={selection.repo} prNumber={selection.prNumber} watch={watch} />
  }

  if (autoFixSessionId === undefined || job === undefined) {
    return (
      <PanelEmpty icon={<Wrench />} hint={t('autofix.panel.emptyHint')}>
        {t('autofix.panel.empty')}
      </PanelEmpty>
    )
  }
  if (panelView === undefined) {
    return (
      <p role="status" className="flex items-center gap-2 px-3 py-4 text-note text-muted">
        <Spinner className="size-3.5" />
        {t('inspector.loading')}
      </p>
    )
  }

  return (
    <section aria-label={t('sidePanel.autofix')} className="flex h-full min-h-0 flex-col">
      <AutoFixHeader
        job={job}
        watch={watch ?? autofix?.watches.find((item) => item.watchId === job.watchId)}
        changeSetId={changeSetId}
        onOpenChanges={(changeSetId) =>
          onOpenPanel('diff', {
            changeSetId,
            changeSetSessionId: autoFixSessionId,
          })
        }
      />
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-2 pb-6"
      >
        <div ref={content}>
          <MessageStream
            sessionId={autoFixSessionId}
            view={panelView}
            onOpenPlan={(planId) => onOpenPanel('plan', { planId })}
            onOpenFile={onOpenFile}
            onOpenChanges={(id) =>
              onOpenPanel(
                'diff',
                id === undefined ? {} : { changeSetId: id, changeSetSessionId: autoFixSessionId },
              )
            }
          />
        </div>
      </div>
    </section>
  )
}
