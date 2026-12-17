/**
 * 子 Agent 详情面板（右侧工作台）：委派卡片点开后查看这个子运行的对话流。
 *
 * - 头部显示 Agent、版本、状态与任务；
 * - 正文是子运行自己的消息流（用户任务、思考、工具与回复）；
 * - 写入类子运行完成后仍可从头部打开改动集审阅。
 *
 * 子运行的审批不在这里：按约定留在对话区审批卡（ApprovalList），避免同时出现两个审批面。
 */
import { FileDiff, GitBranch } from 'lucide-react'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { DelegationView } from '@cairn/core'
import { AgentAvatar } from './agents/AgentAvatar.js'
import { resolveAgentName } from './agents/model.js'
import { CollapsibleText } from './collapsible-text.js'
import { delegateAgentAppearance } from './delegate-tool-ui.js'
import { DelegationStatusBadge, useDelegationName } from './DelegationCard.js'
import { formatCompactTokens as compactTokens } from './format.js'
import { MessageStream } from './MessageStream.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { useStickToBottom } from './stick-to-bottom.js'
import { useSessionStore } from './store-context.js'
import { PanelEmpty, Spinner, cn } from './ui/index.js'

/**
 * `/delegation` 或侧栏打开时选中哪条子运行：显式 id 优先；否则保留仍有效的当前选中；
 * 再否则优先进行中的子运行，最后取最近创建的一条。没有委派时返回 undefined。
 */
export function pickDelegationRunId(
  delegations: readonly DelegationView[] | undefined,
  preferred?: string,
): string | undefined {
  if (!delegations || delegations.length === 0) return undefined
  if (preferred !== undefined && delegations.some((item) => item.childRunId === preferred)) {
    return preferred
  }
  const running = [...delegations].reverse().find((item) => item.completed === undefined)
  if (running) return running.childRunId
  let latest = delegations[0]!
  for (const item of delegations) {
    if (item.createdAt >= latest.createdAt) latest = item
  }
  return latest.childRunId
}

function DelegationHeader({
  delegation,
  onOpenChanges,
}: {
  readonly delegation: DelegationView
  readonly onOpenChanges: (changeSetId: string) => void
}) {
  const { t } = useTranslation('session')
  const agents = useSessionStore((state) => state.agents) ?? []
  const name = useDelegationName(delegation)
  const appearance = delegateAgentAppearance(delegation.agent.id, agents)
  const status = delegation.completed?.status ?? 'running'
  const usage = delegation.completed?.usage
  const tokens = usage ? usage.inputTokens + usage.outputTokens : 0
  const changeSetId = delegation.completed?.changeSetId
  return (
    <div className="flex flex-col gap-2 border-b-hairline border-hair px-3 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <AgentAvatar icon={appearance.icon} color={appearance.color} size={22} />
        <h3 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{name}</h3>
        <DelegationStatusBadge status={status} />
      </div>
      <p className="text-note text-muted">
        <span className="sr-only">{t('delegation.childHint')}</span>
        {t('inspector.versionShort', { version: delegation.agent.version })}
        {tokens > 0 && (
          <span title={t('delegation.tokensHint')} className="tabular">
            {' '}
            · {t('delegation.tokens', { count: compactTokens(tokens) })}
          </span>
        )}
      </p>
      <CollapsibleText
        text={delegation.task}
        className="text-note text-fg2"
        contentClassName="whitespace-pre-wrap break-words"
      />
      {delegation.completed?.issues && delegation.completed.issues.length > 0 && (
        <ul className="flex flex-col gap-1 text-note text-warn">
          {delegation.completed.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {changeSetId !== undefined && (
        <button
          type="button"
          onClick={() => onOpenChanges(changeSetId)}
          className="flex h-7 w-fit items-center gap-1.5 rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          <FileDiff aria-hidden className="size-3.5" />
          {t('delegation.openChangeSet')}
        </button>
      )}
    </div>
  )
}

export function DelegationPanel({
  sessionId,
  view,
  selectedRunId,
  onOpenFile,
  onOpenPanel,
}: SessionPanelContext) {
  const { t, i18n } = useTranslation('session')
  const agents = useSessionStore((state) => state.agents) ?? []
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const delegations = view?.delegations ?? []
  const delegation = delegations.find((item) => item.childRunId === selectedRunId)
  useStickToBottom(scroller, content, delegation?.childRunId ?? selectedRunId ?? '')

  if (delegation === undefined) {
    return (
      <PanelEmpty icon={<GitBranch />} hint={t('sidePanel.emptyDelegationHint')}>
        {t('sidePanel.emptyDelegation')}
      </PanelEmpty>
    )
  }
  if (view === undefined) {
    return (
      <p role="status" className="flex items-center gap-2 px-3 py-4 text-note text-muted">
        <Spinner className="size-3.5" />
        {t('inspector.loading')}
      </p>
    )
  }
  return (
    <section aria-label={t('sidePanel.delegation')} className="flex h-full min-h-0 flex-col">
      {delegations.length > 1 && (
        <div
          role="group"
          aria-label={t('sidePanel.delegationRuns')}
          className="flex shrink-0 gap-1 overflow-x-auto border-b-hairline border-hair px-2 py-1.5"
        >
          {delegations.map((item) => {
            const label = resolveAgentName(
              agents,
              item.agent.id,
              i18n.language,
              item.agent.id === 'builtin.coder' ? t('composer.agent.default') : item.agent.id,
            )
            const current = item.childRunId === delegation.childRunId
            return (
              <button
                key={item.childRunId}
                type="button"
                aria-pressed={current}
                title={label}
                onClick={() => onOpenPanel('delegation', { runId: item.childRunId })}
                className={cn(
                  'max-w-[10rem] shrink-0 truncate rounded-item px-2 py-1 text-note transition-colors',
                  current ? 'bg-raise font-medium text-fg shadow-1' : 'text-fg2 hover:bg-hover',
                )}
              >
                {label}
              </button>
            )
          })}
        </div>
      )}
      <DelegationHeader
        delegation={delegation}
        onOpenChanges={(changeSetId) => onOpenPanel('diff', { changeSetId })}
      />
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-2 pb-6"
      >
        <div ref={content}>
          <MessageStream
            sessionId={sessionId}
            view={view}
            scroller={scroller}
            scopedRunId={delegation.childRunId}
            onOpenPlan={(planId) => onOpenPanel('progress', { planId })}
            onOpenFile={onOpenFile}
            onOpenChanges={(changeSetId) =>
              onOpenPanel('diff', changeSetId === undefined ? {} : { changeSetId })
            }
          />
        </div>
      </div>
    </section>
  )
}
