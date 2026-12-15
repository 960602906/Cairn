/**
 * 主对话里的紧凑委派条（方案 A）：单行承载 Agent 身份、任务摘要、状态与详情入口，贴合工具行节奏。
 */
import { ArrowUpRight, LoaderCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SessionView, ToolCallView } from '@cairn/core'
import type { AgentSummary, ToolCall } from '@cairn/protocol'
import { AgentAvatar } from './agents/AgentAvatar.js'
import {
  delegateAgentAppearance,
  delegateAgentDisplayName,
  delegateAgentId,
  delegateTaskLine,
  delegationStatusForToolCall,
  resolveDelegateOpenRunId,
} from './delegate-tool-ui.js'
import { DelegationStatusBadge } from './DelegationCard.js'
import { cn, IconButton } from './ui/index.js'

export function CompactDelegationCard({
  view,
  toolCall,
  tool,
  agents,
  sidebarActive,
  onOpenRun,
}: {
  readonly view: SessionView
  readonly toolCall: ToolCall
  readonly tool: ToolCallView | undefined
  readonly agents: readonly AgentSummary[]
  readonly sidebarActive: boolean
  readonly onOpenRun: ((runId: string) => void) | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const input = tool?.input ?? toolCall.input
  const agentId = delegateAgentId(input)
  const task = delegateTaskLine(input) ?? ''
  const output = tool?.output
    ?.flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
  const childRunId = resolveDelegateOpenRunId(view, input, output)
  const status = delegationStatusForToolCall(view, childRunId, tool)
  const appearance =
    agentId !== undefined
      ? delegateAgentAppearance(agentId, agents)
      : { icon: undefined, color: undefined }
  const name =
    agentId === undefined
      ? t('composer.agent.default')
      : delegateAgentDisplayName(agentId, agents, i18n.language, (id) =>
          id === 'builtin.coder' ? t('composer.agent.default') : id,
        )
  const open =
    childRunId !== undefined && onOpenRun !== undefined ? () => onOpenRun(childRunId) : undefined
  const running = status === 'running'
  const failed = status === 'failed' || status === 'aborted'
  const durationLabel =
    !running && tool?.durationMs !== undefined && tool.durationMs >= 100
      ? `${(tool.durationMs / 1000).toFixed(1)}s`
      : undefined

  return (
    <article
      data-testid="compact-delegation-card"
      className={cn(
        'group my-1 flex h-8 w-full max-w-[520px] items-center gap-1.5 overflow-hidden rounded-control border-hairline px-2.5 transition-colors',
        failed
          ? 'border-danger/30 bg-danger/5'
          : sidebarActive
            ? 'border-accent/40 bg-raise'
            : 'border-hair bg-raise/70 hover:bg-raise',
      )}
    >
      <button
        type="button"
        disabled={open === undefined}
        aria-label={t('delegation.card', { task: task === '' ? name : task })}
        onClick={open}
        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default"
      >
        <AgentAvatar
          icon={appearance.icon}
          color={appearance.color}
          size={16}
          className="shrink-0 rounded-xs"
        />
        <span className="shrink-0 text-note font-medium text-fg">{name}</span>
        {task !== '' && (
          <span className="min-w-0 flex-1 truncate text-note text-muted">{task}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {running ? (
            <LoaderCircle
              aria-hidden
              className="size-3 shrink-0 animate-spin text-accent"
              strokeWidth={2.4}
              style={{ animationDuration: '1.4s' }}
            />
          ) : null}
          <DelegationStatusBadge status={status} />
          {durationLabel !== undefined && (
            <span className="font-mono text-xs text-muted">{durationLabel}</span>
          )}
        </span>
      </button>
      {open !== undefined && (
        <IconButton
          label={t('delegation.openDetail')}
          size="icon-sm"
          className={cn(
            'size-6 shrink-0 text-muted opacity-60 transition-opacity group-hover:opacity-100',
            sidebarActive && 'bg-sunk text-fg opacity-100',
          )}
          onClick={open}
        >
          <ArrowUpRight aria-hidden className="size-3.5" />
        </IconButton>
      )}
    </article>
  )
}
