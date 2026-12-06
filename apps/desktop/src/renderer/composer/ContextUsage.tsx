/** 上下文圆环与用量明细：点击后按需读取最近一次模型调用前的分类估算。 */
import { RotateCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { translateError } from '@cairn/i18n'
import type { ModelRef } from '@cairn/protocol'
import { contextBreakdown, latestSnapshot } from '../context-breakdown.js'
import { formatCompactTokens } from '../format.js'
import { MemorySpine } from '../memory-visuals.js'
import { inspectionKey } from '../session-store.js'
import { useSessionStore } from '../store-context.js'
import { cn, Popover, PopoverContent, PopoverTitle, PopoverTrigger, Tooltip } from '../ui/index.js'

export function ContextUsage({
  sessionId,
  model,
  tokens,
  open,
  onOpenChange,
  returnFocus,
}: {
  readonly sessionId: string
  readonly model: ModelRef | undefined
  readonly tokens: number | undefined
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly returnFocus?: (() => void) | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const providers = useSessionStore((s) => s.settings?.providers)
  const inspectRun = useSessionStore((s) => s.inspectRun)
  const inspection = useSessionStore((s) => s.inspections[inspectionKey(sessionId)])
  const window = providers
    ?.find((p) => p.id === model?.providerId)
    ?.models.find((m) => m.id === model?.modelId)?.contextWindow
  const used = tokens ?? 0
  const ratio = window === undefined ? 0 : Math.min(1, used / window)
  const percent = Math.round(ratio * 100)
  const r = 6
  const c = 2 * Math.PI * r
  const label =
    window === undefined
      ? t('composer.context.open')
      : t('composer.context', {
          percent,
          used: used.toLocaleString(i18n.language),
          total: window.toLocaleString(i18n.language),
        })
  const snapshot = latestSnapshot(inspection?.result?.snapshots ?? [])
  const breakdown = contextBreakdown(snapshot)
  const notFound = inspection?.error?.code === 'run.not_found'
  const error = inspection?.error === undefined || notFound ? undefined : inspection.error
  const interactedOutside = useRef(false)

  useEffect(() => {
    if (open) void inspectRun(sessionId)
  }, [open, inspectRun, sessionId])

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) interactedOutside.current = false
        onOpenChange(next)
      }}
    >
      <Tooltip content={label}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="flex size-7 items-center justify-center rounded-item outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
          >
            <svg viewBox="0 0 16 16" aria-hidden className="size-4 -rotate-90">
              <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-hair2" />
              {window !== undefined && (
                <circle
                  cx="8"
                  cy="8"
                  r={r}
                  fill="none"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={`${c * ratio} ${c}`}
                  className={
                    ratio >= 0.9 ? 'stroke-danger' : ratio >= 0.7 ? 'stroke-warn' : 'stroke-muted'
                  }
                />
              )}
            </svg>
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        aria-label={t('composer.context.breakdown')}
        onInteractOutside={() => {
          interactedOutside.current = true
        }}
        onCloseAutoFocus={(event) => {
          if (returnFocus === undefined || interactedOutside.current) return
          event.preventDefault()
          returnFocus()
        }}
      >
        <div className="flex flex-col gap-3">
          <PopoverTitle>{t('composer.context.breakdown')}</PopoverTitle>
          <section className="rounded-item bg-sunk px-2.5 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-note text-muted">{t('composer.context.current')}</span>
              <span className="tabular text-ui font-medium text-fg">
                {tokens === undefined
                  ? t('composer.context.noUsage')
                  : window === undefined
                    ? t('composer.context.tokensUnknown', { used: formatCompactTokens(used) })
                    : t('composer.context.tokens', {
                        used: formatCompactTokens(used),
                        total: formatCompactTokens(window),
                      })}
              </span>
            </div>
            {window === undefined && (
              <p className="mt-1 text-note text-faint">{t('composer.context.unknownWindow')}</p>
            )}
          </section>

          {snapshot?.memory !== undefined && (
            <section className="flex flex-col gap-1.5">
              <h4 className="text-note font-medium text-fg2">
                {t('composer.context.memoryTitle')}
              </h4>
              <p className="text-note text-faint">
                {t('composer.context.memorySummary', { entries: snapshot.memory.entries })}
                {snapshot.memory.dropped > 0
                  ? ` ${t('composer.context.memoryDropped', { dropped: snapshot.memory.dropped })}`
                  : ''}
              </p>
              {snapshot.memory.items !== undefined ? (
                <ul aria-label={t('composer.context.memoryTitle')} className="flex flex-col gap-1">
                  {snapshot.memory.items.map((item) => (
                    <li key={item.memoryId} className="flex items-center gap-2 text-[11px]">
                      <MemorySpine scope={item.scope} className="h-3 w-[2px]" />
                      <span className="min-w-0 flex-1 truncate text-fg2" title={item.content}>
                        {item.content}
                      </span>
                      <span className="mono shrink-0 text-[9.5px] text-faint">{item.memoryId}</span>
                    </li>
                  ))}
                </ul>
              ) : snapshot.memory.ids.length > 0 ? (
                <ul aria-label={t('composer.context.memoryTitle')} className="flex flex-wrap gap-1">
                  {snapshot.memory.ids.map((memoryId) => (
                    <li
                      key={memoryId}
                      className="rounded-[5px] bg-sunk px-1.5 py-0.5 font-mono text-[11px] text-fg2"
                    >
                      {memoryId}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          )}

          <section className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5">
              <h4 className="text-note font-medium text-fg2">
                {t('composer.context.estimateTitle')}
              </h4>
              <p className="text-note text-faint">{t('composer.context.estimateHint')}</p>
            </div>
            {inspection?.loading && inspection.result === undefined ? (
              <p role="status" className="text-note text-muted">
                {t('composer.context.loading')}
              </p>
            ) : error !== undefined ? (
              <div role="alert" className="flex flex-col items-start gap-2">
                <p className="text-note text-danger">{translateError(i18n, error)}</p>
                <button
                  type="button"
                  onClick={() => void inspectRun(sessionId)}
                  className="flex h-7 items-center gap-1.5 rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
                >
                  <RotateCw aria-hidden className="size-3" />
                  {t('composer.context.retry')}
                </button>
              </div>
            ) : breakdown.total === 0 ? (
              <p className="text-note text-faint">{t('composer.context.empty')}</p>
            ) : (
              <>
                <div
                  role="img"
                  aria-label={t('inspector.context.bar', {
                    total: breakdown.total.toLocaleString(i18n.language),
                  })}
                  className="flex h-2 overflow-hidden rounded-full bg-sunk2"
                >
                  {breakdown.parts.map((part) => (
                    <span
                      key={part.key}
                      className={part.tone}
                      style={{ width: `${(part.tokens / breakdown.total) * 100}%` }}
                    />
                  ))}
                </div>
                <ul aria-label={t('inspector.context.breakdown')} className="flex flex-col gap-1">
                  {breakdown.parts.map((part) => (
                    <li key={part.key} className="flex items-center gap-2 text-note">
                      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', part.tone)} />
                      <span className="min-w-0 flex-1 text-fg2">
                        {t(`inspector.context.${part.key}`)}
                      </span>
                      <span className="tabular text-muted">
                        {formatCompactTokens(part.tokens)} ·{' '}
                        {Math.round((part.tokens / breakdown.total) * 100)}%
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      </PopoverContent>
    </Popover>
  )
}
