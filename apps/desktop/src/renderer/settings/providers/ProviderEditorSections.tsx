/** 供应商编辑弹窗的模型列表与高级兼容分区（M11-06 从 ProviderEditor.tsx 拆出）。 */
import { ChevronRight, Plus, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ErrorInfo, ModelCompat, RemoteModel } from '@cairn/protocol'
import { Button, cn, SearchInput, Spinner } from '../../ui/index.js'
import { inputClass, selectClass } from '../Field.js'
import type { DraftProblems, ModelRow, ProviderDraft } from '../providers-model.js'
import { ModelCard } from './ModelEditDialog.js'
import { CompatOptions, ManualModel } from './ProviderEditorParts.js'
import { Labeled, useErrorText } from './shared.js'

export function ProviderModelSection({
  fetching,
  autoFetch,
  fetchFailure,
  template,
  rows,
  filteredRows,
  search,
  onSearchChange,
  enabledCount,
  defaultModelName,
  valid,
  onFetch,
  canEnableFiltered,
  canDisableFiltered,
  onEnableFiltered,
  onDisableFiltered,
  modelFilter,
  onModelFilterChange,
  onToggleRow,
  onSetDefault,
  onEditRow,
  defaultModelId,
  manual,
  onManualChange,
  onAddModels,
}: {
  readonly fetching: boolean
  readonly autoFetch: boolean
  readonly fetchFailure: ErrorInfo | undefined
  readonly template:
    | {
        readonly modelDefaults?: { readonly contextWindow: number }
        readonly requiresKey?: boolean
      }
    | undefined
  readonly rows: readonly ModelRow[]
  readonly filteredRows: readonly ModelRow[]
  readonly search: string
  readonly onSearchChange: (value: string) => void
  readonly enabledCount: number
  readonly defaultModelName: string | undefined
  readonly valid: boolean
  readonly onFetch: () => void
  readonly canEnableFiltered: boolean
  readonly canDisableFiltered: boolean
  readonly onEnableFiltered: () => void
  readonly onDisableFiltered: () => void
  readonly modelFilter: 'all' | 'enabled'
  readonly onModelFilterChange: (filter: 'all' | 'enabled') => void
  readonly onToggleRow: (row: ModelRow, enabled: boolean) => void
  readonly onSetDefault: (row: ModelRow) => void
  readonly onEditRow: (row: ModelRow) => void
  readonly defaultModelId: string | undefined
  readonly manual: boolean
  readonly onManualChange: (manual: boolean) => void
  readonly onAddModels: (models: readonly RemoteModel[]) => void
}) {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  return (
    <section aria-label={t('providers.field.models')} className="mt-6 flex flex-col">
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h3 className="text-ui font-medium text-fg">{t('providers.section.models')}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-note text-muted tabular">
            <span>
              {search.trim() !== ''
                ? t('providers.model.matched', { count: filteredRows.length })
                : t('providers.model.enabledCount', {
                    enabled: enabledCount,
                    total: rows.length,
                  })}
            </span>
            {defaultModelName !== undefined && (
              <span>{t('providers.card.defaultModel', { model: defaultModelName })}</span>
            )}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-8"
          disabled={!valid || fetching}
          onClick={() => void onFetch()}
        >
          {fetching ? <Spinner /> : <RefreshCw />}
          {t('providers.fetch.button')}
        </Button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <SearchInput
          className="min-w-[12rem] flex-1"
          value={search}
          onValueChange={onSearchChange}
          label={t('providers.model.search')}
          placeholder={t('providers.model.search')}
          autoComplete="off"
          spellCheck={false}
          inputClassName={cn(inputClass, 'h-8 text-note')}
        />
        {rows.length > 0 && (
          <div
            role="tablist"
            aria-label={t('providers.model.filter')}
            className="flex items-center gap-1"
          >
            {(['all', 'enabled'] as const).map((mode) => {
              const selected = modelFilter === mode
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onModelFilterChange(mode)}
                  className={cn(
                    'h-8 rounded-item px-2.5 text-note tabular transition-colors',
                    selected
                      ? 'bg-paper font-medium text-fg shadow-field'
                      : 'text-muted hover:bg-hover hover:text-fg',
                  )}
                >
                  {mode === 'all'
                    ? t('providers.model.filterAll', { count: rows.length })
                    : t('providers.model.filterEnabled', { count: enabledCount })}
                </button>
              )
            })}
          </div>
        )}
        {filteredRows.length > 1 && canEnableFiltered && (
          <Button variant="ghost" size="sm" className="h-8" onClick={onEnableFiltered}>
            {t('providers.model.enableAll')}
          </Button>
        )}
        {filteredRows.length > 1 && canDisableFiltered && (
          <Button variant="ghost" size="sm" className="h-8" onClick={onDisableFiltered}>
            {t('providers.model.disableAll')}
          </Button>
        )}
      </div>

      {fetchFailure !== undefined && (
        <p
          role="alert"
          className="mt-2 rounded-item bg-danger-soft px-3 py-1.5 text-note text-danger"
        >
          {t('providers.fetch.failed', { reason: errorText(fetchFailure) })}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="mt-3 flex items-center justify-center gap-2 rounded-paper bg-sunk/70 px-4 py-10 text-center text-note text-muted">
          {fetching ? (
            <>
              <Spinner />
              {t('providers.model.loading')}
            </>
          ) : autoFetch && fetchFailure === undefined ? (
            template?.requiresKey === false ? (
              t('providers.model.emptyLocal')
            ) : (
              t('providers.model.emptyAuto')
            )
          ) : (
            t('providers.model.empty')
          )}
        </p>
      ) : filteredRows.length === 0 ? (
        <p className="mt-3 rounded-paper bg-sunk/70 px-4 py-10 text-center text-note text-muted">
          {t('providers.model.noMatch')}
        </p>
      ) : (
        <ul className="mt-3 grid max-h-[min(48vh,420px)] grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
          {filteredRows.map((row) => {
            const configured = row.profile !== undefined
            const enabled = configured && row.profile?.enabled !== false
            const isDefault = row.id === defaultModelId
            return (
              <ModelCard
                key={row.id}
                row={row}
                enabled={enabled}
                isDefault={isDefault}
                onToggle={(next) => onToggleRow(row, next)}
                onSetDefault={() => onSetDefault(row)}
                onEdit={() => onEditRow(row)}
              />
            )
          })}
        </ul>
      )}

      <div className="mt-2.5">
        {manual ? (
          <ManualModel
            defaultContext={(template?.modelDefaults ?? { contextWindow: 128_000 }).contextWindow}
            onAdd={(m) => onAddModels([m])}
          />
        ) : (
          <button
            type="button"
            onClick={() => onManualChange(true)}
            className="inline-flex items-center gap-1 text-note text-muted transition-colors hover:text-fg"
          >
            <Plus className="size-3" />
            {t('providers.manual.button')}
          </button>
        )}
      </div>
    </section>
  )
}

