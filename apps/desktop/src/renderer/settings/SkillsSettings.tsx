/**
 * 设置页“技能”（M3-08，capabilities 组）：列出内置、本机 `.agents`、已安装和已开启项目的技能。
 *
 * - 列表按来源分组（内置 / 本机 / 已安装 / 每个项目），合在一个面板里；行只显示名称、描述与 token 列，操作只有
 *   启用开关和卸载（用户安装的技能），点行打开右侧抽屉看详情。
 *   不再提供“始终加载”：需要时用 `/技能名` 只为这一轮注入正文。旧版留下的始终加载在下一次切换启用时清掉。
 * - 详情是右侧抽屉：顶部固定名称、来源、启用与卸载，正文在自己的区域滚动，附带文件默认收起。
 * - 安装时先用系统对话框选择文件夹或 zip（`skill.pickSource`），主进程只读取并返回预览，确认后才写盘。
 * - 项目内技能只为开启了“启用项目内技能”的项目读取，合并到列表里；内置与已安装的技能只读一次。
 * - 脚本不会自动运行：预览与详情都会标出；是否审批取决于权限设置（默认每次询问）。
 */
import { ChevronDown, FileCode2, ListChecks, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HubSkillCard, SkillDetail, SkillInstallSource, SkillSummary } from '@cairn/protocol'
import { projectDisplayName } from '../project-name.js'
import { useSessionStore } from '../store-context.js'
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Spinner,
  Switch,
} from '../ui/index.js'
import { SettingsCard, SettingsEmpty } from './Field.js'
import { ListFilter } from './ListFilter.js'
import { SettingsHeader } from './SettingsPage.js'
import { SkillsDialogs } from './SkillsDialogs.js'
import { SkillsMarketView } from './SkillsMarketView.js'
import { SkillGlyph } from './SettingIcons.js'
import { peekSettingsData, setSettingsData, useSettingsData } from './settings-data-cache.js'

/** 技能页缓存的 key：离开设置再回来先显示上次的列表。 */
const SKILLS_KEY = 'settings:skills'
const HUB_SKILLS_KEY = 'settings:hub:skills'

type PickKind = SkillInstallSource['kind']

const keyOf = (skill: SkillSummary) => `${skill.source}:${skill.projectId ?? ''}:${skill.name}`

