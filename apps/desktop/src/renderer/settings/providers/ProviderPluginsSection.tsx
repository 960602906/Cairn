/**
 * 供应商插件（ADR-0050）：官方目录浏览、插件预览与本地文件安装/卸载。
 */
import { ExternalLink, FileUp, Puzzle, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PluginCatalogMarket,
  type PluginCatalogMarketLabels,
} from '../../catalog/PluginCatalogMarket.js'
import { catalogRowAction, exactCatalogVersionSame } from '../../catalog/catalog-install-state.js'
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
  IconButton,
  Spinner,
} from '../../ui/index.js'
import { hostOf, iconSourceOf, pluginIconSourceOf, supportedKinds } from '../providers-model.js'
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

function filterProviderCatalogItems(
  items: readonly ProviderCatalogItem[],
  query: string,
): ProviderCatalogItem[] {
  const text = query.trim().toLowerCase()
  if (text === '') return [...items]
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(text) ||
      item.id.toLowerCase().includes(text) ||
      item.description?.toLowerCase().includes(text),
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
  const [dialogError, setDialogError] = useState<ErrorInfo>()

  const installedById = new Map(installed.map((plugin) => [plugin.id, plugin]))

  const labels: PluginCatalogMarketLabels = {
    loading: t('providers.catalog.loading'),
    empty: t('providers.catalog.empty'),
    failed: t('providers.catalog.failed'),
    failedBoth: t('providers.catalog.failedBoth'),
    fallbackGithub: t('providers.catalog.fallbackGithub'),
    fallbackGitee: t('providers.catalog.fallbackGitee'),
    retry: t('providers.catalog.retry'),
    previewFailed: t('providers.catalog.previewFailed'),
    groupOfficial: t('providers.catalog.groupOfficial'),
    groupThirdParty: t('providers.catalog.groupThirdParty'),
    thirdPartyHint: t('providers.catalog.thirdPartyHint'),
    officialCatalog: t('providers.catalog.officialCatalog'),
    installFromFile: t('providers.plugins.install'),
    searchPlaceholder: t('providers.catalog.search'),
  }

  const show = async (item: ProviderCatalogItem) => {
    setDialogError(undefined)
    const installed = installedById.get(item.id)
    const action = catalogRowAction(installed, item.version, exactCatalogVersionSame)
    if (action === 'installed') return
    const outcome = await previewPlugin(item.id)
    if (!outcome.ok) {
      setDialogError(outcome.error)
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

  return (
    <PluginCatalogMarket
      trigger={
        <Button variant="ghost" size="sm" className="h-7">
          <Puzzle />
          {t('providers.catalog.browse')}
        </Button>
      }
      title={t('providers.catalog.title')}
      description={t('providers.catalog.description')}
      labels={labels}
      footerStart={<></>}
      loadCatalog={async (pin) => {
        const outcome = await load(pin)
        return outcome.ok ? { ok: true, result: outcome.result } : outcome
      }}
      filterItems={filterProviderCatalogItems}
      onItemAction={show}
      onDialogError={setDialogError}
      topAlert={
        dialogError ? (
          <p
            role="alert"
            className="mt-2 rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
          >
            {t('providers.catalog.previewFailed', { reason: errorText(dialogError) })}
          </p>
        ) : undefined
      }
      renderRow={(item, { busy, onAction }) => {
        const current = installedById.get(item.id)
        const action = catalogRowAction(current, item.version, exactCatalogVersionSame)
        const group = item.source
        return (
          <div className="flex items-center gap-2.5 rounded-[9px] bg-sunk px-2.5 py-2">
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
                {action !== 'install' && (
                  <Badge tone="paper" size="xs">
                    {action === 'update'
                      ? t('providers.catalog.update')
                      : t('providers.catalog.installed')}
                  </Badge>
                )}
              </span>
              <PluginMeta author={item.author} homepage={item.homepage} />
              {item.description && (
                <span className="block truncate text-[11.5px] text-muted">{item.description}</span>
              )}
            </span>
            <Button
              size="sm"
              disabled={busy || action === 'installed'}
              aria-label={t('providers.catalog.details', { name: item.name })}
              onClick={action === 'installed' ? undefined : onAction}
            >
              {busy && <Spinner />}
              {action === 'install'
                ? t('providers.catalog.install')
                : action === 'update'
                  ? t('providers.catalog.updateAction')
                  : t('providers.catalog.installed')}
            </Button>
          </div>
        )
      }}
    />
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
