/**
 * 供应商插件（ADR-0050）：展示已安装的插件以及无法加载的文件。
 */
import { ExternalLink, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PluginOrigin } from '@cairn/protocol'
import { useSessionStore } from '../../store-context.js'
import { Badge } from '../../ui/index.js'
import { hostOf, pluginIconSourceOf } from '../providers-model.js'
import { PluginGlyph, useErrorText } from './shared.js'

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

/** 实际来源的标记：官方只给从官方渠道安装、声明为官方且未改动的插件，不取自插件内容。 */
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

export function ProviderPlugins() {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const list = useSessionStore((s) => s.providerPlugins)
  const plugins = list?.plugins ?? []
  const skipped = list?.skipped ?? []

  return (
    <section aria-label={t('providers.plugins.title')} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1 px-1">
        <h3 className="text-[11.5px] font-medium text-muted">{t('providers.plugins.title')}</h3>
      </div>
      <p className="px-1 text-note leading-relaxed text-muted">{t('providers.plugins.hint')}</p>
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
    </section>
  )
}
