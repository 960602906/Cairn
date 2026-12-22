/**
 * 记忆提议卡片（M7-03，ADR-0019）：Agent 用 `remember` 提议一条记忆后，浮在输入框上方等用户确认。
 *
 * - 只显示还没处理的提议；确认后条目生效并注入之后的系统提示词，忽略则删除。
 * - 卡片不阻塞这一轮：用户可以继续输入，确认或忽略由事件投影移除卡片。
 * - 用户继续发下一条消息后，收成单行细条，不再占住输入框上方的大块空间；点开仍可确认或忽略。
 * - 范围标签说明这条记在哪儿（本会话 / 本项目 / 所有项目），正文原样显示。
 * - 同一轮多条提议共用一个「把这条记下来？」外壳，避免重复标题与按钮行堆叠。
 */
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { memoryProposalsForComposer, type MemoryProposalView, type MessageView } from '@cairn/core'
import { MemorySpine } from './memory-visuals.js'
import { useSessionStore } from './store-context.js'
import { preWrapBreakClass } from './text-wrap.js'
import { Button, cn, FloatCard, floatChipClass } from './ui/index.js'

const NONE: readonly MemoryProposalView[] = []
const NO_MESSAGES: readonly MessageView[] = []

/** 用户在提议之后又发了消息：卡片应收成细条，别一直挡输入框。 */
export function shouldTuckMemoryProposals(
  proposals: readonly MemoryProposalView[],
  messages: readonly MessageView[],
): boolean {
  if (proposals.length === 0) return false
  const earliest = Math.min(...proposals.map((proposal) => proposal.createdAt))
  return messages.some(
    (message) =>
      message.role === 'user' &&
      (message.origin === undefined || message.origin === 'user') &&
      message.ts > earliest,
  )
}

/** @deprecated 单条 API 仅供旧测试引用；请用 `shouldTuckMemoryProposals`。 */
export function shouldTuckMemoryProposal(
  proposal: MemoryProposalView,
  messages: readonly MessageView[],
): boolean {
  return shouldTuckMemoryProposals([proposal], messages)
}

function sharedScope(
  proposals: readonly MemoryProposalView[],
): MemoryProposalView['scope'] | undefined {
  const first = proposals[0]?.scope
  if (first === undefined) return undefined
  return proposals.every((proposal) => proposal.scope === first) ? first : undefined
}

function MemoryProposalItem({
  proposal,
  showScopeChip,
  busy,
  onRespond,
}: {
  readonly proposal: MemoryProposalView
  readonly showScopeChip: boolean
  readonly busy: boolean
  readonly onRespond: (memoryId: string, action: 'accept' | 'reject') => void
}) {
  const { t } = useTranslation('session')
  return (
    <div
      className={cn(
        'flex gap-2',
        showScopeChip ? 'flex-col sm:flex-row sm:items-start' : 'items-start',
      )}
    >
      <div className="flex min-w-0 flex-1 gap-2">
        <MemorySpine scope={proposal.scope} className="mt-1 h-full min-h-[1.25rem] w-[2px]" />
        <div className="min-w-0 flex-1">
          {showScopeChip && (
            <span className="mb-1 inline-flex items-center gap-1.5 text-micro text-warn">
              <i aria-hidden className="size-1.5 rounded-full bg-warn" />
              {t(`memory.scope.${proposal.scope}`)}
            </span>
          )}
          <p className={cn('text-body text-fg', preWrapBreakClass)}>{proposal.content}</p>
        </div>
      </div>
      <div className="flex shrink-0 justify-end gap-1.5 sm:flex-col sm:justify-start">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => onRespond(proposal.memoryId, 'reject')}
        >
          {t('memory.reject')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={busy}
          onClick={() => onRespond(proposal.memoryId, 'accept')}
        >
          {t('memory.accept')}
        </Button>
      </div>
    </div>
  )
}

