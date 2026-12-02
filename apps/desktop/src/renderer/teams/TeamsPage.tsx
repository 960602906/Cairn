/**
 * 团队模板列表（M7-09）：名称、协作模式、主控与成员数、版本与状态。
 *
 * 列表只读，创建入口统一放在设置页头部；点开一行进入编辑器。
 */
import { UsersRound } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentTeamSummary, ErrorInfo } from '@cairn/protocol'
import { DraftStatusBadge } from '../agents/DraftEntityBadge.js'
import { localized, matchesLocalizedQuery, resolveAgentName } from '../agents/model.js'
import { SettingsCard, SettingsEmpty } from '../settings/Field.js'
import { useSessionStore } from '../store-context.js'
import { Badge, SearchInput, SegmentedControl, Spinner } from '../ui/index.js'
import { teamStatus, type TeamStatus } from './model.js'
import { TeamCatalogErrorBanner, TeamOriginBadge } from './TeamTemplatesMarket.js'

type Filter = 'all' | 'published' | 'draft' | 'archived'

const FILTERS: readonly Filter[] = ['all', 'published', 'draft', 'archived']

export function filterTeams(
  teams: readonly AgentTeamSummary[],
  filter: Filter,
  query: string,
): AgentTeamSummary[] {
  return teams.filter((team) => {
    const status = teamStatus(team)
    if (filter === 'archived' ? !team.archived : team.archived) return false
    if (filter === 'published' && status === 'draft') return false
    if (filter === 'draft' && status !== 'draft') return false
    return matchesLocalizedQuery(team, team.teamId, query)
  })
}

function TeamRow({
  team,
  coordinator,
  onOpen,
}: {
  readonly team: AgentTeamSummary
  readonly coordinator: string
  readonly onOpen: (team: AgentTeamSummary) => void
}) {
  const { t, i18n } = useTranslation('teams')
  const status = teamStatus(team)
  const name = localized(team.name, i18n.language, team.teamId)
  const description = localized(team.description, i18n.language, t('list.open', { name }))
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(team)}
        className="flex w-full items-start gap-3 rounded-card bg-raise px-4 py-3.5 text-left shadow-raise transition-colors hover:bg-sunk"
      >
        <span
          aria-hidden
          className="mt-0.5 grid size-[34px] shrink-0 place-items-center rounded-[10px] bg-accent-soft text-accent shadow-hair [&_svg]:size-4"
        >
          <UsersRound />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[14.5px] font-medium text-fg">{name}</span>
            {team.version > 0 && (
              <Badge shape="pill" size="md" className="tabular">
                {t('version', { version: team.version })}
              </Badge>
            )}
            <TeamOriginBadge source={team.source} />
            <Badge shape="pill" size="md">
              {t(`pattern.${team.pattern}`)}
            </Badge>
            <DraftStatusBadge status={status} label={t(`status.${status}`)} />
          </span>
          <span className="mt-1 block line-clamp-2 text-[13px] leading-relaxed text-muted">
            {description}
          </span>
          <span className="mt-1 block text-note text-faint">
            {t('list.meta', { coordinator, count: team.memberCount })}
          </span>
        </span>
      </button>
    </li>
  )
}

export function TeamsPage({
  onOpen,
  catalogError,
  onCatalogRetry,
}: {
  /** 打开编辑器；`teamId` 为空时创建新草稿。 */
  readonly onOpen: (teamId: string) => void
  readonly catalogError?: ErrorInfo | undefined
  readonly onCatalogRetry?: () => void
}) {
  const { t, i18n } = useTranslation('teams')
  const listTeams = useSessionStore((s) => s.listTeams)
  const agents = useSessionStore((s) => s.agents)
  const refreshAgents = useSessionStore((s) => s.refreshAgents)
  const [teams, setTeams] = useState<readonly AgentTeamSummary[] | undefined>(undefined)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')

  useEffect(() => {
    void refreshAgents({ includeArchived: true })
  }, [refreshAgents])

  useEffect(() => {
    let cancelled = false
    void listTeams(true).then((list) => {
      if (!cancelled) setTeams(list ?? [])
    })
    return () => {
      cancelled = true
    }
  }, [listTeams])

  const open = useCallback((team: AgentTeamSummary) => onOpen(team.teamId), [onOpen])
  const loaded = teams ?? []
  const visible = filterTeams(loaded, filter, query)
  // 默认视图下全部模板都已归档时，引导用户切到「已归档」，而不是说“没有匹配”。
  const onlyArchived =
    filter !== 'archived' &&
    query.trim() === '' &&
    loaded.length > 0 &&
    loaded.every((team) => team.archived)
  const coordinatorName = (team: AgentTeamSummary): string =>
    resolveAgentName(agents, team.coordinator, i18n.language)

  return (
    <div className="flex w-full flex-col gap-5">
      {catalogError !== undefined && onCatalogRetry !== undefined && (
        <TeamCatalogErrorBanner error={catalogError} onRetry={onCatalogRetry} />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          className="min-w-[220px]"
          value={query}
          onValueChange={setQuery}
          label={t('search.placeholder')}
          placeholder={t('search.placeholder')}
          inputClassName="h-8 rounded-item bg-raise pr-2.5 text-[13px] shadow-hair2 focus:shadow-[0_0_0_1.5px_var(--accent)]"
        />
        <SegmentedControl
          label={t('filter.label')}
          value={filter}
          onChange={setFilter}
          options={FILTERS.map((value) => ({ value, label: t(`filter.${value}`) }))}
        />
      </div>

      {teams === undefined ? (
        <div className="flex items-center justify-center py-10 text-muted">
          <Spinner className="size-4" />
        </div>
      ) : loaded.length === 0 ? (
        <SettingsEmpty
          icon={<UsersRound />}
          title={t('list.emptyTitle')}
          description={t('list.emptyDescription')}
        />
      ) : visible.length === 0 ? (
        <SettingsCard className="items-center gap-2 py-8 text-center">
          <p className="text-note text-muted">
            {t(onlyArchived ? 'list.onlyArchived' : 'list.noMatch')}
          </p>
        </SettingsCard>
      ) : (
        <ul aria-label={t('page.title')} className="flex flex-col gap-2.5">
          {visible.map((team) => (
            <TeamRow
              key={team.teamId}
              team={team}
              coordinator={coordinatorName(team)}
              onOpen={open}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

/** 供测试与列表行使用：状态限定在三种展示值。 */
export type { TeamStatus }
