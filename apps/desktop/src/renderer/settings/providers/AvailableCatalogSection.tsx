/** 设置页「可添加」目录：三列格点、按类别分组、排除已配置的服务。 */
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProviderTemplate } from '@cairn/core'
import type { ProviderConfig, ProviderPluginInfo } from '@cairn/protocol'
import { Badge, cn, SearchInput } from '../../ui/index.js'
import { inputClass } from '../Field.js'
import { catalogGroups, hostOf, iconSourceOf } from '../providers-model.js'
import { Logo, type EditorLaunch } from './shared.js'

const pickRowClass =
  'flex w-full items-center gap-2.5 rounded-[10px] bg-sunk px-2.5 py-2.5 text-left transition-colors hover:bg-hover'

function ServiceTile({
  template,
  pluginName,
  onPick,
}: {
  readonly template: ProviderTemplate
  readonly pluginName: string | undefined
  readonly onPick: () => void
}) {
  const { t } = useTranslation('settings')
  return (
    <li>
      <button type="button" onClick={onPick} className={pickRowClass}>
        <Logo
          name={template.displayName}
          kind={template.kind}
          template={template.id}
          source={iconSourceOf(template)}
          size={28}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium text-fg">
            {template.displayName}
          </span>
          <span className="block truncate font-mono text-[11.5px] text-muted">
            {hostOf(template.baseUrl)}
          </span>
        </span>
        {pluginName !== undefined && (
          <Badge tone="paper" size="xs">
            {t('providers.add.pluginTag')}
          </Badge>
        )}
        {!template.requiresKey && (
          <Badge tone="paper" size="xs">
            {t('providers.add.noKeyTag')}
          </Badge>
        )}
        <ChevronRight className="size-4 shrink-0 text-faint" />
      </button>
    </li>
  )
}

export function AvailableCatalogSection({
  catalog,
  plugins,
  providers,
  onPick,
}: {
  readonly catalog: readonly ProviderTemplate[]
  readonly plugins: readonly ProviderPluginInfo[]
  readonly providers: readonly ProviderConfig[]
  readonly onPick: (choice: EditorLaunch) => void
}) {
  const { t } = useTranslation('settings')
  const [query, setQuery] = useState('')
  const groups = catalogGroups(catalog, query, providers)
  const pluginNames = new Map(plugins.map((plugin) => [plugin.id, plugin.name]))
  return (
    <section aria-label={t('providers.section.available')} className="mt-8 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[13px] font-medium text-fg">{t('providers.section.available')}</h2>
        <span className="flex-1" />
        <SearchInput
          className="w-full max-w-[220px] min-w-[12rem]"
          value={query}
          onValueChange={setQuery}
          label={t('providers.add.search')}
          placeholder={t('providers.add.search')}
          autoComplete="off"
          spellCheck={false}
          inputClassName={cn(inputClass, 'h-8 text-[12.5px]')}
        />
      </div>
      <div role="group" aria-label={t('providers.add.serviceList')} className="flex flex-col gap-4">
        {groups.map((group) => (
          <div key={group.category} className="flex flex-col gap-1.5">
            <h3 className="px-0.5 text-[11.5px] font-medium text-muted">
              {t(`providers.category.${group.category}`)}
            </h3>
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {group.templates.map((template) => (
                <ServiceTile
                  key={template.id}
                  template={template}
                  pluginName={
                    template.pluginId !== undefined
                      ? (pluginNames.get(template.pluginId) ?? template.pluginId)
                      : undefined
                  }
                  onPick={() =>
                    onPick({
                      kind: template.kind,
                      template: template.id,
                    })
                  }
                />
              ))}
            </ul>
          </div>
        ))}
        {groups.length === 0 && (
          <p className="px-0.5 py-2 text-note text-muted">
            {query.trim() !== '' ? t('providers.add.noMatch') : t('providers.available.allAdded')}
          </p>
        )}
      </div>
    </section>
  )
}