function SkillRow({
  skill,
  selectionMode = false,
  selected = false,
  onSelect,
  onChanged,
  onOpen,
  onUninstall,
}: {
  readonly skill: SkillSummary
  readonly selectionMode?: boolean
  readonly selected?: boolean
  readonly onSelect?: (selected: boolean) => void
  readonly onChanged: () => Promise<void>
  /** 点行打开详情；`element` 用来在抽屉关闭后把焦点还回来。 */
  readonly onOpen: (skill: SkillSummary, element: HTMLElement) => void
  readonly onUninstall: (skill: SkillSummary) => void
}) {
  const { t, i18n } = useTranslation('settings')
  const setSkillEnabled = useSessionStore((s) => s.setSkillEnabled)
  const tokens = new Intl.NumberFormat(i18n.language).format(
    !skill.enabled || skill.shadowed ? 0 : skill.pinned ? skill.tokens.pinned : skill.tokens.index,
  )
  const toggle = (enabled: boolean) => {
    void setSkillEnabled({
      name: skill.name,
      source: skill.source,
      ...(skill.projectId !== undefined ? { projectId: skill.projectId } : {}),
      enabled,
      // 界面已不提供“始终加载”，旧版设过的随这次切换一起清掉
      ...(skill.pinned ? { pinned: false } : {}),
    }).then((updated) => {
      if (updated) void onChanged()
    })
  }
  return (
    <li className="border-t-hairline border-hair">
      <div
        aria-label={skill.name}
        tabIndex={0}
        className={cn(
          'flex min-w-0 cursor-pointer items-center gap-3 px-4 py-3 outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:ring-inset',
          selected && 'bg-accent-soft',
        )}
        onClick={(event) =>
          selectionMode ? onSelect?.(!selected) : onOpen(skill, event.currentTarget)
        }
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          if (selectionMode) onSelect?.(!selected)
          else onOpen(skill, event.currentTarget)
        }}
      >
        {selectionMode && (
          <span className="flex shrink-0" onClick={(event) => event.stopPropagation()}>
            <Checkbox
              checked={selected}
              aria-label={t('skills.selectAria', { name: skill.name })}
              onChange={(event) => onSelect?.(event.currentTarget.checked)}
            />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="truncate text-ui font-medium text-fg">{skill.name}</p>
            {skill.shadowed && (
              <Badge
                title={t('skills.shadowed.hint')}
                tone="danger"
                shape="pill"
                size="md"
                className="text-micro"
              >
                {t('skills.shadowed')}
              </Badge>
            )}
            {skill.hasScripts && (
              <Badge tone="sunk2" shape="pill" size="md" className="text-micro text-fg2">
                {t('skills.hasScripts')}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 truncate text-note text-muted" title={skill.description}>
            {skill.description}
          </p>
        </div>
        {!selectionMode && (
          <>
            <span className="w-[5.75rem] shrink-0 text-right tabular text-caption text-faint">
              {t('skills.tokens', { tokens })}
            </span>
            <div
              className="flex shrink-0 items-center gap-1.5"
              onClick={(event) => event.stopPropagation()}
            >
              <Switch
                checked={skill.enabled}
                aria-label={t('skills.enabledAria', { name: skill.name })}
                title={t('skills.enabled')}
                onCheckedChange={toggle}
              />
              {skill.source === 'user' && (
                <IconButton
                  label={t('skills.uninstallAria', { name: skill.name })}
                  size="icon-sm"
                  className="hover:bg-danger-soft hover:text-danger"
                  onClick={() => onUninstall(skill)}
                >
                  <Trash2 />
                </IconButton>
              )}
            </div>
          </>
        )}
      </div>
    </li>
  )
}

export function SkillsSettings({
  onOpenPermissions,
}: { readonly onOpenPermissions?: () => void } = {}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const projects = useSessionStore((s) => s.projects)
  const refreshProjects = useSessionStore((s) => s.refreshProjects)
  const listSkills = useSessionStore((s) => s.listSkills)
  const getSkill = useSessionStore((s) => s.getSkill)
  const pickSkillSource = useSessionStore((s) => s.pickSkillSource)
  const installSkill = useSessionStore((s) => s.installSkill)
  const installSkillFromUrl = useSessionStore((s) => s.installSkillFromUrl)
  const searchHubSkills = useSessionStore((s) => s.searchHubSkills)
  const uninstallSkill = useSessionStore((s) => s.uninstallSkill)
  const setSkillEnabled = useSessionStore((s) => s.setSkillEnabled)

  const {
    value: skillData,
    failed: skillsFailed,
    reload: reloadSkills,
  } = useSettingsData(SKILLS_KEY, async () => {
    // 项目内技能是否读取取决于项目设置，先刷新项目，再一次性合并读取。
    const currentProjects = (await refreshProjects()) ?? projects
    const base = await listSkills()
    if (!base) return undefined
    const enabled = currentProjects.filter((project) => project.enableProjectSkills === true)
    const extras = await Promise.all(enabled.map((project) => listSkills(project.projectId)))
    const merged = [...base]
    const seen = new Set(merged.map(keyOf))
    for (const skill of extras.flatMap((result) => result ?? [])) {
      if (skill.source !== 'project' || seen.has(keyOf(skill))) continue
      seen.add(keyOf(skill))
      merged.push(skill)
    }
    return merged
  })
  const skills = skillData ?? []
  const load = useCallback(async () => {
    await reloadSkills()
  }, [reloadSkills])
  const [detail, setDetail] = useState<{ skill: SkillSummary; data?: SkillDetail } | undefined>()
  /** 打开抽屉的那张卡片，关闭后把焦点还回去。 */
  const detailTrigger = useRef<HTMLElement | undefined>(undefined)
  /** 关闭抽屉是否要把焦点还给卡片（卸载确认、进入批量时不需要）。 */
  const restoreFocus = useRef(false)
  const filesRef = useRef<HTMLDivElement | null>(null)
  const [preview, setPreview] = useState<
    { source: SkillInstallSource; skill: SkillDetail } | undefined
  >()
  const [installing, setInstalling] = useState(false)
  const [uninstalling, setUninstalling] = useState<readonly SkillSummary[]>([])
  const [query, setQuery] = useState('')
  const [batchMode, setBatchMode] = useState(false)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<'installed' | 'market'>('installed')
  const [hubQuery, setHubQuery] = useState('')
  // 市场列表也缓存：默认浏览结果在离开页面后保留，回来先显示再后台刷新。
  const [hubItems, setHubItems] = useState<readonly HubSkillCard[] | undefined>(() =>
    peekSettingsData(HUB_SKILLS_KEY),
  )
  const [hubLoading, setHubLoading] = useState(false)
  const [hubFailed, setHubFailed] = useState(false)
  const [installingSlug, setInstallingSlug] = useState<string | undefined>()

  const sourceLabel = (skill: SkillSummary) => {
    if (skill.source === 'builtin') return t('skills.source.builtin')
    if (skill.source === 'agents') return t('skills.source.agents')
    if (skill.source === 'user') return t('skills.source.user')
    const name = projectDisplayName(
      projects.find((project) => project.projectId === skill.projectId),
      tc('project.defaultName'),
      skill.projectId ?? '',
    )
    return t('skills.source.project', { name })
  }

  const normalized = query.trim().toLocaleLowerCase()
  const visible =
    normalized === ''
      ? skills
      : skills.filter((skill) =>
          [skill.name, skill.description, sourceLabel(skill)]
            .join(' ')
            .toLocaleLowerCase()
            .includes(normalized),
        )
  const selectedSkills = visible.filter((skill) => selected.includes(keyOf(skill)))
  const selectedRemovable = selectedSkills.filter((skill) => skill.source === 'user')
  const allVisibleSelected =
    visible.length > 0 && visible.every((skill) => selected.includes(keyOf(skill)))

  /** 按来源分组：内置 → 本机 → 已安装 → 每个项目；搜索后没有内容的组不显示。 */
  const projectIds: string[] = []
  for (const item of skills) {
    if (
      item.source === 'project' &&
      item.projectId !== undefined &&
      !projectIds.includes(item.projectId)
    ) {
      projectIds.push(item.projectId)
    }
  }
  const visibleKeys = new Set(visible.map(keyOf))
  const groups = [
    {
      key: 'builtin',
      label: t('skills.source.builtin'),
      skills: skills.filter((skill) => skill.source === 'builtin'),
    },
    {
      key: 'agents',
      label: t('skills.source.agents'),
      skills: skills.filter((skill) => skill.source === 'agents'),
    },
    {
      key: 'user',
      label: t('skills.source.user'),
      skills: skills.filter((skill) => skill.source === 'user'),
    },
    ...projectIds.map((projectId) => ({
      key: `project:${projectId}`,
      label: projectDisplayName(
        projects.find((project) => project.projectId === projectId),
        tc('project.defaultName'),
        projectId,
      ),
      skills: skills.filter((skill) => skill.source === 'project' && skill.projectId === projectId),
    })),
  ]
    .map((group) => ({
      ...group,
      skills: group.skills.filter((skill) => visibleKeys.has(keyOf(skill))),
    }))
    .filter((group) => group.skills.length > 0)

  const pick = async (kind: PickKind) => {
    const source = await pickSkillSource(kind)
    if (!source) return
    const result = await installSkill(source)
    if (result) setPreview({ source, skill: result.skill })
  }

  const confirmInstall = async () => {
    if (!preview || installing) return
    setInstalling(true)
    const result = await installSkill(preview.source, true)
    setInstalling(false)
    if (result) {
      setPreview(undefined)
      await load()
    }
  }

  const [filesOpen, setFilesOpen] = useState(false)

  const openDetail = async (skill: SkillSummary, element?: HTMLElement) => {
    if (element !== undefined) detailTrigger.current = element
    restoreFocus.current = true
    setFilesOpen(false)
    setDetail({ skill })
    const data = await getSkill({
      name: skill.name,
      source: skill.source,
      ...(skill.projectId !== undefined ? { projectId: skill.projectId } : {}),
    })
    setDetail((current) =>
      current !== undefined && keyOf(current.skill) === keyOf(skill)
        ? { skill, ...(data ? { data } : {}) }
        : current,
    )
  }

  /** 关闭抽屉；`restore` 为 false 时（卸载确认、进入批量）不把焦点还给卡片。 */
  const closeDetail = (restore = true) => {
    restoreFocus.current = restore
    setDetail(undefined)
  }

  /** 详情抽屉里的启用开关：与卡片相同，顺带清掉旧版的“始终加载”。 */
  const toggleDetail = async (enabled: boolean) => {
    if (detail === undefined) return
    const skill = detail.skill
    const updated = await setSkillEnabled({
      name: skill.name,
      source: skill.source,
      ...(skill.projectId !== undefined ? { projectId: skill.projectId } : {}),
      enabled,
      ...(skill.pinned ? { pinned: false } : {}),
    })
    if (!updated) return
    setDetail((current) =>
      current !== undefined && keyOf(current.skill) === keyOf(skill)
        ? { ...current, skill: { ...current.skill, enabled, pinned: false } }
        : current,
    )
    await load()
  }

  /** 列表刷新后把抽屉里的启用/覆盖状态同步过来（例如刚启用就变成被覆盖）。 */
  useEffect(() => {
    setDetail((current) => {
      if (current === undefined) return current
      const fresh = skills.find((skill) => keyOf(skill) === keyOf(current.skill))
      if (
        fresh === undefined ||
        (fresh.enabled === current.skill.enabled &&
          fresh.shadowed === current.skill.shadowed &&
          fresh.pinned === current.skill.pinned)
      ) {
        return current
      }
      return {
        ...current,
        skill: {
          ...current.skill,
          enabled: fresh.enabled,
          shadowed: fresh.shadowed,
          pinned: fresh.pinned,
        },
      }
    })
  }, [skills])

  /** 点脚本提示条：展开附带文件并滚到第一个脚本。 */
  const expandScripts = () => {
    setFilesOpen(true)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        filesRef.current
          ?.querySelector<HTMLElement>('[data-script-file]')
          ?.scrollIntoView?.({ block: 'nearest' })
      })
    })
  }

  const detailSkill = detail?.skill
  const scriptFiles = detail?.data?.files.filter((file) => file.script) ?? []
  /** 被覆盖时胜出的那份：同名、已启用、没有被覆盖。 */
  const shadowWinner =
    detailSkill?.shadowed === true
      ? skills.find((skill) => skill.name === detailSkill.name && skill.enabled && !skill.shadowed)
      : undefined
  const usage =
    detailSkill === undefined
      ? undefined
      : detailSkill.shadowed
        ? shadowWinner !== undefined
          ? t('skills.usage.shadowed', {
              name: detailSkill.name,
              winner: sourceLabel(shadowWinner),
            })
          : t('skills.usage.shadowedFallback', { name: detailSkill.name })
        : detailSkill.enabled
          ? t('skills.usage.enabled', { name: detailSkill.name })
          : t('skills.usage.disabled', { name: detailSkill.name })

  const confirmUninstall = async () => {
    if (uninstalling.length === 0) return
    const names = uninstalling.map((skill) => skill.name)
    setUninstalling([])
    await Promise.all(names.map((name) => uninstallSkill(name)))
    await load()
  }

  const applyBatch = async (patch: { enabled: boolean }) => {
    if (busy || selectedSkills.length === 0) return
    setBusy(true)
    await Promise.all(
      selectedSkills.map((skill) =>
        setSkillEnabled({
          name: skill.name,
          source: skill.source,
          ...(skill.projectId !== undefined ? { projectId: skill.projectId } : {}),
          ...patch,
          ...(skill.pinned ? { pinned: false } : {}),
        }),
      ),
    )
    setBusy(false)
    setSelected([])
    setBatchMode(false)
    await load()
  }

  const toggleBatch = () => {
    if (!batchMode) closeDetail(false)
    setBatchMode(!batchMode)
    setSelected([])
  }

  const searchMarket = async (query = hubQuery) => {
    setHubLoading(true)
    setHubFailed(false)
    const items = await searchHubSkills(query.trim())
    setHubLoading(false)
    if (!items) {
      setHubFailed(true)
      return
    }
    setHubItems(items)
  }

  const installFromMarket = async (card: HubSkillCard) => {
    if (!card.downloadUrl || installingSlug) return
    setInstallingSlug(card.slug)
    const result = await installSkillFromUrl(card.downloadUrl)
    setInstallingSlug(undefined)
    if (result) {
      await load()
      setView('installed')
    }
  }

  // 进入市场时先显示缓存里的浏览结果，同时后台刷新；用户正在搜索时不覆盖搜索结果。
  const hubQueryRef = useRef(hubQuery)
  hubQueryRef.current = hubQuery
  useEffect(() => {
    if (view !== 'market') return
    let cancelled = false
    setHubLoading(true)
    void searchHubSkills('').then((items) => {
      if (cancelled) return
      setHubLoading(false)
      if (!items) {
        setHubFailed(true)
        return
      }
      setHubFailed(false)
      setSettingsData(HUB_SKILLS_KEY, items)
      if (hubQueryRef.current.trim() === '') setHubItems(items)
    })
    return () => {
      cancelled = true
    }
  }, [view, searchHubSkills])

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SettingsHeader
          icon={<SkillGlyph />}
          title={t('section.skills.title')}
          description={t('section.skills.description')}
        />
        {view === 'installed' && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button>
                <Plus />
                {t('skills.install')}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void pick('directory')}>
                <FileCode2 />
                {t('skills.install.directory')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void pick('zip')}>
                <FileCode2 />
                {t('skills.install.zip')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div
        role="tablist"
        aria-label={t('section.skills.title')}
        className="flex items-center gap-6 border-b-hairline border-hair"
      >
        {(
          [
            ['installed', t('skills.tab.installed')],
            ['market', t('skills.tab.market')],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={view === value}
            onClick={() => setView(value)}
            className={cn(
              'relative -mb-px px-0 pt-1 pb-2.5 text-ui transition-colors outline-none focus-visible:ring-1 focus-visible:ring-accent',
              view === value
                ? 'font-medium text-fg after:absolute after:bottom-0 after:left-1/2 after:h-0.5 after:w-5 after:-translate-x-1/2 after:rounded-full after:bg-fg'
                : 'text-muted hover:text-fg',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'market' && (
        <SkillsMarketView
          hubQuery={hubQuery}
          onHubQueryChange={setHubQuery}
          onSearch={() => void searchMarket()}
          loading={hubLoading}
          failed={hubFailed}
          items={hubItems}
          installingSlug={installingSlug}
          onInstall={(card) => void installFromMarket(card)}
        />
      )}

      {view === 'installed' && (
        <>
          {skills.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <ListFilter
                value={query}
                onChange={(value) => {
                  setQuery(value)
                  setSelected([])
                }}
                label={t('skills.search')}
                placeholder={t('skills.searchPlaceholder')}
              />
              <Button
                variant={batchMode ? 'secondary' : 'ghost'}
                aria-pressed={batchMode}
                onClick={toggleBatch}
              >
                <ListChecks />
                {batchMode ? t('skills.batch.exit') : t('skills.batch.toggle')}
              </Button>
            </div>
          )}
          {batchMode && (
            <div className="flex flex-wrap items-center gap-2 rounded-card bg-sunk px-3 py-2">
              <Checkbox
                checked={allVisibleSelected}
                indeterminate={selected.length > 0 && !allVisibleSelected}
                aria-label={t('skills.batch.selectAll')}
                onChange={(event) =>
                  setSelected(event.currentTarget.checked ? visible.map(keyOf) : [])
                }
              />
              <span className="text-note text-muted">
                {t('skills.batch.selected', { count: selected.length })}
              </span>
              <span className="flex-1" />
              <Button
                size="sm"
                disabled={selectedSkills.length === 0 || busy}
                onClick={() => void applyBatch({ enabled: true })}
              >
                {t('skills.batch.enable')}
              </Button>
              <Button
                size="sm"
                disabled={selectedSkills.length === 0 || busy}
                onClick={() => void applyBatch({ enabled: false })}
              >
                {t('skills.batch.disable')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-danger hover:bg-danger-soft hover:text-danger"
                disabled={selectedRemovable.length === 0 || busy}
                onClick={() => setUninstalling(selectedRemovable)}
              >
                {t('skills.batch.uninstall')}
              </Button>
              {selectedSkills.length > selectedRemovable.length && (
                <p className="w-full text-caption text-muted">
                  {t('skills.batch.removableHint', {
                    removable: selectedRemovable.length,
                    total: selectedSkills.length,
                  })}
                </p>
              )}
            </div>
          )}
          {skillData === undefined && !skillsFailed ? (
            <div className="flex items-center justify-center py-10 text-muted">
              <Spinner className="size-4" />
            </div>
          ) : skills.length === 0 ? (
            <SettingsEmpty
              icon={<SkillGlyph />}
              title={t('skills.emptyTitle')}
              description={t('skills.empty')}
            />
          ) : visible.length === 0 ? (
            <SettingsCard className="items-center gap-2 py-8 text-center">
              <p className="text-note text-muted">{t('skills.searchEmpty')}</p>
            </SettingsCard>
          ) : (
            <SettingsCard
              aria-label={t('skills.installedList')}
              className="gap-0 overflow-hidden p-0"
            >
              {groups.map((group, groupIndex) => (
                <section key={group.key} aria-labelledby={`skills-group-${group.key}`}>
                  <h3
                    id={`skills-group-${group.key}`}
                    className={cn(
                      'flex items-center gap-1.5 bg-sunk px-4 py-1.5 text-note font-normal text-muted',
                      groupIndex > 0 && 'border-t-hairline border-hair',
                    )}
                  >
                    <span>{group.label}</span>
                    <span className="tabular text-caption text-faint">{group.skills.length}</span>
                  </h3>
                  <ul className="flex flex-col">
                    {group.skills.map((skill) => (
                      <SkillRow
                        key={keyOf(skill)}
                        skill={skill}
                        selectionMode={batchMode}
                        selected={selected.includes(keyOf(skill))}
                        onSelect={(next) =>
                          setSelected((current) =>
                            next
                              ? [...current.filter((key) => key !== keyOf(skill)), keyOf(skill)]
                              : current.filter((key) => key !== keyOf(skill)),
                          )
                        }
                        onChanged={load}
                        onOpen={(item, element) => void openDetail(item, element)}
                        onUninstall={(item) => setUninstalling([item])}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </SettingsCard>
          )}
        </>
      )}

      <SkillsDialogs
        detail={detail}
        onCloseDetail={closeDetail}
        restoreFocus={restoreFocus}
        detailTrigger={detailTrigger}
        sourceLabel={sourceLabel}
        onToggleDetail={(enabled) => void toggleDetail(enabled)}
        onUninstall={(skill) => {
          setUninstalling([skill])
          closeDetail(false)
        }}
        scriptFiles={scriptFiles}
        onExpandScripts={expandScripts}
        onOpenPermissions={onOpenPermissions}
        usage={usage}
        detailSkill={detailSkill}
        filesOpen={filesOpen}
        onFilesOpenChange={setFilesOpen}
        filesRef={filesRef}
        preview={preview}
        onClosePreview={() => setPreview(undefined)}
        installing={installing}
        onConfirmInstall={() => void confirmInstall()}
        uninstalling={uninstalling}
        onUninstallingChange={setUninstalling}
        onConfirmUninstall={() => void confirmUninstall()}
      />
    </>
  )
}
