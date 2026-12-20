/**
 * 选择器列表渲染：主列表、自定义 Agent 二级列表与团队模板二级列表共用。
 * 这里只负责展示与点击/悬停回调，视图切换与选择逻辑留在 AgentPicker。
 */
import { Bot, Check, ChevronRight, ListChecks, Sparkles, Target, UsersRound } from 'lucide-react'
import { Fragment, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { BUILTIN_CODER_ID } from '@cairn/core'
import type { AgentSummary, AgentTeamSummary } from '@cairn/protocol'
import { planShortcut } from '../layout/shortcuts.js'
import { cn } from '../ui/index.js'
import { AgentAvatar } from './AgentAvatar.js'
import type {
  ComposerWorkMode,
  CurrentTeam,
  PickerEntry,
  PickerView,
} from './agent-picker-model.js'
import { agentName, localized } from './model.js'

export interface AgentPickerListProps {
  readonly listId: string
  readonly listLabel: string
  readonly listRef: RefObject<HTMLUListElement | null>
  readonly entries: readonly PickerEntry[]
  readonly selected: PickerEntry | undefined
  readonly agents: readonly AgentSummary[]
  readonly currentId: string
  readonly currentAgent: AgentSummary | undefined
  readonly coderAgent: AgentSummary | undefined
  readonly team: CurrentTeam | undefined
  readonly teamLabel: string | undefined
  readonly unavailableTeam: boolean
  readonly archivedCurrent: boolean
  readonly moreAgents: readonly AgentSummary[]
  readonly moreCurrent: boolean
  readonly teamCount: number
  readonly planMode: boolean
  readonly goalMode: boolean
  readonly query: string
  readonly view: PickerView
  readonly onHover: (index: number) => void
  readonly onChooseMode: (mode: ComposerWorkMode) => void
  readonly onChooseAgent: (agent: AgentSummary) => void
  readonly onChooseTeam: (team: AgentTeamSummary) => void
  readonly onEnterView: (view: 'agents' | 'teams') => void
}

export function AgentPickerList({
  listId,
  listLabel,
  listRef,
  entries,
  selected,
  agents,
  currentId,
  currentAgent,
  coderAgent,
  team,
  teamLabel,
  unavailableTeam,
  archivedCurrent,
  moreAgents,
  moreCurrent,
  teamCount,
  planMode,
  goalMode,
  query,
  view,
  onHover,
  onChooseMode,
  onChooseAgent,
  onChooseTeam,
  onEnterView,
}: AgentPickerListProps) {
  const { t, i18n } = useTranslation('session')
  const searching = query.trim() !== ''
  const showAgentSection = !searching && view === 'main'
  const language = i18n.language
  let agentSectionShown = false
  let commonSectionShown = false
  let expertSectionShown = false

  return (
    <ul
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label={listLabel}
      className="min-h-0 flex-1 scroll-py-2 overflow-y-auto py-1"
    >
      {archivedCurrent && currentAgent !== undefined && (
        <li
          role="option"
          aria-selected={true}
          aria-disabled={true}
          className="flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5 opacity-60"
        >
          <AgentAvatar icon={currentAgent.icon} color={currentAgent.color} size={20} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui text-fg">
              {agentName(currentAgent, language)}
            </span>
            <span className="block text-micro text-faint">{t('composer.agent.archived')}</span>
          </span>
          <Check aria-hidden className="size-3.5 shrink-0 text-fg" />
        </li>
      )}
      {unavailableTeam && teamLabel !== undefined && (
        <li
          role="option"
          aria-selected={true}
          aria-disabled={true}
          className="flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5 opacity-60"
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent">
            <UsersRound aria-hidden className="size-3" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui text-fg">{teamLabel}</span>
            <span className="block text-micro text-faint">{t('composer.team.unavailable')}</span>
          </span>
          <Check aria-hidden className="size-3.5 shrink-0 text-fg" />
        </li>
      )}
      {entries.map((entry, index) => {
        const isActive = selected?.key === entry.key
        const activeRow = isActive && 'bg-hover'
        const agentLike = entry.kind === 'mode' || entry.kind === 'agent'
        const showAgentLabel = agentLike && (showAgentSection || searching) && !agentSectionShown
        if (showAgentLabel) agentSectionShown = true

        if (entry.kind === 'mode') {
          const isCurrent =
            entry.mode === 'plan'
              ? planMode
              : entry.mode === 'goal'
                ? goalMode
                : !planMode && !goalMode && team === undefined && currentId === BUILTIN_CODER_ID
          const title =
            entry.mode === 'agent'
              ? t('composer.agent.default')
              : entry.mode === 'plan'
                ? t('composer.mode.plan')
                : t('composer.mode.goal')
          const hint =
            entry.mode === 'agent'
              ? coderAgent
                ? localized(coderAgent.description, language, '')
                : ''
              : entry.mode === 'plan'
                ? t('composer.plan.hint', { shortcut: planShortcut() })
                : t('composer.goal.hint')
          return (
            <Fragment key={entry.key}>
              {showAgentLabel && (
                <li
                  role="presentation"
                  className="px-2 pb-0.5 pt-1 text-micro font-medium text-faint"
                >
                  {t('composer.agent.section')}
                </li>
              )}
              <li
                id={`${listId}-${entry.key}`}
                role="option"
                data-kind="mode"
                data-mode={entry.mode}
                aria-selected={isCurrent}
                data-active={isActive}
                onMouseEnter={() => onHover(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  onChooseMode(entry.mode)
                }}
                className={cn(
                  'flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5',
                  activeRow,
                )}
              >
                {entry.mode === 'plan' ? (
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent">
                    <ListChecks aria-hidden className="size-3.5" />
                  </span>
                ) : entry.mode === 'goal' ? (
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent">
                    <Target aria-hidden className="size-3.5" />
                  </span>
                ) : (
                  <AgentAvatar icon={coderAgent?.icon} color={coderAgent?.color} size={20} />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui text-fg">{title}</span>
                  {hint !== '' && (
                    <span className="block truncate text-micro text-faint" title={hint}>
                      {hint}
                    </span>
                  )}
                </span>
                {isCurrent && <Check aria-hidden className="size-3.5 shrink-0 text-fg" />}
              </li>
            </Fragment>
          )
        }

        if (entry.kind === 'agent') {
          const option = entry.agent
          const isCurrent = team === undefined && option.agentId === currentId
          const description = localized(option.description, language, '')
          const builtin = option.source === 'builtin'
          const project = option.source === 'project'
          const canDelegate = option.agentId === BUILTIN_CODER_ID
          const subtitle = project
            ? description === ''
              ? t('composer.agent.projectMeta')
              : `${description} · ${t('composer.agent.projectMeta')}`
            : builtin
              ? description
              : description === ''
                ? t('composer.agent.version', { version: option.version })
                : t('composer.agent.meta', {
                    description,
                    version: option.version,
                  })
          return (
            <Fragment key={entry.key}>
              {showAgentLabel && (
                <li
                  role="presentation"
                  className="px-2 pb-0.5 pt-1 text-micro font-medium text-faint"
                >
                  {t('composer.agent.section')}
                </li>
              )}
              <li
                id={`${listId}-${entry.key}`}
                role="option"
                data-kind="agent"
                aria-selected={isCurrent}
                data-active={isActive}
                onMouseEnter={() => onHover(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  onChooseAgent(option)
                }}
                className={cn(
                  'flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5',
                  activeRow,
                )}
              >
                <AgentAvatar icon={option.icon} color={option.color} size={20} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-ui text-fg">{agentName(option, language)}</span>
                    {builtin && (
                      <span className="shrink-0 rounded-xs bg-sunk px-1 py-px text-micro font-medium text-muted">
                        {t('composer.agent.builtin')}
                      </span>
                    )}
                    {project && (
                      <span className="shrink-0 rounded-xs bg-sunk px-1 py-px text-micro font-medium text-muted">
                        {t('composer.agent.project')}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-micro text-faint" title={subtitle}>
                    {subtitle}
                  </span>
                  {canDelegate && (
                    <span className="mt-0.5 block truncate text-micro text-faint">
                      {t('composer.agent.canDelegate')}
                    </span>
                  )}
                </span>
                {isCurrent && <Check aria-hidden className="size-3.5 shrink-0 text-fg" />}
              </li>
            </Fragment>
          )
        }

        if (entry.kind === 'agents-entry') {
          const names = moreAgents
            .slice(0, 2)
            .map((agent) => agentName(agent, language))
            .join(' · ')
          const hint =
            moreCurrent && currentAgent !== undefined
              ? t('composer.agent.current', { name: agentName(currentAgent, language) })
              : names
          return (
            <Fragment key={entry.key}>
              {showAgentLabel && (
                <li
                  role="presentation"
                  className="px-2 pb-0.5 pt-1 text-micro font-medium text-faint"
                >
                  {t('composer.agent.section')}
                </li>
              )}
              <li
                id={`${listId}-${entry.key}`}
                role="option"
                data-kind="agents-entry"
                aria-selected={moreCurrent}
                data-active={isActive}
                onMouseEnter={() => onHover(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  onEnterView('agents')
                }}
                className={cn(
                  'flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5',
                  activeRow,
                )}
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-sunk text-muted">
                  <Bot aria-hidden className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui text-fg">{t('composer.agent.more')}</span>
                  {hint !== '' && (
                    <span className="block truncate text-micro text-faint">{hint}</span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-faint">
                  {moreCurrent && <Check aria-hidden className="size-3.5 text-fg" />}
                  <span className="rounded-full bg-sunk px-1.5 text-micro tabular">
                    {moreAgents.length}
                  </span>
                  <ChevronRight aria-hidden className="size-3.5" />
                </span>
              </li>
            </Fragment>
          )
        }

        if (entry.kind === 'teams-entry') {
          const hint =
            team !== undefined
              ? t('composer.team.current', { name: teamLabel ?? team.teamId })
              : t('composer.team.entryHint')
          return (
            <Fragment key={entry.key}>
              <li role="presentation" className="mx-2 my-1 border-t border-hairline" />
              <li
                id={`${listId}-${entry.key}`}
                role="option"
                data-kind="teams-entry"
                aria-selected={team !== undefined}
                data-active={isActive}
                onMouseEnter={() => onHover(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  onEnterView('teams')
                }}
                className={cn(
                  'flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5',
                  activeRow,
                )}
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent">
                  <UsersRound aria-hidden className="size-3" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui text-fg">
                    {t('composer.team.section')}
                  </span>
                  <span className="block truncate text-micro text-faint">{hint}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-faint">
                  {team !== undefined && <Check aria-hidden className="size-3.5 text-fg" />}
                  <span className="rounded-full bg-sunk px-1.5 text-micro tabular">
                    {teamCount}
                  </span>
                  <ChevronRight aria-hidden className="size-3.5" />
                </span>
              </li>
            </Fragment>
          )
        }

        const option = entry.team
        const isCurrent = option.teamId === team?.teamId
        const expert = entry.group === 'expert'
        const showCommonLabel = !expert && (searching || view === 'teams') && !commonSectionShown
        const showExpertLabel = expert && (searching || view === 'teams') && !expertSectionShown
        if (showCommonLabel) commonSectionShown = true
        if (showExpertLabel) expertSectionShown = true
        const coordinator = agents.find((item) => item.agentId === option.coordinator)
        const subtitle = expert
          ? option.members
              .map((memberId) => {
                const member = agents.find((item) => item.agentId === memberId)
                return member ? agentName(member, language) : memberId
              })
              .join(' · ')
          : t('composer.team.meta', {
              count: option.memberCount,
              coordinator: coordinator ? agentName(coordinator, language) : option.coordinator,
            })
        return (
          <Fragment key={entry.key}>
            {showCommonLabel && (
              <li
                role="presentation"
                className="px-2 pb-0.5 pt-1.5 text-micro font-medium text-faint"
              >
                {t('composer.team.group.common')}
              </li>
            )}
            {showExpertLabel && (
              <li
                role="presentation"
                className="px-2 pb-0.5 pt-1.5 text-micro font-medium text-faint"
              >
                {t('composer.team.group.experts')}
              </li>
            )}
            <li
              id={`${listId}-${entry.key}`}
              role="option"
              data-kind="team"
              data-group={entry.group}
              aria-selected={isCurrent}
              data-active={isActive}
              onMouseEnter={() => onHover(index)}
              onMouseDown={(event) => {
                event.preventDefault()
                onChooseTeam(option)
              }}
              className={cn(
                'flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5',
                activeRow,
              )}
            >
              <span
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent',
                  expert && 'bg-sunk',
                )}
              >
                {expert ? (
                  <Sparkles aria-hidden className="size-3" />
                ) : (
                  <UsersRound aria-hidden className="size-3" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui text-fg">
                  {localized(option.name, language, option.teamId)}
                </span>
                <span className="block truncate text-micro text-faint">{subtitle}</span>
              </span>
              {isCurrent && <Check aria-hidden className="size-3.5 shrink-0 text-fg" />}
            </li>
          </Fragment>
        )
      })}
    </ul>
  )
}
