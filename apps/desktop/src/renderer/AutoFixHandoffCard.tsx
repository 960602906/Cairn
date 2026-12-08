/**
 * 会话内自动修复交接卡：成功 `watch_pull_request` 后在对话里常驻，点击打开右侧 AutoFixPanel。
 */
import { LoaderCircle, Maximize2, Wrench } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AutoFixStatus } from '@cairn/protocol'
import {
  autoFixHandoffOpenTarget,
  autoFixHandoffSidebarActive,
  autoFixStatusView,
  resolveAutoFixHandoff,
  type AutoFixHandoffTarget,
  type AutoFixSidebarSelection,
  type SessionAutoFixHandoff,
} from './auto-fix-handoff.js'
import {
  autoFixDetailText,
  autoFixTone,
  watchTitle,
  type AutoFixDisplayStatus,
} from './auto-fix-background.js'
import { useSessionStore } from './store-context.js'
import { cn, IconButton } from './ui/index.js'

const HANDOFF_DETAIL_KEYS: Readonly<Record<AutoFixDisplayStatus, string>> = {
  watching: 'autofix.handoff.detail.watching',
  watch_paused: 'autofix.handoff.detail.paused',
  queued: 'autofix.handoff.detail.running',
  running: 'autofix.handoff.detail.running',
  pushed: 'autofix.handoff.detail.pushed',
  passed: 'autofix.handoff.detail.passed',
  failed: 'autofix.handoff.detail.failed',
  gave_up: 'autofix.handoff.detail.failed',
  cancelled: 'autofix.handoff.detail.cancelled',
  watch_stopped: 'autofix.handoff.detail.stopped',
}

function handoffDetailKey(status: AutoFixDisplayStatus): string {
  return HANDOFF_DETAIL_KEYS[status]
}

export function AutoFixHandoffCard({
  handoff,
  projectPath,
  autofix,
  sidebarActive,
  onOpen,
}: {
  readonly handoff: SessionAutoFixHandoff
  readonly projectPath: string | undefined
  readonly autofix: AutoFixStatus | undefined
  readonly sidebarActive: boolean
  readonly onOpen: (target: ReturnType<typeof autoFixHandoffOpenTarget>) => void
}) {
  const { t } = useTranslation('session')
  const { watch, latestJob } = resolveAutoFixHandoff(handoff, autofix, projectPath)
  const statusView = autoFixStatusView(watch, latestJob, autofix?.paused === true)
  const status = statusView.status
  const title =
    watch !== undefined
      ? watchTitle(watch, handoff.key)
      : Number.isFinite(handoff.prNumber)
        ? `${handoff.repo}#${handoff.prNumber}`
        : handoff.repo
  const showSpinner =
    status === 'watching' || status === 'queued' || status === 'running' || status === 'pushed'
  const open = () => onOpen(autoFixHandoffOpenTarget(handoff, autofix, projectPath))
  const detail =
    latestJob?.detail !== undefined &&
    latestJob.detail !== '' &&
    (status === 'failed' || status === 'gave_up')
      ? autoFixDetailText(latestJob.detail, t)
      : t(handoffDetailKey(status))
  const statusLabel =
    status === 'watching'
      ? t('autofix.handoff.status.watching')
      : status === 'watch_stopped'
        ? t('autofix.handoff.status.stopped')
        : status === 'watch_paused'
          ? t('autofix.handoff.status.paused')
          : t(`autofix.job.status.${status}`, { ns: 'settings' })

  return (
    <article
      data-testid="compact-autofix-handoff-card"
      className="my-2 w-fit max-w-[420px] overflow-hidden rounded-card border-[0.5px] border-hair bg-raise shadow-hair2"
    >
      <div className="flex items-start gap-2 px-3 py-2.5">
        <button
          type="button"
          aria-label={t('autofix.handoff.open', { target: title })}
          onClick={open}
          className="flex min-w-0 flex-1 flex-col gap-1 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden
              className="flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-sunk2 text-muted"
            >
              <Wrench className="size-3" strokeWidth={2.2} />
            </span>
            <span className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{title}</span>
            <span className="flex shrink-0 items-center gap-1">
              {statusView.stopped && status !== 'watch_stopped' && (
                <span
                  className={cn(
                    'flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px]',
                    autoFixTone('watch_stopped'),
                  )}
                >
                  {t('autofix.handoff.status.stopped')}
                </span>
              )}
              {statusView.paused && status !== 'watch_paused' && (
                <span
                  className={cn(
                    'flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px]',
                    autoFixTone('watch_paused'),
                  )}
                >
                  {t('autofix.watch.paused', { ns: 'settings' })}
                </span>
              )}
              <span
                className={cn(
                  'flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px]',
                  autoFixTone(status),
                )}
              >
                {showSpinner ? (
                  <LoaderCircle
                    aria-hidden
                    className="size-3 shrink-0 animate-spin"
                    strokeWidth={2.4}
                    style={{ animationDuration: '1.4s' }}
                  />
                ) : null}
                {statusLabel}
              </span>
            </span>
          </span>
          <span className="line-clamp-3 text-note text-muted">{detail}</span>
        </button>
        <IconButton
          label={t('autofix.handoff.openSide')}
          size="icon-sm"
          className={cn('shrink-0', sidebarActive && 'bg-sunk text-fg')}
          onClick={open}
        >
          <Maximize2 aria-hidden className="size-3.5" />
        </IconButton>
      </div>
    </article>
  )
}

export type { AutoFixSidebarSelection }

/** 一轮末尾的多张交接卡；统一订阅 store，随任务状态原地更新。 */
export function AutoFixHandoffTurnCards({
  handoffs,
  projectPath,
  sidebarSelection,
  onOpen,
}: {
  readonly handoffs: readonly SessionAutoFixHandoff[]
  readonly projectPath: string | undefined
  readonly sidebarSelection: AutoFixSidebarSelection | undefined
  readonly onOpen: (target: AutoFixHandoffTarget) => void
}) {
  const autofix = useSessionStore((state) => state.autofix)
  return handoffs.map((handoff) => (
    <AutoFixHandoffCard
      key={handoff.key}
      handoff={handoff}
      projectPath={projectPath}
      autofix={autofix}
      sidebarActive={
        sidebarSelection === undefined
          ? false
          : autoFixHandoffSidebarActive(handoff, autofix, projectPath, 'autofix', sidebarSelection)
      }
      onOpen={onOpen}
    />
  ))
}
