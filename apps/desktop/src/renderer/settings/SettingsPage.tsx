/**
 * 设置页框架（M2-09，视觉规范 §8）：与对话页相同的窗口结构。左侧分类导航（顶部“返回对话 Esc”，铺在窗口
 * 底色上），右侧纸面，内容居中、最大宽度 920px；窄窗口收窄内边距。
 *
 * 分类收敛为四组：常规（通用与外观、已归档的对话）、模型与能力（模型供应商、技能、
 * MCP 服务、记忆）、安全（权限与审批），以及固定在底部的“关于 Cairn”。项目操作在会话栏里，
 * 不再占用设置分类；由会话或后台任务按需使用。
 * Esc 返回对话（有对话框或菜单打开时不处理）。
 *
 * macOS 的红绿灯压在左上角：导航顶部是 48px 的拖拽行，应用标志在红绿灯右边（与会话栏同样让出 84px），
 * 收起按钮在同一行右侧；窗口标题区不写应用名。
 */
import {
  Archive,
  Bot,
  Brain,
  CalendarClock,
  ChevronLeft,
  Cpu,
  Info,
  Palette,
  PanelLeftClose,
  Package,
  Radio,
  ShieldCheck,
  Webhook,
} from 'lucide-react'
import { useEffect, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSessionStore } from '../store-context.js'
import { CairnMark, IconButton, Kbd, SearchInput } from '../ui/index.js'
import { ArchivedSessionsSettings } from './ArchivedSessionsSettings.js'
import { AgentsSettings } from './AgentsSettings.js'
import { GeneralSettings } from './GeneralSettings.js'
import { AboutSettings } from './AboutSettings.js'
import { HooksSettings } from './HooksSettings.js'
import { McpSettings } from './McpSettings.js'
import { MemorySettings } from './MemorySettings.js'
import { PermissionsSettings } from './PermissionsSettings.js'
import { ProvidersSettings } from './ProvidersSettings.js'
import { McpGlyph, SkillGlyph } from './SettingIcons.js'
import { ScheduledTasksSettings } from './ScheduledTasksSettings.js'
import { ChannelsSettings } from './ChannelsSettings.js'
import { SkillsSettings } from './SkillsSettings.js'
import { PluginsSettings } from './PluginsSettings.js'
import { TITLE_BAR_INSET } from '../layout/WindowControls.js'

export type SettingsSection =
  | 'general'
  | 'archived'
  | 'agents'
  | 'teams'
  | 'scheduled'
  | 'providers'
  | 'skills'
  | 'mcp'
  | 'memory'
  | 'permissions'
  | 'hooks'
  | 'plugins'
  | 'channels'
  | 'about'

interface SectionEntry {
  readonly id: SettingsSection
  readonly icon: ReactNode
}

/** 分类分组：组名与其中的分类，按显示顺序。 */
const GROUPS: readonly {
  readonly group: 'general' | 'modelCapabilities' | 'security' | 'app'
  readonly sections: readonly SectionEntry[]
}[] = [
  {
    group: 'general',
    sections: [
      { id: 'general', icon: <Palette /> },
      { id: 'archived', icon: <Archive /> },
    ],
  },
  {
    group: 'modelCapabilities',
    sections: [
      { id: 'agents', icon: <Bot /> },
      { id: 'scheduled', icon: <CalendarClock /> },
      { id: 'providers', icon: <Cpu /> },
      { id: 'skills', icon: <SkillGlyph /> },
      { id: 'mcp', icon: <McpGlyph /> },
      { id: 'memory', icon: <Brain /> },
      { id: 'plugins', icon: <Package /> },
    ],
  },
  {
    group: 'security',
    sections: [
      { id: 'permissions', icon: <ShieldCheck /> },
      { id: 'hooks', icon: <Webhook /> },
      { id: 'channels', icon: <Radio /> },
    ],
  },
  {
    group: 'app',
    sections: [{ id: 'about', icon: <Info /> }],
  },
]

