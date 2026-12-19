/**
 * 输入框里的 Agent / 团队选择器（M6-08、M7-09，管理界面 §7.1/§7.2）。
 *
 * 只列出已发布且未归档的 Agent 与团队模板：草稿需先发布才能在会话里选用。主列表只保留
 * 内置三种单 Agent 形态（智能体 / 计划 / 目标）和「更多 Agent」「团队模板」两个二级入口；
 * 自定义 Agent 与全部团队模板收进二级列表，团队模板再分为常用模板与专家团。搜索绕过层级
 * 直接显示命中项，← 或返回按钮回到主列表。选中团队后以模板的主控 Agent 为根运行，并纳入
 * 后续每一轮的协作说明。⌘. / Ctrl+. 打开；运行中不能切换——与主进程 `session.setAgent` /
 * `session.setTeam` 的 Busy 校验一致。会话页的切换会在同一会话里开始一个新运行，对话中出现
 * “已切换到 …”的分隔提示（由事件驱动）；新对话页通过 `onSelect` / `onSelectTeam` 只记录选择，
 * 等创建会话时再应用。
 */
import {
  ChevronDown,
  ChevronLeft,
  ListChecks,
  Search,
  Settings2,
  Target,
  UsersRound,
} from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { BUILTIN_CODER_ID, canonicalAgentId } from '@cairn/core'
import type { AgentDefinitionRef, AgentSummary, AgentTeamSummary } from '@cairn/protocol'
import { agentPickerShortcut, isAgentPickerKey } from '../layout/shortcuts.js'
import { useSessionStore } from '../store-context.js'
import {
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
  cn,
  scrollIntoViewIfNeeded,
} from '../ui/index.js'
import { AgentAvatar } from './AgentAvatar.js'
import { AgentPickerList } from './AgentPickerList.js'
import {
  availableTeams,
  groupTeams,
  pickerAgents,
  pickerTeams,
  type ComposerWorkMode,
  type CurrentTeam,
  type PickerEntry,
  type PickerView,
} from './agent-picker-model.js'
import { agentName, localized } from './model.js'

export {
  availableAgents,
  availableTeams,
  pickerAgents,
  pickerTeams,
  type ComposerWorkMode,
  type CurrentTeam,
} from './agent-picker-model.js'

