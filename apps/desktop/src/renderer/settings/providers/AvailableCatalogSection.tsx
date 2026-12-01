/** 设置页「可添加」目录：分类筛选、三列格点、按类别分组、排除已配置的服务。 */
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { supportedKinds, type ProviderTemplate } from '@cairn/core'
import type { ProviderCategory, ProviderConfig, ProviderPluginInfo } from '@cairn/protocol'
import { Badge, cn, SearchInput } from '../../ui/index.js'
import { inputClass } from '../Field.js'
import {
  catalogGroups,
  CATEGORIES,
  displayBaseUrlOf,
  hostOf,
  templateIconSourceOf,
} from '../providers-model.js'
import { Logo, type EditorLaunch } from './shared.js'

const pickRowClass =
  'flex w-full items-center gap-2.5 rounded-[10px] bg-sunk px-2.5 py-2.5 text-left transition-colors hover:bg-hover'

function ServiceTile({
  template,
  locale,
  pluginName,
  onPick,
}: {
  readonly template: ProviderTemplate
  readonly locale: string
  readonly pluginName: string | undefined
  readonly onPick: () => void
}) {
  const { t } = useTranslation('settings')
  const host = hostOf(displayBaseUrlOf(template, locale))
  const multiKind = supportedKinds(template).length > 1
  return (
    <li>
      <button type="button" onClick={onPick} className={pickRowClass}>
        <Logo
          name={template.displayName}
          kind={template.kind}
          template={template.id}
          source={templateIconSourceOf(template)}
          size={28}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium text-fg">
            {template.displayName}
          </span>
          <span className="block truncate font-mono text-[11.5px] text-muted" title={host}>
            {host}
          </span>
        </span>
        {multiKind && (
          <Badge tone="paper" size="xs">
            {t('providers.add.multiProtocol')}
          </Badge>
        )}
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
  const { t, i18n } = useTranslation('settings')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<ProviderCategory | 'all'>('all')
  const availableCategories = new Set(
    catalogGroups(catalog, '', providers).map((group) => group.category),
  )
  const activeCategory = category !== 'all' && !availableCategories.has(category) ? 'all' : category
  const allGroups = catalogGroups(catalog, query, providers)
  const groups =
    activeCategory === 'all'
      ? allGroups
      : allGroups.filter((group) => group.category === activeCategory)
  const pluginNames = new Map(plugins.map((plugin) => [plugin.id, plugin.name]))
  const showFilters = availableCategories.size > 1
  return (
    <section aria-label={t('providers.section.available')} className="mt-8 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[13px] font-medium text-fg">{t('providers.section.available')}</h2>
        {showFilters && (
          <div
            role="tablist"
            aria-label={t('providers.category.filter')}
            className="flex flex-wrap items-center gap-1"
          >
            {(['all', ...CATEGORIES] as const).map((item) => {
              if (item !== 'all' && !availableCategories.has(item)) return null
              const selected = activeCategory === item
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setCategory(item)}
                  className={cn(
                    'h-7 rounded-item px-2.5 text-note transition-colors',
                    selected
                      ? 'bg-raise font-medium text-fg shadow-1'
                      : 'text-muted hover:bg-hover hover:text-fg',
                  )}
                >
                  {item === 'all' ? t('providers.category.all') : t(`providers.category.${item}`)}
                </button>
              )
            })}
          </div>
        )}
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
            {activeCategory === 'all' && (
              <h3 className="px-0.5 text-[11.5px] font-medium text-muted">
                {t(`providers.category.${group.category}`)}
              </h3>
            )}
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {group.templates.map((template) => (
                <ServiceTile
                  key={template.id}
                  template={template}
                  locale={i18n.language}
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
