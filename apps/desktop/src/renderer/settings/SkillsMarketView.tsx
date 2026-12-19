/** 技能市场视图（M11-06 从 SkillsSettings.tsx 拆出）。 */
import { Cloud, Download, ExternalLink, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { HubSkillCard } from '@cairn/protocol'
import { Button, SearchInput, Spinner } from '../ui/index.js'
import { inputClass, SettingsCard } from './Field.js'
import { SkillGlyph } from './SettingIcons.js'

export function SkillsMarketView({
  hubQuery,
  onHubQueryChange,
  onSearch,
  loading,
  failed,
  items,
  installingSlug,
  onInstall,
}: {
  readonly hubQuery: string
  readonly onHubQueryChange: (value: string) => void
  readonly onSearch: () => void
  readonly loading: boolean
  readonly failed: boolean
  readonly items: readonly HubSkillCard[] | undefined
  readonly installingSlug: string | undefined
  readonly onInstall: (card: HubSkillCard) => void
}) {
  const { t } = useTranslation('settings')
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void onSearch()
        }}
      >
        <SearchInput
          value={hubQuery}
          onValueChange={onHubQueryChange}
          label={t('skills.market.search')}
          placeholder={t('skills.market.searchPlaceholder')}
          inputClassName={inputClass}
        />
        <Button type="submit" disabled={loading}>
          {loading ? <Spinner /> : <Search />}
          {t('skills.market.searchAction')}
        </Button>
      </form>
      <div className="flex items-center gap-2 text-note text-muted">
        <Cloud className="size-3.5" />
        <span>{t('skills.market.hint')}</span>
      </div>
      {failed && (
        <SettingsCard className="items-start">
          <p role="alert" className="text-ui text-danger">
            {t('skills.market.failed')}
          </p>
        </SettingsCard>
      )}
      {items !== undefined && items.length === 0 && !loading && (
        <SettingsCard className="items-start">
          <p className="text-ui text-muted">{t('skills.market.empty')}</p>
        </SettingsCard>
      )}
      {items !== undefined && items.length > 0 && (
        <ul
          aria-label={t('skills.market.list')}
          className="grid grid-cols-1 gap-2 min-[1120px]:grid-cols-2"
        >
          {items.map((card) => (
            <li key={card.slug}>
              <SettingsCard className="h-full gap-3">
                <div className="flex items-start gap-3">
                  <span
                    aria-hidden
                    className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-item bg-sunk text-fg2"
                  >
                    <SkillGlyph className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-ui font-medium text-fg">{card.displayName}</p>
                    <p className="truncate text-caption text-faint">
                      {card.ownerHandle ? `@${card.ownerHandle}` : 'ClawHub'}
                      {card.version ? ` · v${card.version}` : ''}
                    </p>
                  </div>
                </div>
                <p className="line-clamp-2 min-h-9 text-note leading-relaxed text-muted">
                  {card.summary || t('skills.market.noSummary')}
                </p>
                <div className="mt-auto flex items-center gap-2">
                  <span className="tabular text-caption text-faint">
                    {t('skills.market.downloads', { count: card.downloads })}
                  </span>
                  <span className="flex-1" />
                  {card.webUrl && (
                    <a
                      href={card.webUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex size-8 items-center justify-center rounded-item text-muted transition-colors hover:bg-hover hover:text-fg"
                      aria-label={t('skills.market.open', { name: card.displayName })}
                    >
                      <ExternalLink className="size-3.5" />
                    </a>
                  )}
                  <Button
                    size="sm"
                    disabled={!card.downloadUrl || installingSlug !== undefined}
                    onClick={() => void onInstall(card)}
                  >
                    {installingSlug === card.slug ? <Spinner /> : <Download />}
                    {installingSlug === card.slug
                      ? t('skills.market.installing')
                      : t('skills.market.install')}
                  </Button>
                </div>
              </SettingsCard>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
