/**
 * 供应商插件（ADR-0050）：官方目录浏览、插件预览与本地文件安装/卸载。
 */
import {
  ExternalLink,
  FileUp,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProviderTemplate } from '@cairn/core'
import type {
  ErrorInfo,
  PluginOrigin,
  ProviderCatalogItem,
  ProviderPluginInfo,
} from '@cairn/protocol'
import { useSessionStore } from '../../store-context.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  IconButton,
  Spinner,
} from '../../ui/index.js'
import {
  hostOf,
  iconSourceOf,
  OFFICIAL_CATALOG_PAGE,
  pluginIconSourceOf,
  supportedKinds,
} from '../providers-model.js'
import { Logo, PluginGlyph, useErrorText } from './shared.js'

/** 安装前的预览：插件的服务与 Key 会发送到的全部地址；确认后由 `install` 写入。 */
interface PluginPreview {
  readonly plugin: ProviderPluginInfo
  readonly replaces: boolean
  readonly origin: 'catalog' | 'file'
  readonly install: () => Promise<{ readonly ok: true } | { readonly ok: false; error: ErrorInfo }>
}

/** 一个服务会收到 Key 的地址：默认地址与各接入点，去重。 */
const addressesOf = (template: ProviderTemplate): readonly string[] => [
  ...new Set([
    template.baseUrl,
    ...(template.regions ?? []).map((region) => region.baseUrl),
    ...supportedKinds(template).flatMap((kind) => {
      const url = template.kindBaseUrls?.[kind]
      return url ? [url] : []
    }),
  ]),
]

/** 插件网站：显示主机名的文字链接，用系统浏览器打开。 */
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

/** 实际来源的标记：官方只给从官方目录安装、声明为官方且未改动的插件，不取自插件内容。 */
function OriginBadge({ origin }: { readonly origin: PluginOrigin | undefined }) {
  const { t } = useTranslation('settings')
  const value = origin ?? 'local'
  if (value === 'official') {
    return (
      <Badge tone="ok" size="xs" className="[&_svg]:size-3">
        <ShieldCheck />
        {t('providers.plugins.origin.official')}
      </Badge>
    )
  }
  return (
    <Badge tone="paper" size="xs">
      {t(`providers.plugins.origin.${value}`)}
    </Badge>
  )
}

/** 作者与网站：作者是插件自述的显示名，网站是可点击的文字链接。 */
function PluginMeta({
  author,
  homepage,
}: {
  readonly author: string | undefined
  readonly homepage: string | undefined
}) {
  const { t } = useTranslation('settings')
  if (!author && !homepage) return null
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted">
      {author && <span className="truncate">{t('providers.plugins.author', { author })}</span>}
      {author && homepage && <span aria-hidden>·</span>}
      {homepage && <HomepageLink href={homepage} />}
    </span>
  )
}

