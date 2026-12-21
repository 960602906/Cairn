/**
 * 工具步骤下的紧凑生命周期 Hook 执行徽章（M14 H-05）。
 */
import type { HookExecutionView } from '@cairn/core'
import { Check, ChevronRight, LoaderCircle, Minus, ShieldAlert, X } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatDuration } from './format.js'
import { cn } from './ui/index.js'

function HookStatusIcon({ status }: { readonly status: HookExecutionView['status'] }) {
  if (status === 'running') return <LoaderCircle className="size-3 animate-spin text-accent" />
  if (status === 'allow') return <Check className="size-3 text-ok" />
  if (status === 'block') return <ShieldAlert className="size-3 text-danger" />
  if (status === 'error') return <X className="size-3 text-warn" />
  return <Minus className="size-3 text-faint" />
}

export function ToolHookBadges({
  executions,
}: {
  readonly executions: readonly HookExecutionView[] | undefined
}) {
  const { t } = useTranslation('session')
  const [expandedId, setExpandedId] = useState<string>()

  if (executions === undefined || executions.length === 0) return null

  return (
    <div className="mt-1 ml-step-indent flex flex-col gap-1" data-testid="tool-hook-badges">
      {executions.map((item) => {
        const hasSummary = item.reasonSummary !== undefined && item.reasonSummary.trim() !== ''
        const open = expandedId === item.hookExecutionId
        const labelKey =
          item.status === 'running'
            ? 'tool.hooks.running'
            : item.status === 'allow'
              ? 'tool.hooks.allow'
              : item.status === 'block'
                ? 'tool.hooks.block'
                : item.status === 'error'
                  ? 'tool.hooks.error'
                  : 'tool.hooks.skipped'
        return (
          <div key={item.hookExecutionId} className="rounded-item bg-sunk/80 px-2 py-1 text-micro">
            <button
              type="button"
              disabled={!hasSummary}
              aria-expanded={hasSummary ? open : undefined}
              onClick={() =>
                setExpandedId((cur) =>
                  cur === item.hookExecutionId ? undefined : item.hookExecutionId,
                )
              }
              className={cn(
                'flex w-full items-center gap-1.5 text-left',
                hasSummary ? 'cursor-pointer' : 'cursor-default',
              )}
            >
              <HookStatusIcon status={item.status} />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  item.status === 'block' ? 'text-danger' : 'text-fg2',
                )}
              >
                {t(labelKey, { hookId: item.hookId })}
              </span>
              {item.durationMs !== undefined && (
                <span className="tabular shrink-0 text-faint">
                  {formatDuration(item.durationMs)}
                </span>
              )}
              {hasSummary && (
                <ChevronRight
                  aria-hidden
                  className={cn(
                    'size-3 shrink-0 text-faint transition-transform',
                    open && 'rotate-90',
                  )}
                />
              )}
            </button>
            {open && hasSummary && (
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all border-t-hairline border-hair pt-1 font-mono text-micro text-muted">
                {item.reasonSummary}
              </pre>
            )}
          </div>
        )
      })}
    </div>
  )
}
