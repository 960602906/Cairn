/**
 * Agents 页面（M3-12，管理界面 §3）：列表、筛选与搜索、空状态，点开进入编辑器。
 *
 * - 列表行显示图标、名称、描述、来源、版本与状态（已发布 / 有未发布修改 / 草稿 / 已归档）。
 * - 内置 Agent 不能编辑，只能复制；复制后直接进入新草稿的编辑器。
 * - 「自定义」筛选下没有 Agent 时用空状态卡片说明创建方式，创建入口统一放在设置页头部。
 */
import { Bot } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentSource, AgentSummary, ErrorInfo } from '@cairn/protocol'
import { modelLabel } from '../model-labels.js'
import { SettingsCard, SettingsEmpty } from '../settings/Field.js'
import { useSessionStore } from '../store-context.js'
import { Badge, SearchInput, SegmentedControl } from '../ui/index.js'
import { AgentCatalogErrorBanner, AgentOriginBadge } from './AgentTemplatesMarket.js'
import { AgentAvatar } from './AgentAvatar.js'
import { DraftStatusBadge } from './DraftEntityBadge.js'
import {
  agentName,
  agentSourceKey,
  draftEntityStatus,
  localized,
  matchesLocalizedQuery,
} from './model.js'

type Filter = 'all' | AgentSource | 'draft' | 'archived'

const FILTERS: readonly Filter[] = ['all', 'builtin', 'user', 'draft', 'archived']

/** 状态文字：归档优先，其次草稿 / 有未发布修改 / 已发布。 */
export function agentStatus(agent: AgentSummary): 'archived' | 'draft' | 'dirty' | 'published' {
  return draftEntityStatus(agent)
}

export function filterAgents(
  agents: readonly AgentSummary[],
  filter: Filter,
  query: string,
): AgentSummary[] {
  return agents.filter((agent) => {
    if (filter === 'archived' ? !agent.archived : agent.archived) return false
    if (filter === 'builtin' && agent.source !== 'builtin') return false
    if (filter === 'user' && agent.source !== 'user' && agent.source !== 'imported') return false
    if (filter === 'draft' && agent.status !== 'draft') return false
    return matchesLocalizedQuery(agent, agent.agentId, query)
  })
}

function AgentRow({
  agent,
  onOpen,
}: {
  readonly agent: AgentSummary
  readonly onOpen: (agent: AgentSummary) => void
}) {
  const { t, i18n } = useTranslation('agents')
  const providers = useSessionStore((s) => s.settings?.providers) ?? []
  const status = agentStatus(agent)
  const name = agentName(agent, i18n.language)
  const description = localized(agent.description, i18n.language, t('list.open', { name }))
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(agent)}
        className="flex w-full items-start gap-3 rounded-card bg-raise px-4 py-3.5 text-left shadow-raise transition-colors hover:bg-sunk"
      >
        <AgentAvatar icon={agent.icon} color={agent.color} size={34} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[14.5px] font-medium text-fg">{name}</span>
            {agent.version > 0 && (
              <Badge shape="pill" size="md" className="tabular">
                {t('version', { version: agent.version })}
              </Badge>
            )}
            {agent.source === 'official' ||
            agent.source === 'third-party' ||
            agent.source === 'local' ? (
              <AgentOriginBadge source={agent.source} />
            ) : (
              <Badge shape="pill" size="md">
                {t(`source.${agentSourceKey(agent.source)}`)}
              </Badge>
            )}
            <DraftStatusBadge status={status} label={t(`status.${status}`)} />
          </span>
          <span className="mt-1 block line-clamp-2 text-[13px] leading-relaxed text-muted">
            {description}
          </span>
          <span className="mt-1 block text-note text-faint">
            {agent.modelMode === 'fixed' && agent.model
              ? modelLabel(agent.model, providers)
              : t('model.follow')}
          </span>
        </span>
      </button>
    </li>
  )
}

export function AgentsPage({
  onOpen,
  catalogError,
  onCatalogRetry,
}: {
  /** 打开编辑器。`agentId` 为空时创建新草稿。 */
  readonly onOpen: (agentId: string) => void
  readonly catalogError?: ErrorInfo | undefined
  readonly onCatalogRetry?: () => void
}) {
  const { t } = useTranslation('agents')
  const agents = useSessionStore((s) => s.agents)
  const refreshAgents = useSessionStore((s) => s.refreshAgents)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')

  useEffect(() => {
    void refreshAgents({ includeArchived: true })
  }, [refreshAgents])

  const open = useCallback((agent: AgentSummary) => onOpen(agent.agentId), [onOpen])
  const visible = filterAgents(agents, filter, query)
  const custom = agents.filter(
    (agent) => (agent.source === 'user' || agent.source === 'imported') && !agent.archived,
  )
  // 列表还没加载出来（agents 为空）时先不显示空状态，避免打开页面时闪一下提示。
  const customEmpty =
    agents.length > 0 && filter === 'user' && custom.length === 0 && query.trim() === ''

  return (
    <div className="flex w-full flex-col gap-5">
      {catalogError !== undefined && onCatalogRetry !== undefined && (
        <AgentCatalogErrorBanner error={catalogError} onRetry={onCatalogRetry} />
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

      {visible.length === 0 ? (
        customEmpty ? (
          <SettingsEmpty
            icon={<Bot />}
            title={t('list.emptyTitle')}
            description={t('list.emptyDescription')}
          />
        ) : (
          agents.length > 0 && (
            <SettingsCard className="items-center gap-2 py-8 text-center">
              <p className="text-note text-muted">{t('list.noMatch')}</p>
            </SettingsCard>
          )
        )
      ) : (
        <ul aria-label={t('page.title')} className="flex flex-col gap-2.5">
          {visible.map((agent) => (
            <AgentRow key={agent.agentId} agent={agent} onOpen={open} />
          ))}
        </ul>
      )}
      {/* 列表为空时也提示当前没有匹配项，避免筛选后看起来像加载失败 */}
      {visible.length === 0 && agents.length === 0 && (
        <p className="sr-only">{t('list.noMatch')}</p>
      )}
    </div>
  )
}