export function ProviderAdvancedSection({
  advanced,
  onAdvancedChange,
  keyOnly,
  showRelayFields,
  identityFields,
  draft,
  templates,
  template,
  onApplyCompatPreset,
  onCompatChange,
}: {
  readonly advanced: boolean
  readonly onAdvancedChange: (update: (advanced: boolean) => boolean) => void
  readonly keyOnly: boolean
  readonly showRelayFields: boolean
  readonly identityFields: React.ReactNode
  readonly draft: ProviderDraft
  readonly templates: readonly { readonly id: string; readonly displayName: string }[]
  readonly template: { readonly id: string } | undefined
  readonly onApplyCompatPreset: (templateId: string | undefined) => void
  readonly onCompatChange: (compat: ModelCompat) => void
}) {
  const { t } = useTranslation('settings')
  return (
    <div className="mt-6 border-t-hairline border-hair pt-4">
      <button
        type="button"
        aria-expanded={advanced}
        onClick={() => onAdvancedChange((v) => !v)}
        className="flex items-center gap-2 text-ui text-muted hover:text-fg [&_svg]:size-3.5"
      >
        <ChevronRight className={cn('transition-transform', advanced && 'rotate-90')} />
        {t('providers.advanced.title')}
      </button>
      {advanced && (
        <div className="mt-3 flex flex-col gap-3">
          {keyOnly && !showRelayFields && identityFields}
          {draft.kind === 'openai' ? (
            <div className="flex flex-col gap-3">
              <Labeled
                label={t('providers.compat.preset')}
                hint={t('providers.compat.presetHint')}
                className="max-w-72"
              >
                <select
                  aria-label={t('providers.compat.preset')}
                  className={selectClass}
                  value={template ? template.id : ''}
                  onChange={(e) => onApplyCompatPreset(e.target.value || undefined)}
                >
                  <option value="">{t('providers.compat.auto')}</option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.displayName}
                    </option>
                  ))}
                </select>
              </Labeled>
              <CompatOptions compat={draft.compat} onChange={onCompatChange} />
            </div>
          ) : (
            !keyOnly && <p className="text-note text-muted">{t('providers.advanced.none')}</p>
          )}
        </div>
      )}
    </div>
  )
}

export function ProviderIdentityFields({
  nameId,
  urlId,
  draft,
  problems,
  onChange,
}: {
  readonly nameId: string
  readonly urlId: string
  readonly draft: ProviderDraft
  readonly problems: DraftProblems
  readonly onChange: (patch: Partial<ProviderDraft>) => void
}) {
  const { t } = useTranslation('settings')
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Labeled label={t('providers.field.name')} labelFor={nameId}>
        <input
          id={nameId}
          className={inputClass}
          value={draft.displayName}
          aria-invalid={problems.displayName ? true : undefined}
          onChange={(e) => onChange({ displayName: e.target.value })}
        />
      </Labeled>
      <Labeled
        label={t('providers.field.baseUrl')}
        labelFor={urlId}
        hint={
          problems.baseUrl && draft.baseUrl.trim() !== '' ? (
            <span className="text-danger">{t('providers.baseUrl.invalid')}</span>
          ) : (
            t(`providers.baseUrl.hint.${draft.kind}`)
          )
        }
      >
        <input
          id={urlId}
          className={cn(inputClass, 'font-mono text-ui')}
          value={draft.baseUrl}
          spellCheck={false}
          placeholder={t('providers.baseUrl.placeholder')}
          aria-invalid={problems.baseUrl && draft.baseUrl.trim() !== '' ? true : undefined}
          onChange={(e) => onChange({ baseUrl: e.target.value, catalog: undefined })}
        />
      </Labeled>
    </div>
  )
}