function PluginPreviewDialog({
  preview,
  onClose,
  onFailed,
}: {
  readonly preview: PluginPreview | undefined
  readonly onClose: () => void
  readonly onFailed: (error: ErrorInfo) => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const [busy, setBusy] = useState(false)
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
          preview ? <PluginGlyph source={pluginIconSourceOf(preview.plugin)} size={22} /> : null
        }
      >
        <div className="flex items-center gap-2">
          <DialogTitle>
            {t('providers.plugins.previewTitle', { name: preview?.plugin.name ?? '' })}
          </DialogTitle>
          {preview && <OriginBadge origin={preview.plugin.origin} />}
        </div>
        <DialogDescription>
          {preview?.origin === 'catalog'
            ? t('providers.plugins.previewFromCatalog')
            : t('providers.plugins.previewFromFile')}{' '}
          {t('providers.plugins.previewDescription')}
        </DialogDescription>
        {preview && (preview.plugin.author || preview.plugin.homepage) && (
          <div className="mt-2 text-note">
            <PluginMeta author={preview.plugin.author} homepage={preview.plugin.homepage} />
          </div>
        )}
        <ul
          aria-label={t('providers.plugins.previewList')}
          className="mt-4 flex max-h-64 flex-col gap-1 overflow-y-auto"
        >
          {preview?.plugin.templates.map((template) => (
            <li
              key={template.id}
              className="flex items-start gap-2.5 rounded-[9px] bg-sunk px-2.5 py-1.5"
            >
              <Logo
                name={template.displayName}
                kind={template.kind}
                template={template.id}
                source={iconSourceOf(template)}
                size={24}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-fg">
                  {template.displayName}
                  <span className="ml-1.5 font-normal text-faint">
                    {t(`providers.kind.${template.kind}.name`)}
                  </span>
                </span>
                {addressesOf(template).map((address) => (
                  <span key={address} className="block truncate font-mono text-[11.5px] text-muted">
                    {address}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
        {preview?.replaces && (
          <p className="mt-3 text-note text-warn">{t('providers.plugins.previewReplaces')}</p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
            {busy && <Spinner />}
            {t('providers.plugins.installConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 官方插件目录（ADR-0050）。 */
function OfficialCatalog({
  installed,
  onPreview,
}: {
  readonly installed: readonly ProviderPluginInfo[]
  readonly onPreview: (preview: PluginPreview) => void
}) {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const load = useSessionStore((s) => s.loadProviderCatalog)
  const previewPlugin = useSessionStore((s) => s.previewCatalogPlugin)
  const installPlugin = useSessionStore((s) => s.installCatalogPlugin)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<
    | { readonly status: 'loading' }
    | { readonly status: 'failed'; readonly error: ErrorInfo }
    | {
        readonly status: 'ready'
        readonly source: string
        readonly plugins: readonly ProviderCatalogItem[]
      }
  >({ status: 'loading' })
  const [opening, setOpening] = useState<string>()
  const [failure, setFailure] = useState<ErrorInfo>()

  const refresh = async () => {
    setState({ status: 'loading' })
    setFailure(undefined)
    const outcome = await load()
    setState(
      outcome.ok
        ? { status: 'ready', source: outcome.result.source, plugins: outcome.result.plugins }
        : { status: 'failed', error: outcome.error },
    )
  }

  const show = async (item: ProviderCatalogItem) => {
    setFailure(undefined)
    setOpening(item.id)
    const outcome = await previewPlugin(item.id)
    setOpening(undefined)
    if (!outcome.ok) {
      setFailure(outcome.error)
      return
    }
    const { plugin, replaces, sha256 } = outcome.result
    onPreview({
      plugin,
      replaces,
      origin: 'catalog',
      install: async () => {
        const done = await installPlugin(item.id, sha256)
        return done.ok ? { ok: true } : done
      },
    })
  }

  const installedById = new Map(installed.map((plugin) => [plugin.id, plugin]))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void refresh()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7">
          <Puzzle />
          {t('providers.catalog.browse')}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[calc(100dvh-64px)] w-[min(560px,calc(100vw-32px))] flex-col">
        <DialogTitle>{t('providers.catalog.title')}</DialogTitle>
        <DialogDescription>{t('providers.catalog.description')}</DialogDescription>
        <div className="mt-4 flex min-h-24 flex-col gap-1.5 overflow-y-auto">
          {state.status === 'loading' && (
            <p className="flex items-center gap-2 px-1 py-6 text-note text-muted">
              <Spinner />
              {t('providers.catalog.loading')}
            </p>
          )}
          {state.status === 'failed' && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-[9px] bg-danger-soft px-2.5 py-2 text-note text-danger"
            >
              <TriangleAlert className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                {t('providers.catalog.failed', { reason: errorText(state.error) })}
              </span>
              <Button size="sm" variant="ghost" className="h-7" onClick={() => void refresh()}>
                <RefreshCw />
                {t('providers.catalog.retry')}
              </Button>
            </div>
          )}
          {failure !== undefined && (
            <p
              role="alert"
              className="rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
            >
              {t('providers.catalog.previewFailed', { reason: errorText(failure) })}
            </p>
          )}
          {state.status === 'ready' && state.plugins.length === 0 && (
            <p className="px-1 py-6 text-note text-muted">{t('providers.catalog.empty')}</p>
          )}
          {state.status === 'ready' &&
            (['official', 'third-party'] as const).map((group) => {
              const items = state.plugins.filter((item) => item.source === group)
              if (items.length === 0) return null
              const heading =
                group === 'official'
                  ? t('providers.catalog.groupOfficial')
                  : t('providers.catalog.groupThirdParty')
              return (
                <section key={group} aria-label={heading} className="flex flex-col gap-1">
                  <h3 className="flex items-center gap-1.5 px-1 pt-1 text-[11.5px] font-medium text-muted">
                    {group === 'official' && <ShieldCheck className="size-3.5 text-ok" />}
                    {heading}
                  </h3>
                  {group === 'third-party' && (
                    <p className="px-1 text-note leading-relaxed text-muted">
                      {t('providers.catalog.thirdPartyHint')}
                    </p>
                  )}
                  <ul className="flex flex-col gap-1">
                    {items.map((item) => {
                      const current = installedById.get(item.id)
                      const update =
                        current !== undefined &&
                        item.version !== undefined &&
                        current.version !== item.version
                      return (
                        <li
                          key={item.id}
                          className="flex items-center gap-2.5 rounded-[9px] bg-sunk px-2.5 py-2"
                        >
                          <PluginGlyph source={pluginIconSourceOf(item)} />
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg">
                              <span className="truncate">{item.name}</span>
                              {item.version && (
                                <span className="shrink-0 font-normal text-faint">
                                  {t('providers.plugins.version', { version: item.version })}
                                </span>
                              )}
                              {group === 'official' && <OriginBadge origin="official" />}
                              {current !== undefined && (
                                <Badge tone="paper" size="xs">
                                  {update
                                    ? t('providers.catalog.update')
                                    : t('providers.catalog.installed')}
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
                            aria-label={t('providers.catalog.details', { name: item.name })}
                            onClick={() => void show(item)}
                          >
                            {opening === item.id && <Spinner />}
                            {current === undefined
                              ? t('providers.catalog.view')
                              : update
                                ? t('providers.catalog.updateAction')
                                : t('providers.catalog.reinstall')}
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })}
        </div>
        <a
          href={OFFICIAL_CATALOG_PAGE}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex w-fit items-center gap-1 text-note text-muted hover:text-fg [&_svg]:size-3"
        >
          {t('providers.catalog.source', {
            source: hostOf(state.status === 'ready' ? state.source : OFFICIAL_CATALOG_PAGE),
          })}
          <ExternalLink />
        </a>
      </DialogContent>
    </Dialog>
  )
}

export function ProviderPlugins() {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const errorText = useErrorText()
  const list = useSessionStore((s) => s.providerPlugins)
  const pick = useSessionStore((s) => s.pickProviderPlugin)
  const install = useSessionStore((s) => s.installProviderPlugin)
  const remove = useSessionStore((s) => s.removeProviderPlugin)
  const [preview, setPreview] = useState<PluginPreview>()
  const [failure, setFailure] = useState<ErrorInfo | undefined>()
  const plugins = list?.plugins ?? []
  const skipped = list?.skipped ?? []

  const choose = async () => {
    setFailure(undefined)
    const path = await pick()
    if (path === undefined) return
    const outcome = await install(path)
    if (!outcome.ok) {
      setFailure(outcome.error)
      return
    }
    setPreview({
      plugin: outcome.result.plugin,
      replaces: outcome.result.replaces,
      origin: 'file',
      install: async () => {
        const done = await install(path, true)
        return done.ok ? { ok: true } : done
      },
    })
  }

  return (
    <section aria-label={t('providers.plugins.title')} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1 px-1">
        <h3 className="text-[11.5px] font-medium text-muted">{t('providers.plugins.title')}</h3>
        <span className="flex-1" />
        <OfficialCatalog
          installed={plugins}
          onPreview={(next) => {
            setFailure(undefined)
            setPreview(next)
          }}
        />
        <Button variant="ghost" size="sm" className="h-7" onClick={() => void choose()}>
          <FileUp />
          {t('providers.plugins.install')}
        </Button>
      </div>
      <p className="px-1 text-note leading-relaxed text-muted">{t('providers.plugins.hint')}</p>
      {failure !== undefined && (
        <p
          role="alert"
          className="rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
        >
          {t('providers.plugins.installFailed', { reason: errorText(failure) })}
        </p>
      )}
      {(plugins.length > 0 || skipped.length > 0) && (
        <ul aria-label={t('providers.plugins.list')} className="flex flex-col gap-1">
          {plugins.map((plugin) => (
            <li
              key={plugin.id}
              className="flex items-center gap-2.5 rounded-[9px] bg-sunk px-2.5 py-1.5"
            >
              <PluginGlyph source={pluginIconSourceOf(plugin)} size={24} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg">
                  <span className="truncate">{plugin.name}</span>
                  {plugin.version && (
                    <span className="shrink-0 font-normal text-faint">
                      {t('providers.plugins.version', { version: plugin.version })}
                    </span>
                  )}
                  <OriginBadge origin={plugin.origin} />
                </span>
                <PluginMeta author={plugin.author} homepage={plugin.homepage} />
                <span className="block truncate text-[11.5px] text-muted">
                  {t('providers.plugins.services', { count: plugin.templates.length })}
                  {plugin.description ? ` · ${plugin.description}` : ''}
                </span>
              </span>
              <ConfirmDialog
                trigger={
                  <IconButton
                    label={t('providers.plugins.remove', { name: plugin.name })}
                    size="icon-sm"
                    className="text-muted hover:bg-danger-soft hover:text-danger"
                  >
                    <Trash2 />
                  </IconButton>
                }
                tone="danger"
                icon={<Trash2 />}
                title={t('providers.plugins.removeTitle', { name: plugin.name })}
                description={t('providers.plugins.removeDescription')}
                cancelLabel={tc('action.cancel')}
                confirmLabel={t('providers.plugins.removeConfirm')}
                closeOnConfirm
                onConfirm={() => void remove(plugin.id)}
              />
            </li>
          ))}
          {skipped.map((item) => (
            <li
              key={item.file}
              className="flex items-center gap-2.5 rounded-[9px] bg-warn-soft px-2.5 py-1.5 text-note text-warn"
            >
              <TriangleAlert className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {t('providers.plugins.skipped', {
                  file: item.file,
                  reason: errorText({ code: item.code }),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}

      <PluginPreviewDialog
        preview={preview}
        onClose={() => setPreview(undefined)}
        onFailed={setFailure}
      />
    </section>
  )
}