function MemoryProposalCard({
  proposals,
  tucked,
}: {
  readonly proposals: readonly MemoryProposalView[]
  readonly tucked: boolean
}) {
  const { t } = useTranslation('session')
  const resolveMemory = useSessionStore((s) => s.resolveMemory)
  const [busyId, setBusyId] = useState<string | undefined>(undefined)
  const [expanded, setExpanded] = useState(false)
  const compact = tucked && !expanded
  const scope = sharedScope(proposals)
  const showItemScope = scope === undefined
  const summary =
    proposals.length === 1
      ? proposals[0]!.content
      : t('memory.summary.multiple', { count: proposals.length })

  const respond = async (memoryId: string, action: 'accept' | 'reject') => {
    setBusyId(memoryId)
    await resolveMemory(memoryId, action)
    setBusyId(undefined)
  }

  if (compact) {
    return (
      <FloatCard
        as="article"
        variant="bar"
        aria-label={t('memory.title')}
        className="flex h-9 items-center gap-2 px-3"
      >
        <MemorySpine scope={proposals[0]!.scope} className="h-3.5 w-[2px]" />
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => setExpanded(true)}
          aria-expanded={false}
          aria-label={t('memory.expand')}
        >
          <span className="shrink-0 text-ui leading-5 font-medium text-fg">
            {t('memory.title')}
          </span>
          {scope !== undefined && (
            <span className={floatChipClass}>{t(`memory.scope.${scope}`)}</span>
          )}
          <span className="min-w-0 flex-1 truncate text-note text-muted" title={summary}>
            {summary}
          </span>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint" />
        </button>
        {proposals.length === 1 && (
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={busyId !== undefined}
              onClick={() => void respond(proposals[0]!.memoryId, 'reject')}
            >
              {t('memory.reject')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busyId !== undefined}
              onClick={() => void respond(proposals[0]!.memoryId, 'accept')}
            >
              {t('memory.accept')}
            </Button>
          </>
        )}
      </FloatCard>
    )
  }

  return (
    <FloatCard
      as="article"
      aria-label={t('memory.title')}
      className="border-hairline border-dashed border-hair2"
    >
      <header className="flex items-center gap-2">
        <MemorySpine scope={proposals[0]!.scope} className="h-3.5 w-[2px]" />
        <h3 className="min-w-0 flex-1 truncate text-ui leading-5 font-medium text-fg">
          {t(proposals.length > 1 ? 'memory.title.multiple' : 'memory.title')}
        </h3>
        {scope !== undefined && (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-micro text-warn">
            <i aria-hidden className="size-1.5 rounded-full bg-warn" />
            {t(`memory.scope.${scope}`)}
          </span>
        )}
        {tucked && (
          <Button variant="ghost" size="sm" onClick={() => setExpanded(false)}>
            {t('memory.collapse')}
          </Button>
        )}
      </header>
      <div
        className={cn(
          'mt-2 flex flex-col gap-3',
          proposals.length > 1 && 'max-h-56 overflow-y-auto pr-0.5',
        )}
      >
        {proposals.map((proposal) => (
          <MemoryProposalItem
            key={proposal.memoryId}
            proposal={proposal}
            showScopeChip={showItemScope}
            busy={busyId === proposal.memoryId}
            onRespond={(memoryId, action) => void respond(memoryId, action)}
          />
        ))}
      </div>
      <p className="mt-1 text-micro leading-relaxed text-muted">{t('memory.hint')}</p>
    </FloatCard>
  )
}

/** 当前会话里所有待确认的记忆提议；没有时什么都不渲染。 */
export function MemoryProposalList() {
  const { t } = useTranslation('session')
  const rawProposals = useSessionStore((s) =>
    s.activeSessionId === undefined ? NONE : (s.views[s.activeSessionId]?.memoryProposals ?? NONE),
  )
  const proposals = memoryProposalsForComposer(rawProposals)
  const messages = useSessionStore((s) =>
    s.activeSessionId === undefined
      ? NO_MESSAGES
      : (s.views[s.activeSessionId]?.messages ?? NO_MESSAGES),
  )
  if (proposals.length === 0) return null
  return (
    <section aria-label={t('memory.region')} className="flex flex-col gap-2">
      <MemoryProposalCard
        proposals={proposals}
        tucked={shouldTuckMemoryProposals(proposals, messages)}
      />
    </section>
  )
}
