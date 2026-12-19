/** 上下文圆环与用量明细：点击后按需读取最近一次模型调用前的分类估算。 */
import { ChevronRight, RotateCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { translateError } from '@cairn/i18n'
import type { ModelRef } from '@cairn/protocol'
import {
  contextBreakdown,
  formatContextSharePercent,
  latestSnapshot,
} from '../context-breakdown.js'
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
  const [memoryExpanded, setMemoryExpanded] = useState(false)
  const [rulesExpanded, setRulesExpanded] = useState(false)

  useEffect(() => {
    if (open) void inspectRun(sessionId)
  }, [open, inspectRun, sessionId])

  useEffect(() => {
    if (!open) {
      setMemoryExpanded(false)
      setRulesExpanded(false)
    }
  }, [open])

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
        className="w-[21.25rem]"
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
              {tokens !== undefined && window !== undefined ? (
                <span className="tabular text-note font-medium text-accent">{percent}%</span>
              ) : null}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-1 gap-y-0.5">
              {tokens === undefined ? (
                <span className="tabular text-heading font-medium text-fg">
                  {t('composer.context.noUsage')}
                </span>
              ) : window === undefined ? (
                <>
                  <span className="tabular text-heading font-medium text-fg">
                    {formatCompactTokens(used)}
                  </span>
                  <span className="text-note text-muted">{t('composer.context.tokensSuffix')}</span>
                </>
              ) : (
                <>
                  <span className="tabular text-heading font-medium text-fg">
                    {formatCompactTokens(used)}
                  </span>
                  <span className="text-note text-muted">
                    / {formatCompactTokens(window)} {t('composer.context.tokensSuffix')}
                  </span>
                </>
              )}
            </div>
            {tokens !== undefined && window !== undefined ? (
              <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-sunk2">
                <span
                  className="block h-full rounded-full bg-accent"
                  style={{ width: `${ratio * 100}%` }}
                />
              </div>
            ) : null}
            {window === undefined && tokens !== undefined ? (
              <p className="mt-1 text-note text-faint">{t('composer.context.unknownWindow')}</p>
            ) : null}
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-baseline justify-between gap-2">
                <h4 className="text-note font-medium text-fg2">
                  {t('composer.context.estimateTitle')}
                </h4>
                {breakdown.total > 0 ? (
                  <span className="shrink-0 tabular text-note text-faint">
                    {t('composer.context.estimateTotal', {
                      total: formatCompactTokens(breakdown.total),
                    })}
                  </span>
                ) : null}
              </div>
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
              <ul aria-label={t('inspector.context.breakdown')} className="flex flex-col gap-1">
                {breakdown.parts.map((part) => (
                  <li key={part.key} className="flex items-center gap-2 text-note">
                    <span aria-hidden className={cn('size-2 shrink-0 rounded-full', part.tone)} />
                    <span className="min-w-0 flex-1 text-fg2">
                      {t(`inspector.context.${part.key}`)}
                    </span>
                    <span className="shrink-0 tabular text-muted">
                      {formatCompactTokens(part.tokens)}
                    </span>
                    <span className="w-8 shrink-0 text-right tabular text-muted">
                      {formatContextSharePercent(part.tokens, breakdown.total)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {snapshot?.memory !== undefined && (
            <section className="border-t-hairline border-hair pt-3">
              <div className="overflow-hidden rounded-item bg-sunk">
                <button
                  type="button"
                  aria-expanded={memoryExpanded}
                  aria-controls="context-usage-memory-list"
                  onClick={() => setMemoryExpanded((value) => !value)}
                  className="flex w-full items-center gap-2 px-2.5 py-2 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  <span className="min-w-0 flex-1 text-note font-medium text-fg">
                    {t('composer.context.memoryTitle')}
                  </span>
                  <span className="shrink-0 tabular text-note text-muted">
                    {snapshot.memory.dropped > 0
                      ? t('composer.context.memoryCollapsed', {
                          entries: snapshot.memory.entries,
                          dropped: snapshot.memory.dropped,
                        })
                      : t('composer.context.memoryCount', { entries: snapshot.memory.entries })}
                  </span>
                  <ChevronRight
                    aria-hidden
                    className={cn(
                      'size-3.5 shrink-0 text-faint transition-transform',
                      memoryExpanded && 'rotate-90',
                    )}
                  />
                </button>
                {memoryExpanded &&
                snapshot.memory.items !== undefined &&
                snapshot.memory.items.length > 0 ? (
                  <ul
                    id="context-usage-memory-list"
                    aria-label={t('composer.context.memoryTitle')}
                    className="flex max-h-28 flex-col gap-0.5 overflow-y-auto border-t-hairline border-hair px-2.5 py-1.5"
                  >
                    {snapshot.memory.items.map((item) => (
                      <li key={item.memoryId} className="flex items-center gap-2 py-0.5 text-micro">
                        <MemorySpine scope={item.scope} className="h-3.5 w-[2px]" />
                        <span className="min-w-0 flex-1 truncate text-fg2" title={item.content}>
                          {item.content}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </section>
          )}
          {snapshot?.rules !== undefined && snapshot.rules.files.length > 0 && (
            <section className="border-t-hairline border-hair pt-3">
              <div className="overflow-hidden rounded-item bg-sunk">
                <button
                  type="button"
                  aria-expanded={rulesExpanded}
                  aria-controls="context-usage-rules-list"
                  onClick={() => setRulesExpanded((value) => !value)}
                  className="flex w-full items-center gap-2 px-2.5 py-2 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  <span className="min-w-0 flex-1 text-note font-medium text-fg">
                    {t('composer.context.rulesTitle')}
                  </span>
                  <span className="shrink-0 tabular text-note text-muted">
                    {snapshot.rules.dropped > 0
                      ? t('composer.context.rulesCollapsed', {
                          count: snapshot.rules.files.length,
                          dropped: snapshot.rules.dropped,
                        })
                      : t('composer.context.rulesCount', { count: snapshot.rules.files.length })}
                  </span>
                  <ChevronRight
                    aria-hidden
                    className={cn(
                      'size-3.5 shrink-0 text-faint transition-transform',
                      rulesExpanded && 'rotate-90',
                    )}
                  />
                </button>
                {rulesExpanded ? (
                  <ul
                    id="context-usage-rules-list"
                    aria-label={t('composer.context.rulesTitle')}
                    className="flex max-h-28 flex-col gap-0.5 overflow-y-auto border-t-hairline border-hair px-2.5 py-1.5"
                  >
                    {snapshot.rules.files.map((item) => (
                      <li
                        key={item.relPath}
                        className="flex items-center gap-2 py-0.5 font-mono text-micro text-fg2"
                      >
                        <span className="min-w-0 flex-1 truncate" title={item.relPath}>
                          {item.relPath}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </section>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