export function AgentPicker({
  sessionId,
  agent,
  team,
  disabled = false,
  open: controlledOpen,
  onOpenChange,
  planMode = false,
  goalMode = false,
  onSelectMode,
  onSelect,
  onSelectTeam,
  onManage,
  onManageTeams,
  returnFocus,
}: {
  /** 已有会话：选中后直接切换这个会话的 Agent / 团队；新对话页省略。 */
  readonly sessionId?: string | undefined
  /** 当前的 Agent；还没有运行时用默认 Agent。 */
  readonly agent: AgentDefinitionRef | undefined
  /** 当前绑定的团队模板；没有绑定时为 undefined。 */
  readonly team?: CurrentTeam | undefined
  /** 运行中（含等待审批）：不能切换，与主进程一致。 */
  readonly disabled?: boolean | undefined
  /** 由 `/agent` 打开；省略时选择器自己管理开关。 */
  readonly open?: boolean | undefined
  readonly onOpenChange?: ((open: boolean) => void) | undefined
  /** 计划模式与目标模式（与智能体一起合并为 Cursor 风格三选一）。 */
  readonly planMode?: boolean | undefined
  readonly goalMode?: boolean | undefined
  readonly onSelectMode?: ((mode: ComposerWorkMode) => void) | undefined
  /** 新对话页：只把选择交给调用方，等创建会话时再应用。 */
  readonly onSelect?: ((agent: AgentSummary) => void) | undefined
  /** 新对话页选用团队；省略时切换当前会话的团队。 */
  readonly onSelectTeam?: ((team: AgentTeamSummary) => void) | undefined
  /** 菜单底部的“管理 Agents”；省略时不显示。 */
  readonly onManage?: (() => void) | undefined
  /** 菜单底部的“管理团队”；省略时不显示。 */
  readonly onManageTeams?: (() => void) | undefined
  /** 选中或 Esc 关闭时把焦点还给这里（通常是输入框）；省略时回到触发按钮。 */
  readonly returnFocus?: (() => void) | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const agents = useSessionStore((s) => s.agents) ?? []
  const teams = useSessionStore((s) => s.teams) ?? []
  const teamsLoaded = useSessionStore((s) => s.teams !== undefined)
  const recent = useSessionStore((s) => s.recentAgents) ?? []
  const setSessionAgent = useSessionStore((s) => s.setSessionAgent)
  const setSessionTeam = useSessionStore((s) => s.setSessionTeam)
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = onOpenChange ?? setInternalOpen
  const [query, setQuery] = useState('')
  const [view, setView] = useState<PickerView>('main')
  const [active, setActive] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const interactedOutside = useRef(false)
  const suppressCloseAutoFocus = useRef(false)
  const listId = useId()

  // 绑定了团队时显示团队名称；否则按主进程的默认 Agent（内置编程助手）显示，避免“没有选中项”。
  // 旧会话引用的官方插件 Agent 已内置，按对应的 builtin id 显示当前项。
  const requestedId = agent?.id ?? BUILTIN_CODER_ID
  const currentId = agents.some((item) => item.agentId === requestedId)
    ? requestedId
    : canonicalAgentId(requestedId)
  const current = agents.find((item) => item.agentId === currentId)
  const usableTeams = useMemo(() => availableTeams(teams), [teams])
  const boundTeam =
    team === undefined ? undefined : usableTeams.find((item) => item.teamId === team.teamId)
  // 找不到定义时如实显示 id，不冒充默认 Agent；归档的仍能显示名称。
  // 模板改名后以列表里的最新名称为准；已不可用时退回绑定时的名称。
  const teamLabel =
    team === undefined ? undefined : localized((boundTeam ?? team).name, i18n.language, team.teamId)
  const coderAgent = agents.find((item) => item.agentId === BUILTIN_CODER_ID)
  const agentLabel =
    teamLabel ??
    (current
      ? agentName(current, i18n.language)
      : currentId === BUILTIN_CODER_ID
        ? t('composer.agent.default')
        : currentId)
  const activeWorkMode: ComposerWorkMode | undefined =
    onSelectMode === undefined ? undefined : planMode ? 'plan' : goalMode ? 'goal' : 'agent'
  const label =
    activeWorkMode === 'plan'
      ? t('composer.mode.plan')
      : activeWorkMode === 'goal'
        ? t('composer.mode.goal')
        : agentLabel
  /** 当前 Agent 已归档：菜单里保留一行，标出来但不能再选。 */
  const archivedCurrent = team === undefined && current?.archived === true
  /** 绑定的团队已归档或不再可用：列表里保留一行提示，选择单个 Agent 即可离开。 */
  const unavailableTeam = team !== undefined && teamsLoaded && boundTeam === undefined
  const searching = query.trim() !== ''
  const teamOptions = useMemo(() => pickerTeams(teams, query), [teams, query])
  const teamGroups = useMemo(() => groupTeams(teamOptions), [teamOptions])
  const agentOptions = useMemo(() => {
    const list = pickerAgents(agents, recent, query)
    return onSelectMode === undefined
      ? list
      : list.filter((item) => item.agentId !== BUILTIN_CODER_ID)
  }, [agents, recent, query, onSelectMode])
  const moreAgentOptions = useMemo(
    () => agentOptions.filter((item) => item.agentId !== BUILTIN_CODER_ID),
    [agentOptions],
  )
  const allMoreAgents = useMemo(
    () => pickerAgents(agents, recent, '').filter((item) => item.agentId !== BUILTIN_CODER_ID),
    [agents, recent],
  )
  const coderOption =
    onSelectMode === undefined
      ? agentOptions.find((item) => item.agentId === BUILTIN_CODER_ID)
      : undefined
  const modeOptions = useMemo<readonly ComposerWorkMode[]>(() => {
    if (onSelectMode === undefined) return []
    const needle = query.trim().toLowerCase()
    const all: readonly ComposerWorkMode[] = ['agent', 'plan', 'goal']
    if (needle === '') return all
    return all.filter((mode) => {
      const title =
        mode === 'agent'
          ? t('composer.agent.default')
          : mode === 'plan'
            ? t('composer.mode.plan')
            : t('composer.mode.goal')
      return title.toLowerCase().includes(needle) || mode.includes(needle)
    })
  }, [onSelectMode, query, t])
  const moreCurrent =
    team === undefined &&
    currentId !== BUILTIN_CODER_ID &&
    allMoreAgents.some((item) => item.agentId === currentId)
  const entries = useMemo<PickerEntry[]>(() => {
    const modes = modeOptions.map<PickerEntry>((mode) => ({
      kind: 'mode',
      key: `mode-${mode}`,
      mode,
      group: 'agent',
    }))
    const coder = coderOption
      ? [
          {
            kind: 'agent' as const,
            key: coderOption.agentId,
            agent: coderOption,
            group: 'agent' as const,
          },
        ]
      : []
    const agentRows = moreAgentOptions.map<PickerEntry>((item) => ({
      kind: 'agent',
      key: item.agentId,
      agent: item,
      group: 'agent',
    }))
    const teamRows = [
      ...teamGroups.common.map<PickerEntry>((item) => ({
        kind: 'team',
        key: `team-${item.teamId}`,
        team: item,
        group: 'common',
      })),
      ...teamGroups.expert.map<PickerEntry>((item) => ({
        kind: 'team',
        key: `team-${item.teamId}`,
        team: item,
        group: 'expert',
      })),
    ]
    if (searching) return [...modes, ...coder, ...agentRows, ...teamRows]
    if (view === 'agents') return agentRows
    if (view === 'teams') return teamRows
    return [
      ...modes,
      ...coder,
      ...(allMoreAgents.length > 0
        ? [{ kind: 'agents-entry' as const, key: 'agents-entry', group: 'agent' as const }]
        : []),
      ...(usableTeams.length > 0
        ? [{ kind: 'teams-entry' as const, key: 'teams-entry', group: 'teams' as const }]
        : []),
    ]
  }, [
    searching,
    view,
    modeOptions,
    coderOption,
    moreAgentOptions,
    teamGroups,
    allMoreAgents.length,
    usableTeams.length,
  ])
  const selected = entries[Math.min(active, entries.length - 1)]
  const hasTeams = team !== undefined || usableTeams.length > 0
  const viewTitle = view === 'agents' ? t('composer.agent.more') : t('composer.team.section')

  useEffect(() => {
    if (!open) return
    // 打开时高亮当前使用的模式 / 入口 / 团队：直接按 Enter 不会换成列表第一项。
    const currentIndex = entries.findIndex((entry) => {
      if (entry.kind === 'mode') {
        if (entry.mode === 'plan') return planMode
        if (entry.mode === 'goal') return goalMode
        return !planMode && !goalMode && team === undefined && currentId === BUILTIN_CODER_ID
      }
      if (entry.kind === 'agent') {
        return team === undefined && !planMode && !goalMode && entry.agent.agentId === currentId
      }
      if (entry.kind === 'agents-entry') return moreCurrent && !planMode && !goalMode
      if (entry.kind === 'teams-entry') return team !== undefined
      return entry.team.teamId === team?.teamId
    })
    setActive(currentIndex === -1 ? 0 : currentIndex)
  }, [open, view])

  // 收起时回到主列表；换搜索词就回到第一项。
  useEffect(() => {
    if (!open) setView('main')
  }, [open])
  useEffect(() => setActive(0), [query])

  // 键盘上下选择时让高亮项保持在可视范围内；测试环境没有 scrollIntoView 时跳过。
  useEffect(() => {
    if (!open) return
    scrollIntoViewIfNeeded(listRef.current?.querySelector<HTMLElement>('[data-active="true"]'))
  }, [open, active, entries.length])

  // 运行开始后立刻收起：切换请求会被主进程拒绝，留着面板只会让用户困惑。
  useEffect(() => {
    if (!disabled) return
    setOpen(false)
    setQuery('')
    setView('main')
  }, [disabled])

  // ⌘. / Ctrl+. 打开；对话框、菜单或候选列表打开时交给它们。
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (disabled || !isAgentPickerKey(event) || event.defaultPrevented) return
      if (
        document.querySelector(
          '[role="dialog"]:not([aria-hidden="true"]), [role="menu"], [role="listbox"]',
        )
      )
        return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [disabled])

  const close = (focusTrigger: boolean) => {
    if (!focusTrigger) suppressCloseAutoFocus.current = true
    setOpen(false)
    setQuery('')
    setView('main')
    if (!focusTrigger || returnFocus !== undefined) return
    trigger.current?.focus()
  }

  const chooseMode = (mode: ComposerWorkMode) => {
    close(true)
    onSelectMode?.(mode)
    if (mode === 'agent' && (team !== undefined || currentId !== BUILTIN_CODER_ID)) {
      if (onSelect !== undefined && coderAgent !== undefined) {
        onSelect(coderAgent)
        return
      }
      if (sessionId !== undefined) {
        void setSessionAgent(sessionId, {
          id: BUILTIN_CODER_ID,
          version: coderAgent?.version ?? 1,
        })
      }
    }
  }

  const choose = (next: AgentSummary | undefined) => {
    if (next === undefined) return
    close(true)
    onSelectMode?.('agent')
    // 绑定团队时当前根 Agent 就是主控：再次选它也是明确要离开团队。
    if (next.agentId === currentId && team === undefined) return
    if (onSelect !== undefined) {
      onSelect(next)
      return
    }
    if (sessionId !== undefined) {
      void setSessionAgent(sessionId, { id: next.agentId, version: next.version })
    }
  }

  const chooseTeam = (next: AgentTeamSummary | undefined) => {
    if (next === undefined) return
    close(true)
    onSelectMode?.('agent')
    if (onSelectTeam !== undefined) {
      onSelectTeam(next)
      return
    }
    if (sessionId !== undefined) void setSessionTeam(sessionId, next.teamId)
  }

  const enterView = (next: 'agents' | 'teams') => {
    setView(next)
    setActive(0)
    search.current?.focus()
  }

  const leaveView = () => {
    setView('main')
    setActive(0)
    search.current?.focus()
  }

  const chooseEntry = (entry: PickerEntry | undefined) => {
    if (entry === undefined) return
    if (entry.kind === 'mode') chooseMode(entry.mode)
    else if (entry.kind === 'team') chooseTeam(entry.team)
    else if (entry.kind === 'agents-entry') enterView('agents')
    else if (entry.kind === 'teams-entry') enterView('teams')
    else choose(entry.agent)
  }

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
      return
    }
    if (event.key === 'ArrowLeft' && query === '' && view !== 'main') {
      event.preventDefault()
      leaveView()
      return
    }
    if (
      event.key === 'ArrowRight' &&
      query === '' &&
      (selected?.kind === 'agents-entry' || selected?.kind === 'teams-entry')
    ) {
      event.preventDefault()
      chooseEntry(selected)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (entries.length === 0) return
      setActive((index) => {
        const base = Math.min(index, entries.length - 1)
        const step = event.key === 'ArrowDown' ? 1 : -1
        return (base + step + entries.length) % entries.length
      })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      chooseEntry(selected)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) interactedOutside.current = false
        else {
          setQuery('')
          setView('main')
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={trigger}
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={
            activeWorkMode === 'plan' || activeWorkMode === 'goal' || teamLabel === undefined
              ? t('composer.agent.label', { name: label })
              : t('composer.team.label', { name: label })
          }
          title={disabled ? t('composer.agent.busy') : label}
          className={cn(
            'flex h-7 max-w-[190px] items-center gap-1.5 rounded-item px-2 text-note outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-45 [&_svg]:size-3.5',
            activeWorkMode === 'plan' || activeWorkMode === 'goal'
              ? 'bg-accent-soft text-accent'
              : 'text-fg2',
          )}
        >
          {activeWorkMode === 'plan' ? (
            <ListChecks aria-hidden className="size-3.5 shrink-0 text-accent" />
          ) : activeWorkMode === 'goal' ? (
            <Target aria-hidden className="size-3.5 shrink-0 text-accent" />
          ) : team !== undefined ? (
            <span className="flex size-[18px] shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent">
              <UsersRound aria-hidden className="size-3" />
            </span>
          ) : (
            <AgentAvatar
              icon={current?.icon}
              color={current?.color}
              size={18}
              className="rounded-sm"
            />
          )}
          <span className="truncate">{label}</span>
          <ChevronDown className="shrink-0 text-faint" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="flex w-80 max-h-[var(--radix-popper-available-height)] flex-col overflow-hidden rounded-card border-hairline border-hair bg-raise p-1.5 text-ui shadow-2"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          search.current?.focus()
        }}
        onInteractOutside={() => {
          interactedOutside.current = true
        }}
        onCloseAutoFocus={(event) => {
          if (interactedOutside.current || suppressCloseAutoFocus.current) {
            suppressCloseAutoFocus.current = false
            return
          }
          event.preventDefault()
          if (returnFocus !== undefined) returnFocus()
          else trigger.current?.focus()
        }}
      >
        <label className="mb-1 flex h-8 shrink-0 items-center gap-2 rounded-item bg-sunk px-2">
          <Search aria-hidden className="size-3.5 shrink-0 text-faint" />
          <input
            ref={search}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder={hasTeams ? t('composer.picker.search') : t('composer.agent.search')}
            role="combobox"
            aria-label={hasTeams ? t('composer.picker.search') : t('composer.agent.search')}
            aria-autocomplete="list"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={selected === undefined ? undefined : `${listId}-${selected.key}`}
            className="min-w-0 flex-1 bg-transparent text-note text-fg outline-none placeholder:text-faint"
          />
          <Kbd aria-hidden>{agentPickerShortcut()}</Kbd>
        </label>
        {!searching && view !== 'main' && (
          <button
            type="button"
            onClick={leaveView}
            aria-label={t('composer.picker.back', { title: viewTitle })}
            className="flex h-8 shrink-0 items-center gap-1 rounded-item px-1 text-left text-ui font-medium text-fg2 outline-none hover:bg-hover focus-visible:bg-hover"
          >
            <ChevronLeft aria-hidden className="size-4 shrink-0 text-muted" />
            <span className="truncate">{viewTitle}</span>
          </button>
        )}
        <AgentPickerList
          listId={listId}
          listLabel={hasTeams ? t('composer.picker.title') : t('composer.agent.title')}
          listRef={listRef}
          entries={entries}
          selected={selected}
          agents={agents}
          currentId={currentId}
          currentAgent={current}
          coderAgent={coderAgent}
          team={team}
          teamLabel={teamLabel}
          unavailableTeam={unavailableTeam}
          archivedCurrent={archivedCurrent}
          moreAgents={allMoreAgents}
          moreCurrent={moreCurrent}
          teamCount={usableTeams.length}
          planMode={planMode}
          goalMode={goalMode}
          query={query}
          view={view}
          onHover={setActive}
          onChooseMode={chooseMode}
          onChooseAgent={choose}
          onChooseTeam={chooseTeam}
          onEnterView={enterView}
        />
        {entries.length === 0 && (
          <p className="px-2 py-2 text-note text-muted">
            {hasTeams ? t('composer.picker.empty') : t('composer.agent.empty')}
          </p>
        )}
        {(onManage !== undefined || onManageTeams !== undefined) && (
          <div className="mt-1 flex shrink-0 gap-1 border-t-hairline border-hair pt-1">
            {onManage !== undefined && (
              <button
                type="button"
                onClick={() => {
                  close(false)
                  onManage()
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return
                  event.preventDefault()
                  close(true)
                }}
                className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-item px-2 text-left text-ui text-fg2 outline-none hover:bg-hover focus-visible:bg-hover"
              >
                <Settings2 aria-hidden className="size-4 shrink-0 text-muted" />
                <span className="truncate">{t('composer.agent.manage')}</span>
              </button>
            )}
            {onManageTeams !== undefined && (
              <button
                type="button"
                onClick={() => {
                  close(false)
                  onManageTeams()
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return
                  event.preventDefault()
                  close(true)
                }}
                className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-item px-2 text-left text-ui text-fg2 outline-none hover:bg-hover focus-visible:bg-hover"
              >
                <UsersRound aria-hidden className="size-4 shrink-0 text-muted" />
                <span className="truncate">{t('composer.team.manage')}</span>
              </button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
