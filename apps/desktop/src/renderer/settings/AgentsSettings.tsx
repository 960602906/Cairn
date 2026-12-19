/**
 * 设置页「Agents」分区：把原来侧栏顶部的 Agent 管理移到这里，沿用设置分区的标题与纸面排版。
 *
 * - 列表页头部只有「新建 Agent」与「从空白开始」两个入口：新建 Agent 直接复制内置编程助手并进入编辑器，
 *   一步到位，不再弹选择框；复制其他 Agent 走列表行进入编辑器后的「复制」。
 * - 列表与编辑器沿用 `agents/` 下的组件，只负责列表 ↔ 编辑器切换。
 */
import { Bot, Plus } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BUILTIN_CODER_ID } from '@cairn/core'
import { AgentEditor } from '../agents/AgentEditor.js'
import { AgentsPage } from '../agents/AgentsPage.js'
import { useSessionStore } from '../store-context.js'
import { Button } from '../ui/index.js'
import { SettingsHeader } from './SettingsPage.js'
import { TeamsSettings } from './TeamsSettings.js'

const AGENTS_SETTINGS_TABS = {
  AGENTS: 'agents',
  TEAMS: 'teams',
} as const

type AgentsSettingsTab = (typeof AGENTS_SETTINGS_TABS)[keyof typeof AGENTS_SETTINGS_TABS]

export function AgentsSettings({
  initialTab = AGENTS_SETTINGS_TABS.AGENTS,
}: {
  readonly initialTab?: AgentsSettingsTab
} = {}) {
  const { t } = useTranslation('settings')
  const { t: ta } = useTranslation('agents')
  const duplicateAgent = useSessionStore((s) => s.duplicateAgent)
  const refreshAgents = useSessionStore((s) => s.refreshAgents)
  const [tab, setTab] = useState<AgentsSettingsTab>(initialTab)
  /** `undefined` 为列表；`'new'` 为空白草稿；其他为 Agent id。 */
  const [open, setOpen] = useState<string | 'new' | undefined>(undefined)

  const switcher = (
    <div
      role="tablist"
      aria-label={t('agents.tabs.label')}
      className="inline-flex self-start rounded-item bg-sunk p-0.5"
    >
      {(
        [
          [AGENTS_SETTINGS_TABS.AGENTS, t('section.agents.title')],
          [AGENTS_SETTINGS_TABS.TEAMS, t('section.teams.title')],
        ] as const
      ).map(([id, label]) => {
        const selected = tab === id
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => setTab(id)}
            className={`rounded-item px-3 py-1 text-ui transition-colors ${
              selected ? 'bg-paper font-medium text-fg shadow-1' : 'text-fg2 hover:text-fg'
            }`}
          >
            {label}
          </button>
        )
      })}
    </div>
  )

  if (tab === AGENTS_SETTINGS_TABS.TEAMS) {
    return <TeamsSettings switcher={switcher} />
  }

  const create = async (mode: 'blank' | 'copy') => {
    if (mode === 'blank') {
      setOpen('new')
      return
    }
    const created = await duplicateAgent(BUILTIN_CODER_ID)
    await refreshAgents({ includeArchived: true })
    setOpen(created?.agentId ?? 'new')
  }

  if (open === undefined) {
    return (
      <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <SettingsHeader
            icon={<Bot />}
            title={t('section.agents.title')}
            description={t('section.agents.description')}
          />
          <div className="flex shrink-0 items-center gap-2 pt-1">
            <Button variant="ghost" onClick={() => void create('blank')}>
              {ta('new.blank')}
            </Button>
            <Button variant="primary" onClick={() => void create('copy')}>
              <Plus />
              {ta('action.new')}
            </Button>
          </div>
        </div>
        {switcher}
        <AgentsPage onOpen={setOpen} />
      </>
    )
  }

  return (
    <AgentEditor
      key={open}
      agentId={open === 'new' ? undefined : open}
      onBack={() => setOpen(undefined)}
      onOpenAgent={setOpen}
      onChanged={() => void refreshAgents({ includeArchived: true })}
    />
  )
}
