/**
 * 团队模板插件市场（ADR-0055）：官方目录浏览、预览与本地 JSON 安装。
 */
import { teamPluginPublishedVersion } from '@cairn/core'
import type {
  AgentTeamSummary,
  ErrorInfo,
  LocalizedText,
  PluginOrigin,
  TeamCatalogItem,
  TeamPluginInfo,
  TeamPluginInstallAgentPreview,
  TeamSource,
} from '@cairn/protocol'
import {
  ExternalLink,
  FileUp,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  UsersRound,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { localized, resolveAgentName } from '../agents/model.js'
import { hostOf } from '../settings/providers-model.js'
import { useErrorText } from '../settings/providers/shared.js'
import { useSessionStore } from '../store-context.js'
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  SearchInput,
  Spinner,
} from '../ui/index.js'

export const OFFICIAL_TEAM_CATALOG_PAGE =
  'https://github.com/960602906/cairn-provider-plugins' as const

interface TeamPluginPreview {
  readonly plugin: TeamPluginInfo
  readonly agents: TeamPluginInstallAgentPreview
  readonly replaces: boolean
  readonly origin: 'catalog' | 'file'
  readonly install: () => Promise<{ readonly ok: true } | { readonly ok: false; error: ErrorInfo }>
}

/** 团队来源标记：官方（绿色盾牌）、第三方与本地。 */
export function TeamOriginBadge({ source }: { readonly source: TeamSource | PluginOrigin }) {
  const { t } = useTranslation('teams')
  if (source === 'user') return null
  if (source === 'official') {
    return (
      <Badge tone="ok" size="xs" className="[&_svg]:size-3">
        <ShieldCheck />
        {t('source.official')}
      </Badge>
    )
  }
  return (
    <Badge tone="paper" size="xs">
      {t(`source.${source === 'third-party' ? 'thirdParty' : 'local'}`)}
    </Badge>
  )
}

function TeamPluginIcon({ icon }: { readonly icon?: string }) {
  if (icon) {
    return <img src={icon} alt="" className="size-8 shrink-0 rounded-[8px] object-cover" />
  }
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-accent-soft text-accent [&_svg]:size-4"
    >
      <UsersRound />
    </span>
  )
}

function HomepageLink({ href }: { readonly href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex min-w-0 items-center gap-0.5 text-accent underline-offset-2 hover:underline [&_svg]:size-3 [&_svg]:shrink-0"
    >
      <span className="truncate">{hostOf(href)}</span>
      <ExternalLink />
    </a>
  )
}

function PluginMeta({
  author,
  homepage,
}: {
  readonly author: string | undefined
  readonly homepage: string | undefined
}) {
  const { t } = useTranslation('teams')
  if (!author && !homepage) return null
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted">
      {author && <span className="truncate">{t('plugin.author', { author })}</span>}
      {author && homepage && <span aria-hidden>·</span>}
      {homepage && <HomepageLink href={homepage} />}
    </span>
  )
}

function agentNameOf(name: LocalizedText, language: string, id: string): string {
  return localized(name, language, id)
}

