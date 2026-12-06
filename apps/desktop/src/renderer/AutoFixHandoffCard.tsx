/**
 * 会话内自动修复交接卡：成功 `watch_pull_request` 后在对话里常驻，点击打开右侧 AutoFixPanel。
 */
import { LoaderCircle, Maximize2, Wrench } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AutoFixStatus } from '@cairn/protocol'
import {
  autoFixHandoffDisplayStatus,
  autoFixHandoffOpenTarget,
  autoFixHandoffSidebarActive,
  resolveAutoFixHandoff,
  type AutoFixHandoffTarget,
  type AutoFixSidebarSelection,
  type SessionAutoFixHandoff,
} from './auto-fix-handoff.js'
import { autoFixTone, watchTitle } from './auto-fix-background.js'
import { useSessionStore } from './store-context.js'
import { cn, IconButton } from './ui/index.js'

function HandoffSpinner({ size }: { readonly size: number }) {
  return (
    <LoaderCircle
      aria-hidden
      style={{ width: size, height: size, animationDuration: '1.4s' }}
      strokeWidth={2.4}
      className="shrink-0 animate-spin"
    />
  )
}

function handoffDetailKey(status: ReturnType<typeof autoFixHandoffDisplayStatus>): string {
  if (status === 'watching') return 'autofix.handoff.detail.watching'
  if (status === 'running' || status === 'queued') return 'autofix.handoff.detail.running'
  if (status === 'pushed') return 'autofix.handoff.detail.pushed'
  if (status === 'passed') return 'autofix.handoff.detail.passed'
  if (status === 'failed' || status === 'gave_up') return 'autofix.handoff.detail.failed'
  if (status === 'cancelled') return 'autofix.handoff.detail.cancelled'
  if (status === 'watch_stopped') return 'autofix.handoff.detail.stopped'
  return 'autofix.handoff.detail.watching'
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
  const status = autoFixHandoffDisplayStatus(watch, latestJob)
  const title =
    watch !== undefined ? watchTitle(watch, handoff.key) : `${handoff.repo}#${handoff.prNumber}`
  const showSpinner =
    status === 'watching' || status === 'queued' || status === 'running' || status === 'pushed'
  const open = () => onOpen(autoFixHandoffOpenTarget(handoff, autofix, projectPath))
  const detail =
    latestJob?.detail !== undefined &&
    latestJob.detail !== '' &&
    (status === 'failed' || status === 'gave_up')
      ? latestJob.detail
      : t(handoffDetailKey(status))
  const statusLabel =
    status === 'watching'
      ? t('autofix.handoff.status.watching')
      : status === 'watch_stopped'
        ? t('autofix.handoff.status.stopped')
        : t(`autofix.job.status.${status}`, { ns: 'settings' })

  return (
    <article className="mt-3 overflow-hidden rounded-card border-[0.5px] border-hair bg-raise shadow-hair2">
      <header className="flex h-10 items-center gap-2 border-b-[0.5px] border-hair px-3">
        <Wrench aria-hidden className="size-3.5 text-faint" />
        <span className="text-note font-medium text-fg2">{t('autofix.handoff.title')}</span>
        <span
          className={cn(
            'flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px]',
            autoFixTone(status),
          )}
        >
          {showSpinner ? <HandoffSpinner size={11} /> : null}
          {statusLabel}
        </span>
        <span className="ml-auto flex shrink-0 items-center">
          <IconButton
            label={t('autofix.handoff.openSide')}
            size="icon-sm"
            className={cn(sidebarActive && 'bg-sunk text-fg')}
            onClick={open}
          >
            <Maximize2 />
          </IconButton>
        </span>
      </header>
      <button
        type="button"
        aria-label={t('autofix.handoff.open', { target: title })}
        onClick={open}
        className="block w-full px-4 py-3 text-left transition-colors hover:bg-sunk"
      >
        <h3 className="truncate text-heading text-fg">{title}</h3>
        <p className="mt-1.5 truncate text-ui text-fg2">{detail}</p>
      </button>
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
