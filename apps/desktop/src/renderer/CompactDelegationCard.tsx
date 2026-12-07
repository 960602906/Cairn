/**
 * 主对话里的紧凑委派卡片：一行 Agent 身份 + 状态，一行任务说明；点开右侧子 Agent 面板。
 */
import { LoaderCircle, Maximize2 } from 'lucide-react'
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

  return (
    <article
      data-testid="compact-delegation-card"
      className="my-2 w-fit max-w-[420px] overflow-hidden rounded-card border-[0.5px] border-hair bg-raise shadow-hair2"
    >
      <div className="flex items-start gap-2 px-3 py-2.5">
        <button
          type="button"
          disabled={open === undefined}
          aria-label={t('delegation.card', { task: task === '' ? name : task })}
          onClick={open}
          className="flex min-w-0 flex-1 flex-col gap-1 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default"
        >
          <span className="flex min-w-0 items-center gap-2">
            <AgentAvatar
              icon={appearance.icon}
              color={appearance.color}
              size={18}
              className="shrink-0 rounded-[5px]"
            />
            <span className="min-w-0 truncate text-ui font-medium text-fg">{name}</span>
            <span className="flex shrink-0 items-center gap-1">
              {running ? (
                <LoaderCircle
                  aria-hidden
                  className="size-3 shrink-0 animate-spin text-accent"
                  strokeWidth={2.4}
                  style={{ animationDuration: '1.4s' }}
                />
              ) : null}
              <DelegationStatusBadge status={status} />
            </span>
          </span>
          {task !== '' && <span className="line-clamp-3 text-note text-muted">{task}</span>}
        </button>
        {open !== undefined && (
          <IconButton
            label={t('delegation.openDetail')}
            size="icon-sm"
            className={cn('shrink-0', sidebarActive && 'bg-sunk text-fg')}
            onClick={open}
          >
            <Maximize2 aria-hidden className="size-3.5" />
          </IconButton>
        )}
      </div>
    </article>
  )
}