export function SettingsNav({
  open = true,
  collapsible = true,
  section,
  onSelect,
  onBack,
  onCollapse,
}: {
  readonly open?: boolean
  /** 叠层布局里导航常驻，不再显示收起按钮。 */
  readonly collapsible?: boolean
  readonly section: SettingsSection
  readonly onSelect: (section: SettingsSection) => void
  readonly onBack: () => void
  readonly onCollapse: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: ts } = useTranslation('session')
  const { t: tc } = useTranslation()
  const providerCount = useSessionStore((s) => s.settings?.providers.length ?? 0)
  const mac = window.cairn?.windowControls?.platform === 'darwin'
  const activeNav = section === 'teams' ? 'agents' : section
  const [query, setQuery] = useState('')
  const normalized = query.trim().toLocaleLowerCase()
  const matches = (id: SettingsSection) => {
    const fields = [
      t(`section.${id}.title`),
      t(`section.${id}.description`),
      t(`page.keywords.${id}`),
    ]
    if (id === 'agents') {
      fields.push(
        t('section.teams.title'),
        t('section.teams.description'),
        t('page.keywords.teams'),
      )
    }
    return fields.join(' ').toLocaleLowerCase().includes(normalized)
  }
  const visibleGroups = GROUPS.map(({ group, sections }) => ({
    group,
    sections: normalized === '' ? sections : sections.filter(({ id }) => matches(id)),
  })).filter(({ sections }) => sections.length > 0)
  return (
    <aside
      aria-hidden={!open}
      inert={!open}
      className={`h-full shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none ${
        open ? 'w-[252px] opacity-100' : 'pointer-events-none w-0 opacity-0'
      }`}
    >
      <div
        className={`flex h-full w-[252px] flex-col transition-transform duration-200 ease-out motion-reduce:transition-none ${
          open ? 'translate-x-0' : '-translate-x-3'
        }`}
      >
        {mac ? (
          // 红绿灯在这一行的左边，应用标志与收起按钮排在它右边，不再被压住；标题区只放标志。
          <div
            data-mac-titlebar
            className="drag flex h-12 shrink-0 items-center gap-2 pr-2 pl-[84px]"
          >
            <CairnMark size={18} className="shrink-0 text-fg" />
            {collapsible && (
              <IconButton
                label={ts('sidebar.collapse')}
                size="icon-sm"
                className="no-drag ml-auto"
                onClick={onCollapse}
              >
                <PanelLeftClose />
              </IconButton>
            )}
          </div>
        ) : (
          <>
            {collapsible ? (
              <div className="drag flex h-10 shrink-0 items-center justify-end px-2">
                <IconButton
                  label={ts('sidebar.collapse')}
                  size="icon-sm"
                  className="no-drag"
                  onClick={onCollapse}
                >
                  <PanelLeftClose />
                </IconButton>
              </div>
            ) : (
              <div className="drag h-3 shrink-0" />
            )}
            <div className="drag flex h-9 shrink-0 items-center gap-2 px-2.5 pb-1">
              <CairnMark size={22} className="text-fg" />
              <span className="text-ui font-semibold tracking-[-0.01em] text-fg">
                {tc('app.name')}
              </span>
            </div>
          </>
        )}
        <div className="px-2 pb-1">
          <button
            type="button"
            onClick={onBack}
            className="flex h-8 w-full items-center gap-2 rounded-item px-2.5 text-ui text-muted transition-colors hover:bg-hover hover:text-fg [&_svg]:size-4"
          >
            <ChevronLeft />
            <span className="flex-1 text-left">{t('page.back')}</span>
            <Kbd aria-hidden>{t('page.backKey')}</Kbd>
          </button>
          <SearchInput
            className="mt-2"
            value={query}
            onValueChange={setQuery}
            label={t('page.search')}
            placeholder={t('page.search')}
            inputClassName="h-8 rounded-item bg-sunk/60 text-note shadow-hair transition-colors hover:bg-sunk focus:bg-paper focus:shadow-field-focus-soft"
          />
        </div>
        <nav aria-label={t('page.nav')} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {visibleGroups.map(({ group, sections }) => (
            <div
              key={group}
              role="group"
              aria-labelledby={`settings-group-${group}`}
              className={group === 'app' ? 'mt-2 border-t-hairline border-hair pt-0.5' : undefined}
            >
              <div
                id={`settings-group-${group}`}
                className="px-2.5 pt-3.5 pb-1.5 text-caption font-medium text-muted"
              >
                {t(`group.${group}`)}
              </div>
              {sections.map(({ id, icon }) => {
                const current = id === activeNav
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={current ? 'page' : undefined}
                    onClick={() => onSelect(id)}
                    className={`flex h-9 w-full items-center gap-2.5 rounded-item px-2.5 text-left text-ui transition-colors [&_svg]:size-4 [&_svg]:text-muted ${
                      current ? 'bg-raise font-medium text-fg shadow-1' : 'text-fg2 hover:bg-hover'
                    } ${current ? '[&_svg]:text-accent' : ''}`}
                  >
                    {icon}
                    <span className="flex-1">{t(`section.${id}.title`)}</span>
                    {id === 'providers' && providerCount > 0 && (
                      <span className="tabular text-caption font-normal text-faint">
                        {providerCount}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          ))}
          {visibleGroups.length === 0 && (
            <p className="px-2.5 py-6 text-center text-note text-muted">
              {t('page.searchNoResults')}
            </p>
          )}
        </nav>
        <p className="px-4.5 pb-3 text-caption text-muted">{t('page.local')}</p>
      </div>
    </aside>
  )
}

/** 设置页的纸面内容；`leading` 放在顶栏（侧栏收起时的展开按钮）。 */
export function SettingsContent({
  section,
  leading,
  onBack,
  onNavigate,
}: {
  readonly section: SettingsSection
  readonly leading?: ReactNode
  readonly onBack: () => void
  /** 内容里的链接跳转到另一个分类（例如技能页的“查看权限设置”）。 */
  readonly onNavigate?: (section: SettingsSection) => void
}) {
  // Esc 返回对话；对话框或菜单打开时交给它们
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (
        document.querySelector(
          '[role="dialog"]:not([aria-hidden="true"]), [role="menu"], [role="listbox"]',
        )
      )
        return
      event.preventDefault()
      onBack()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onBack])

  return (
    <>
      <div
        className="drag flex h-12 shrink-0 items-center gap-1.5 bg-paper pl-3"
        style={TITLE_BAR_INSET}
      >
        {leading}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[920px] flex-col gap-6 px-8 pt-6 pb-16 max-[640px]:px-4">
          {section === 'general' && <GeneralSettings />}
          {section === 'archived' && <ArchivedSessionsSettings />}
          {(section === 'agents' || section === 'teams') && (
            <AgentsSettings
              key={section === 'teams' ? 'teams' : 'agents'}
              initialTab={section === 'teams' ? 'teams' : 'agents'}
            />
          )}
          {section === 'scheduled' && <ScheduledTasksSettings />}
          {section === 'providers' && <ProvidersSettings />}
          {section === 'skills' && (
            <SkillsSettings onOpenPermissions={() => onNavigate?.('permissions')} />
          )}
          {section === 'mcp' && <McpSettings />}
          {section === 'memory' && <MemorySettings />}
          {section === 'permissions' && <PermissionsSettings />}
          {section === 'hooks' && <HooksSettings />}
          {section === 'plugins' && <PluginsSettings />}
          {section === 'channels' && <ChannelsSettings />}
          {section === 'about' && <AboutSettings />}
        </div>
      </div>
    </>
  )
}

/** 设置页的标题与说明。 */
export function SettingsHeader({
  icon,
  title,
  description,
}: {
  readonly icon?: ReactNode
  readonly title: string
  readonly description: string
}) {
  return (
    <header className="flex items-start gap-4 pt-1">
      {icon && (
        <span
          aria-hidden
          className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-paper bg-accent-soft text-accent shadow-hair [&_svg]:size-5"
        >
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <h2 className="text-page tracking-[-0.01em] text-fg">{title}</h2>
        <p className="mt-1 max-w-[62ch] text-ui leading-relaxed text-muted">{description}</p>
      </div>
    </header>
  )
}