export function TeamPluginPreviewDialog({
  preview,
  onClose,
  onFailed,
}: {
  readonly preview: TeamPluginPreview | undefined
  readonly onClose: () => void
  readonly onFailed: (error: ErrorInfo) => void
}) {
  const { t, i18n } = useTranslation('teams')
  const { t: tc } = useTranslation()
  const agents = useSessionStore((s) => s.agents)
  const [busy, setBusy] = useState(false)

  const title = preview
    ? localized(preview.plugin.displayName, i18n.language, preview.plugin.id)
    : ''

  const coordinator =
    preview === undefined
      ? ''
      : resolveAgentName(agents, preview.plugin.team.coordinator, i18n.language)

  const confirm = async () => {
    if (!preview) return
    setBusy(true)
    const outcome = await preview.install()
    setBusy(false)
    onClose()
    if (!outcome.ok) onFailed(outcome.error)
  }

  return (
    <Dialog open={preview !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        icon={
          preview ? (
            <TeamPluginIcon
              {...(preview.plugin.icon === undefined ? {} : { icon: preview.plugin.icon })}
            />
          ) : null
        }
      >
        <div className="flex items-center gap-2">
          <DialogTitle>{t('plugin.previewTitle', { name: title })}</DialogTitle>
          {preview && <TeamOriginBadge source={preview.plugin.origin} />}
        </div>
        <DialogDescription>
          {preview?.origin === 'catalog'
            ? t('plugin.previewFromCatalog')
            : t('plugin.previewFromFile')}{' '}
          {t('plugin.previewDescription')}
        </DialogDescription>
        {preview && (preview.plugin.author || preview.plugin.homepage) && (
          <div className="mt-2 text-note">
            <PluginMeta author={preview.plugin.author} homepage={preview.plugin.homepage} />
          </div>
        )}
        {preview && (
          <div className="mt-4 rounded-[9px] bg-sunk px-3 py-2.5">
            <p className="text-[13px] font-medium text-fg">{title}</p>
            <p className="mt-1 text-note text-muted">
              {t('plugin.summaryMeta', {
                pattern: t(`pattern.${preview.plugin.team.pattern}`),
                coordinator,
                count: preview.plugin.team.members.length,
              })}
            </p>
            <p className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-muted">
              {localized(preview.plugin.team.description, i18n.language, t('editor.untitled'))}
            </p>
          </div>
        )}
        {preview && preview.agents.toImport.length > 0 && (
          <section className="mt-4" aria-label={t('plugin.agentsToImport')}>
            <h3 className="px-1 text-[11.5px] font-medium text-muted">
              {t('plugin.agentsToImport')}
            </h3>
            <p className="px-1 text-note text-muted">{t('plugin.agentImportHint')}</p>
            <ul className="mt-1.5 flex max-h-40 flex-col gap-1 overflow-y-auto">
              {preview.agents.toImport.map((agent) => (
                <li
                  key={agent.id}
                  className="flex items-center gap-2 rounded-[9px] bg-sunk px-2.5 py-1.5 text-[13px]"
                >
                  <UsersRound className="size-4 shrink-0 text-accent" />
                  <span className="min-w-0 truncate text-fg">
                    {agentNameOf(agent.name, i18n.language, agent.id)}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-faint">{agent.id}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {preview && preview.agents.existing.length > 0 && (
          <section className="mt-3" aria-label={t('plugin.agentsExisting')}>
            <h3 className="px-1 text-[11.5px] font-medium text-muted">
              {t('plugin.agentsExisting')}
            </h3>
            <p className="px-1 text-note text-muted">{t('plugin.agentExistingHint')}</p>
            <ul className="mt-1.5 flex flex-col gap-1">
              {preview.agents.existing.map((agentId) => (
                <li
                  key={agentId}
                  className="flex items-center gap-2 rounded-[9px] bg-sunk px-2.5 py-1.5 text-[13px]"
                >
                  <UsersRound className="size-4 shrink-0 text-muted" />
                  <span className="min-w-0 truncate text-fg">
                    {resolveAgentName(agents, agentId, i18n.language)}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-faint">{agentId}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {preview?.replaces && (
          <p className="mt-3 text-note text-warn">{t('plugin.previewReplaces')}</p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
            {busy && <Spinner />}
            {t('plugin.installConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function TeamCatalogErrorBanner({
  error,
  onRetry,
}: {
  readonly error: ErrorInfo | undefined
  readonly onRetry: () => void
}) {
  const { t } = useTranslation('teams')
  const errorText = useErrorText()
  if (error === undefined) return null
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-[9px] bg-danger-soft px-2.5 py-2 text-note text-danger"
    >
      <TriangleAlert className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{t('catalog.failed', { reason: errorText(error) })}</span>
      <Button size="sm" variant="ghost" className="h-7" onClick={() => void onRetry()}>
        <RefreshCw />
        {t('catalog.retry')}
      </Button>
    </div>
  )
}

export function TeamInstallFromFileButton({
  onPreview,
  onFailed,
}: {
  readonly onPreview: (preview: TeamPluginPreview) => void
  readonly onFailed: (error: ErrorInfo) => void
}) {
  const { t } = useTranslation('teams')
  const pick = useSessionStore((s) => s.pickTeamPlugin)
  const install = useSessionStore((s) => s.installTeamPlugin)

  const choose = async () => {
    const path = await pick()
    if (path === undefined) return
    const outcome = await install(path)
    if (!outcome.ok) {
      onFailed(outcome.error)
      return
    }
    onPreview({
      plugin: outcome.result.plugin,
      agents: outcome.result.agents,
      replaces: outcome.result.replaces,
      origin: 'file',
      install: async () => {
        const done = await install(path, true)
        return done.ok ? { ok: true } : done
      },
    })
  }

  return (
    <Button variant="ghost" size="sm" className="h-7" onClick={() => void choose()}>
      <FileUp />
      {t('plugin.installFromFile')}
    </Button>
  )
}

function filterCatalogItems(
  items: readonly TeamCatalogItem[],
  query: string,
  language: string,
): TeamCatalogItem[] {
  const text = query.trim().toLowerCase()
  if (text === '') return [...items]
  return items.filter((item) => {
    const name = localized(item.name, language, item.id).toLowerCase()
    return (
      name.includes(text) ||
      item.id.toLowerCase().includes(text) ||
      item.description?.toLowerCase().includes(text)
    )
  })
}

export function TeamMarketButton({
  installedTeams,
  onInstalled,
}: {
  readonly installedTeams: readonly AgentTeamSummary[]
  readonly onInstalled: () => void
}) {
  const { t, i18n } = useTranslation('teams')
  const errorText = useErrorText()
  const load = useSessionStore((s) => s.loadTeamCatalog)
  const previewPlugin = useSessionStore((s) => s.previewTeamCatalogPlugin)
  const installPlugin = useSessionStore((s) => s.installTeamCatalogPlugin)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [preview, setPreview] = useState<TeamPluginPreview>()
  const [dialogError, setDialogError] = useState<ErrorInfo>()
  const [state, setState] = useState<
    | { readonly status: 'loading' }
    | { readonly status: 'failed'; readonly error: ErrorInfo }
    | {
        readonly status: 'ready'
        readonly source: string
        readonly plugins: readonly TeamCatalogItem[]
      }
  >({ status: 'loading' })
  const [opening, setOpening] = useState<string>()

  const installedById = useMemo(
    () =>
      new Map(
        installedTeams.filter((team) => team.source !== 'user').map((team) => [team.teamId, team]),
      ),
    [installedTeams],
  )

  const refresh = async () => {
    setState({ status: 'loading' })
    setDialogError(undefined)
    const outcome = await load()
    setState(
      outcome.ok
        ? { status: 'ready', source: outcome.result.source, plugins: outcome.result.plugins }
        : { status: 'failed', error: outcome.error },
    )
  }

  const show = async (item: TeamCatalogItem) => {
    setDialogError(undefined)
    setOpening(item.id)
    const outcome = await previewPlugin(item.id)
    setOpening(undefined)
    if (!outcome.ok) {
      setDialogError(outcome.error)
      return
    }
    const { plugin, replaces, sha256, agents } = outcome.result
    setOpen(false)
    setPreview({
      plugin,
      agents,
      replaces,
      origin: 'catalog',
      install: async () => {
        const done = await installPlugin(item.id, sha256)
        if (done.ok) onInstalled()
        return done.ok ? { ok: true } : done
      },
    })
  }

  const visiblePlugins = useMemo(() => {
    if (state.status !== 'ready') return []
    return filterCatalogItems(state.plugins, query, i18n.language)
  }, [i18n.language, query, state])

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) void refresh()
          else setQuery('')
        }}
      >
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8">
            <Puzzle />
            {t('action.market')}
          </Button>
        </DialogTrigger>
        <DialogContent className="flex max-h-[calc(100dvh-64px)] w-[min(560px,calc(100vw-32px))] flex-col">
          <DialogTitle>{t('catalog.title')}</DialogTitle>
          <DialogDescription>{t('plugin.marketDescription')}</DialogDescription>
          <SearchInput
            className="mt-3"
            value={query}
            onValueChange={setQuery}
            label={t('search.placeholder')}
            placeholder={t('search.placeholder')}
            inputClassName="h-8 rounded-item bg-raise pr-2.5 text-[13px] shadow-hair2"
          />
          <div className="mt-3 flex min-h-24 flex-col gap-1.5 overflow-y-auto">
            {state.status === 'loading' && (
              <p className="flex items-center gap-2 px-1 py-6 text-note text-muted">
                <Spinner />
                {t('catalog.loading')}
              </p>
            )}
            {state.status === 'failed' && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-[9px] bg-danger-soft px-2.5 py-2 text-note text-danger"
              >
                <TriangleAlert className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1">
                  {t('catalog.failed', { reason: errorText(state.error) })}
                </span>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => void refresh()}>
                  <RefreshCw />
                  {t('catalog.retry')}
                </Button>
              </div>
            )}
            {dialogError !== undefined && (
              <p
                role="alert"
                className="rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
              >
                {t('catalog.previewFailed', { reason: errorText(dialogError) })}
              </p>
            )}
            {state.status === 'ready' && visiblePlugins.length === 0 && (
              <p className="px-1 py-6 text-note text-muted">{t('catalog.empty')}</p>
            )}
            {state.status === 'ready' &&
              (['official', 'third-party'] as const).map((group) => {
                const items = visiblePlugins.filter((item) => item.source === group)
                if (items.length === 0) return null
                const heading =
                  group === 'official' ? t('catalog.groupOfficial') : t('catalog.groupThirdParty')
                return (
                  <section key={group} aria-label={heading} className="flex flex-col gap-1">
                    <h3 className="flex items-center gap-1.5 px-1 pt-1 text-[11.5px] font-medium text-muted">
                      {group === 'official' && <ShieldCheck className="size-3.5 text-ok" />}
                      {heading}
                    </h3>
                    {group === 'third-party' && (
                      <p className="px-1 text-note leading-relaxed text-muted">
                        {t('catalog.thirdPartyHint')}
                      </p>
                    )}
                    <ul className="flex flex-col gap-1">
                      {items.map((item) => {
                        const current = installedById.get(item.id)
                        const name = localized(item.name, i18n.language, item.id)
                        const update =
                          current !== undefined &&
                          item.version !== undefined &&
                          teamPluginPublishedVersion(item.version) !== current.version
                        return (
                          <li
                            key={item.id}
                            className="flex items-center gap-2.5 rounded-[9px] bg-sunk px-2.5 py-2"
                          >
                            <TeamPluginIcon
                              {...(item.icon === undefined ? {} : { icon: item.icon })}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg">
                                <span className="truncate">{name}</span>
                                {item.version && (
                                  <span className="shrink-0 font-normal text-faint">
                                    {t('version', { version: item.version })}
                                  </span>
                                )}
                                {group === 'official' && <TeamOriginBadge source="official" />}
                                {current !== undefined && (
                                  <Badge tone="paper" size="xs">
                                    {update ? t('catalog.update') : t('catalog.installed')}
                                  </Badge>
                                )}
                              </span>
                              <PluginMeta author={item.author} homepage={item.homepage} />
                              {item.description && (
                                <span className="block truncate text-[11.5px] text-muted">
                                  {item.description}
                                </span>
                              )}
                            </span>
                            <Button
                              size="sm"
                              disabled={opening !== undefined}
                              aria-label={t('catalog.details', { name })}
                              onClick={() => void show(item)}
                            >
                              {opening === item.id && <Spinner />}
                              {current === undefined
                                ? t('catalog.view')
                                : update
                                  ? t('catalog.updateAction')
                                  : t('catalog.reinstall')}
                            </Button>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )
              })}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <TeamInstallFromFileButton
              onPreview={(next) => {
                setOpen(false)
                setPreview({
                  ...next,
                  install: async () => {
                    const done = await next.install()
                    if (done.ok) onInstalled()
                    return done
                  },
                })
              }}
              onFailed={setDialogError}
            />
            <a
              href={OFFICIAL_TEAM_CATALOG_PAGE}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit items-center gap-1 text-note text-muted hover:text-fg [&_svg]:size-3"
            >
              {t('catalog.source', {
                source: hostOf(
                  state.status === 'ready' ? state.source : OFFICIAL_TEAM_CATALOG_PAGE,
                ),
              })}
              <ExternalLink />
            </a>
          </div>
        </DialogContent>
      </Dialog>

      <TeamPluginPreviewDialog
        preview={preview}
        onClose={() => setPreview(undefined)}
        onFailed={setDialogError}
      />
    </>
  )
}
