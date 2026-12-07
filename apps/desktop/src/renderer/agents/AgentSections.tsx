/** Agent 编辑器的左侧分区导航与各配置分区组件。 */
import { Ban, ChevronDown, ChevronRight, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { estimateTokens } from '@cairn/core'
import {
  AGENT_INSTRUCTIONS_MAX_CHARS,
  DELEGATION_MAX_CHILDREN_PER_TURN,
  DELEGATION_MAX_DEPTH,
  DELEGATION_MAX_PARALLEL,
  type AgentDraftFields,
  type AgentValidationIssue,
  type AgentValidationResult,
  type DelegationPolicy,
  type LocalizedText,
} from '@cairn/protocol'
import { inputClass, selectClass } from '../settings/Field.js'
import { useSessionStore } from '../store-context.js'
import { Button, cn, SegmentedControl, Switch } from '../ui/index.js'
import {
  AGENT_COLOR_NAMES,
  AGENT_COLOR_SWATCHES,
  AGENT_ICON_NAMES,
  AGENT_ICONS,
} from './AgentAvatar.js'
import {
  agentName,
  defaultDelegationPolicy,
  issuesAt,
  sectionChanged,
  sectionMarks,
  type AgentSection,
} from './model.js'

export type AgentEditorView = 'edit' | 'versions' | 'effective'

const CATEGORIES = ['read', 'write', 'execute', 'network'] as const
const MODES = ['read-only', 'ask', 'auto', 'full-access'] as const
const PRIMARY_SECTIONS: readonly AgentSection[] = ['basic', 'instructions', 'model', 'permissions']
const ADVANCED_SECTIONS: readonly AgentSection[] = [
  'capabilities',
  'limits',
  'context',
  'memory',
  'delegation',
]

export const updateAgentField = <K extends keyof AgentDraftFields>(
  fields: AgentDraftFields,
  key: K,
  value: AgentDraftFields[K],
): AgentDraftFields => ({ ...fields, [key]: value })

const withLocalized = (
  value: LocalizedText,
  language: 'zh-CN' | 'en-US',
  text: string,
): LocalizedText =>
  language === 'zh-CN' ? { ...value, 'zh-CN': text } : { ...value, 'en-US': text }

const toggleInList = (list: readonly string[], value: string): string[] =>
  list.includes(value) ? list.filter((item) => item !== value) : [...list, value]

export function Issues({
  list,
  tone,
}: {
  readonly list: readonly AgentValidationIssue[]
  readonly tone: 'error' | 'warn'
}) {
  const { t } = useTranslation('agents')
  if (list.length === 0) return null
  return (
    <ul
      className={
        tone === 'error'
          ? 'flex flex-col gap-1 text-note text-danger'
          : 'flex flex-col gap-1 text-note text-warn'
      }
    >
      {list.map((issue, index) => {
        const key = `issue.${issue.code}` as unknown as Parameters<typeof t>[0]
        return <li key={`${issue.code}-${index}`}>{t(key, issue.params ?? {})}</li>
      })}
    </ul>
  )
}

function SectionMarkDot({
  errors,
  warnings,
  changed,
}: {
  readonly errors: number
  readonly warnings: number
  readonly changed: boolean
}) {
  const { t } = useTranslation('agents')
  if (errors > 0) {
    return (
      <span
        aria-label={t('section.errors', { count: errors })}
        className="size-1.5 rounded-full bg-danger"
      />
    )
  }
  if (warnings > 0) {
    return (
      <span
        aria-label={t('section.warnings', { count: warnings })}
        className="size-1.5 rounded-full bg-warn"
      />
    )
  }
  if (changed) {
    return <span aria-label={t('section.pending')} className="size-1.5 rounded-full bg-accent" />
  }
  return null
}

export function SectionNav({
  section,
  onSelect,
  baseline,
  fields,
  validation,
  view,
  onView,
}: {
  readonly section: AgentSection
  readonly onSelect: (section: AgentSection) => void
  readonly baseline: AgentDraftFields
  readonly fields: AgentDraftFields
  readonly validation: AgentValidationResult | undefined
  readonly view: AgentEditorView
  readonly onView: (view: AgentEditorView) => void
}) {
  const { t } = useTranslation('agents')
  const marks = sectionMarks(validation)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const advancedVisible = advancedOpen || ADVANCED_SECTIONS.includes(section)
  const advancedErrors = ADVANCED_SECTIONS.reduce((sum, id) => sum + marks[id].errors, 0)
  const advancedWarnings = ADVANCED_SECTIONS.reduce((sum, id) => sum + marks[id].warnings, 0)
  const advancedChanged = ADVANCED_SECTIONS.some((id) => sectionChanged(baseline, fields, id))

  const sectionButton = (id: AgentSection) => {
    const current = view === 'edit' && id === section
    const changed = sectionChanged(baseline, fields, id)
    const mark = marks[id]
    return (
      <button
        key={id}
        type="button"
        aria-current={current ? 'page' : undefined}
        onClick={() => {
          onView('edit')
          onSelect(id)
        }}
        className={`flex h-8 items-center gap-2 rounded-item px-2.5 text-left text-ui transition-colors ${
          current ? 'bg-raise font-medium text-fg shadow-1' : 'text-fg2 hover:bg-hover'
        }`}
      >
        <span className="flex-1">{t(`section.${id}`)}</span>
        <SectionMarkDot errors={mark.errors} warnings={mark.warnings} changed={changed} />
      </button>
    )
  }

  return (
    <nav aria-label={t('page.title')} className="flex w-[176px] shrink-0 flex-col gap-0.5">
      {PRIMARY_SECTIONS.map(sectionButton)}
      <button
        type="button"
        aria-expanded={advancedVisible}
        onClick={() => setAdvancedOpen((value) => !value)}
        className="flex h-8 items-center gap-2 rounded-item px-2.5 text-left text-ui text-fg2 transition-colors hover:bg-hover hover:text-fg"
      >
        {advancedVisible ? (
          <ChevronDown className="size-3.5 text-muted" />
        ) : (
          <ChevronRight className="size-3.5 text-muted" />
        )}
        <span className="flex-1">{t('section.advanced')}</span>
        <SectionMarkDot
          errors={advancedErrors}
          warnings={advancedWarnings}
          changed={advancedChanged}
        />
      </button>
      {advancedVisible && (
        <div className="flex flex-col gap-0.5 border-l-[0.5px] border-hair pl-2">
          {ADVANCED_SECTIONS.map(sectionButton)}
        </div>
      )}
      <div className="my-1.5 h-px bg-hair" />
      <button
        type="button"
        aria-current={view === 'versions' ? 'page' : undefined}
        onClick={() => onView('versions')}
        className={`flex h-8 items-center rounded-item px-2.5 text-left text-ui ${
          view === 'versions' ? 'bg-raise font-medium text-fg shadow-1' : 'text-fg2 hover:bg-hover'
        }`}
      >
        {t('versions.title')}
      </button>
      <button
        type="button"
        aria-current={view === 'effective' ? 'page' : undefined}
        onClick={() => onView('effective')}
        className={`flex h-8 items-center rounded-item px-2.5 text-left text-ui ${
          view === 'effective' ? 'bg-raise font-medium text-fg shadow-1' : 'text-fg2 hover:bg-hover'
        }`}
      >
        {t('effective.title')}
      </button>
    </nav>
  )
}

export function BasicSection({
  fields,
  onChange,
  validation,
  currentLanguage,
  otherLanguage,
  showOtherLanguage,
  onToggleOtherLanguage,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
  readonly validation: AgentValidationResult | undefined
  readonly currentLanguage: 'zh-CN' | 'en-US'
  readonly otherLanguage: 'zh-CN' | 'en-US'
  readonly showOtherLanguage: boolean
  readonly onToggleOtherLanguage: () => void
}) {
  const { t } = useTranslation('agents')
  const joinedTags = (fields.tags ?? []).join(', ')
  const [tagDraft, setTagDraft] = useState(joinedTags)
  const [tagBase, setTagBase] = useState(joinedTags)
  // 外部更新（切换 Agent、导入）时同步；有未提交的编辑时不覆盖。
  if (tagBase !== joinedTags) {
    setTagBase(joinedTags)
    if (tagDraft === tagBase) setTagDraft(joinedTags)
  }
  const parseTags = (text: string) =>
    text
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '')
  const applyTags = (text: string) => {
    const tags = parseTags(text)
    const current = fields.tags ?? []
    const changed =
      tags.length !== current.length || tags.some((tag, index) => tag !== current[index])
    if (changed) {
      onChange(updateAgentField(fields, 'tags', tags.length > 0 ? tags : undefined))
    }
  }
  const commitTags = () => {
    const normalized = parseTags(tagDraft).join(', ')
    applyTags(tagDraft)
    setTagDraft(normalized)
    setTagBase(normalized)
  }
  const errorsAtBasic = [
    ...issuesAt(validation, 'name', 'errors'),
    ...issuesAt(validation, 'description', 'errors'),
  ]
  const otherLanguageAction = showOtherLanguage
    ? otherLanguage === 'en-US'
      ? t('basic.hideEnglish')
      : t('basic.hideChinese')
    : otherLanguage === 'en-US'
      ? t('basic.addEnglish')
      : t('basic.addChinese')

  return (
    <section className="flex flex-col gap-4">
      <label className="block">
        <span className="mb-1 block text-[13px] text-fg2">
          {currentLanguage === 'zh-CN' ? t('basic.nameZh') : t('basic.nameEn')}
        </span>
        <input
          id={`agent-name-${currentLanguage}`}
          className={inputClass}
          value={fields.name[currentLanguage] ?? ''}
          onChange={(e) =>
            onChange(
              updateAgentField(
                fields,
                'name',
                withLocalized(fields.name, currentLanguage, e.target.value),
              ),
            )
          }
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-[13px] text-fg2">
          {currentLanguage === 'zh-CN' ? t('basic.descriptionZh') : t('basic.descriptionEn')}
        </span>
        <input
          id={`agent-description-${currentLanguage}`}
          className={inputClass}
          value={fields.description[currentLanguage] ?? ''}
          onChange={(e) =>
            onChange(
              updateAgentField(
                fields,
                'description',
                withLocalized(fields.description, currentLanguage, e.target.value),
              ),
            )
          }
        />
      </label>
      <div className="flex flex-col items-start gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-1.5 text-muted"
          aria-expanded={showOtherLanguage}
          aria-controls={showOtherLanguage ? 'agent-other-language' : undefined}
          onClick={onToggleOtherLanguage}
        >
          {showOtherLanguage ? <ChevronDown /> : <Plus />}
          {otherLanguageAction}
        </Button>
        {showOtherLanguage && (
          <div id="agent-other-language" className="grid w-full gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">
                {otherLanguage === 'zh-CN' ? t('basic.nameZh') : t('basic.nameEn')}
              </span>
              <input
                id={`agent-name-${otherLanguage}`}
                className={inputClass}
                value={fields.name[otherLanguage] ?? ''}
                onChange={(e) =>
                  onChange(
                    updateAgentField(
                      fields,
                      'name',
                      withLocalized(fields.name, otherLanguage, e.target.value),
                    ),
                  )
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">
                {otherLanguage === 'zh-CN' ? t('basic.descriptionZh') : t('basic.descriptionEn')}
              </span>
              <input
                id={`agent-description-${otherLanguage}`}
                className={inputClass}
                value={fields.description[otherLanguage] ?? ''}
                onChange={(e) =>
                  onChange(
                    updateAgentField(
                      fields,
                      'description',
                      withLocalized(fields.description, otherLanguage, e.target.value),
                    ),
                  )
                }
              />
            </label>
          </div>
        )}
      </div>
      <p className="text-note text-muted">{t('basic.languageHint')}</p>
      <Issues list={errorsAtBasic} tone="error" />
      <div>
        <span className="mb-1.5 block text-[13px] text-fg2">{t('basic.icon')}</span>
        <div
          role="radiogroup"
          aria-label={t('basic.icon')}
          className="flex flex-wrap items-center gap-1.5"
        >
          {AGENT_ICON_NAMES.map((name) => {
            const Icon = AGENT_ICONS[name]
            return (
              <label
                key={name}
                className={cn(
                  'flex size-8 cursor-pointer items-center justify-center rounded-item bg-raise text-fg2 shadow-hair2 transition-[background-color,color,box-shadow] hover:bg-hover focus-within:shadow-[0_0_0_2px_var(--accent)]',
                  fields.icon === name &&
                    'bg-accent-soft text-accent shadow-[0_0_0_1.5px_var(--accent)]',
                )}
              >
                <input
                  type="radio"
                  name="agent-icon"
                  className="sr-only"
                  aria-label={t(`icon.${name}`)}
                  checked={fields.icon === name}
                  onChange={() => onChange(updateAgentField(fields, 'icon', name))}
                />
                <Icon className="size-4" />
              </label>
            )
          })}
          <label
            className={cn(
              'flex size-8 cursor-pointer items-center justify-center rounded-item text-faint transition-[background-color,color,box-shadow] hover:bg-hover hover:text-fg2 focus-within:shadow-[0_0_0_2px_var(--accent)]',
              fields.icon === undefined && 'bg-sunk text-fg2',
            )}
          >
            <input
              type="radio"
              name="agent-icon"
              className="sr-only"
              aria-label={t('icon.none')}
              checked={fields.icon === undefined}
              onChange={() => onChange(updateAgentField(fields, 'icon', undefined))}
            />
            <Ban className="size-4" />
          </label>
        </div>
      </div>
      <div>
        <span className="mb-1.5 block text-[13px] text-fg2">{t('basic.color')}</span>
        <div
          role="radiogroup"
          aria-label={t('basic.color')}
          className="flex flex-wrap items-center gap-2"
        >
          {AGENT_COLOR_NAMES.map((name) => (
            <label
              key={name}
              className={cn(
                'flex size-7 cursor-pointer items-center justify-center rounded-full transition-shadow hover:shadow-[0_0_0_2px_var(--hair2)] focus-within:shadow-[0_0_0_2px_var(--accent)]',
                fields.color === name && 'shadow-[0_0_0_2px_var(--accent)]',
              )}
            >
              <input
                type="radio"
                name="agent-color"
                className="sr-only"
                aria-label={t(`color.${name}`)}
                checked={fields.color === name}
                onChange={() => onChange(updateAgentField(fields, 'color', name))}
              />
              <span aria-hidden className={cn('size-5 rounded-full', AGENT_COLOR_SWATCHES[name])} />
            </label>
          ))}
          <label
            className={cn(
              'flex size-7 cursor-pointer items-center justify-center rounded-full text-faint transition-[background-color,color,box-shadow] hover:bg-hover hover:text-fg2 focus-within:shadow-[0_0_0_2px_var(--accent)]',
              fields.color === undefined && 'bg-sunk text-fg2',
            )}
          >
            <input
              type="radio"
              name="agent-color"
              className="sr-only"
              aria-label={t('color.none')}
              checked={fields.color === undefined}
              onChange={() => onChange(updateAgentField(fields, 'color', undefined))}
            />
            <Ban className="size-4" />
          </label>
        </div>
      </div>
      <label className="block">
        <span className="mb-1 block text-[13px] text-fg2">{t('basic.tags')}</span>
        <input
          className={inputClass}
          value={tagDraft}
          onChange={(e) => {
            setTagDraft(e.target.value)
            applyTags(e.target.value)
          }}
          onBlur={commitTags}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            commitTags()
            ;(event.target as HTMLInputElement).blur()
          }}
        />
        <span className="mt-1 block text-note text-muted">{t('basic.tagsHint')}</span>
      </label>
    </section>
  )
}

export function InstructionsSection({
  fields,
  onChange,
  validation,
  contextWindow,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
  readonly validation: AgentValidationResult | undefined
  readonly contextWindow: number
}) {
  const { t } = useTranslation('agents')
  const tokenCount = estimateTokens(fields.instructions)
  const percent = Math.min(100, Math.round((tokenCount / contextWindow) * 100))
  return (
    <section className="flex flex-col gap-2">
      <label className="block">
        <span className="mb-1 block text-[13px] text-fg2">{t('instructions.label')}</span>
        <textarea
          aria-label={t('instructions.label')}
          className={`${inputClass} h-auto min-h-[320px] resize-y py-2.5 font-mono text-[12.5px] leading-relaxed`}
          value={fields.instructions}
          onChange={(e) => onChange(updateAgentField(fields, 'instructions', e.target.value))}
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2 text-note text-muted">
        <span className="tabular">{t('instructions.tokens', { tokens: tokenCount, percent })}</span>
        <span className="tabular">
          {fields.instructions.length.toLocaleString()} /{' '}
          {AGENT_INSTRUCTIONS_MAX_CHARS.toLocaleString()}
        </span>
      </div>
      {percent >= 25 && <p className="text-note text-warn">{t('instructions.long')}</p>}
      <p className="text-note text-muted">{t('instructions.hint')}</p>
      <Issues list={issuesAt(validation, 'instructions', 'errors')} tone="error" />
    </section>
  )
}

export function ModelSection({
  fields,
  onChange,
  validation,
  models,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
  readonly validation: AgentValidationResult | undefined
  readonly models: readonly {
    readonly ref: { readonly providerId: string; readonly modelId: string }
    readonly label: string
  }[]
}) {
  const { t } = useTranslation('agents')
  const modelSelect = (
    label: string,
    model: { providerId: string; modelId: string } | undefined,
    onSelect: (ref: { providerId: string; modelId: string } | undefined) => void,
  ) => (
    <label className="block">
      <span className="mb-1 block text-[13px] text-fg2">{label}</span>
      <select
        aria-label={label}
        className={selectClass}
        value={model ? `${model.providerId}/${model.modelId}` : ''}
        onChange={(e) => {
          const value = e.target.value
          if (value === '') {
            onSelect(undefined)
            return
          }
          // 模型 ID 可以带 `/`（如 `deepseek-ai/DeepSeek-V3`）：按选项原值反查，不能 split('/')。
          const match = models.find(
            (item) => `${item.ref.providerId}/${item.ref.modelId}` === value,
          )
          if (match !== undefined) onSelect(match.ref)
        }}
      >
        <option value="">{t('model.none')}</option>
        {models.map((item) => (
          <option
            key={`${item.ref.providerId}/${item.ref.modelId}`}
            value={`${item.ref.providerId}/${item.ref.modelId}`}
          >
            {item.label}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <section className="flex flex-col gap-4">
      <div>
        <span className="mb-1 block text-[13px] text-fg2">{t('model.mode')}</span>
        <SegmentedControl
          label={t('model.mode')}
          value={fields.model.mode}
          onChange={(mode) =>
            onChange(updateAgentField(fields, 'model', { ...fields.model, mode }))
          }
          options={[
            { value: 'fixed', label: t('model.fixed') },
            { value: 'inherit', label: t('model.inherit') },
          ]}
        />
      </div>
      {fields.model.mode === 'fixed' &&
        modelSelect(t('model.primary'), fields.model.primary, (primaryModel) =>
          onChange(
            updateAgentField(fields, 'model', {
              ...fields.model,
              ...(primaryModel ? { primary: primaryModel } : {}),
            }),
          ),
        )}
      {modelSelect(t('model.auxiliary'), fields.model.auxiliary, (auxiliary) =>
        onChange(
          updateAgentField(fields, 'model', {
            ...fields.model,
            ...(auxiliary ? { auxiliary } : {}),
          }),
        ),
      )}
      <p className="text-note text-muted">{t('model.auxiliaryHint')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[13px] text-fg2">{t('model.temperature')}</span>
          <input
            type="number"
            step="0.1"
            min="0"
            max="2"
            className={inputClass}
            value={fields.model.params?.temperature ?? ''}
            onChange={(e) =>
              onChange(
                updateAgentField(fields, 'model', {
                  ...fields.model,
                  params: {
                    ...fields.model.params,
                    ...(e.target.value === '' ? {} : { temperature: Number(e.target.value) }),
                  },
                }),
              )
            }
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[13px] text-fg2">{t('model.maxOutput')}</span>
          <input
            type="number"
            min="1"
            className={inputClass}
            value={fields.model.params?.maxOutputTokens ?? ''}
            onChange={(e) =>
              onChange(
                updateAgentField(fields, 'model', {
                  ...fields.model,
                  params: {
                    ...fields.model.params,
                    ...(e.target.value === '' ? {} : { maxOutputTokens: Number(e.target.value) }),
                  },
                }),
              )
            }
          />
        </label>
      </div>
      <Issues list={issuesAt(validation, 'model', 'errors')} tone="error" />
      <Issues list={issuesAt(validation, 'model', 'warnings')} tone="warn" />
    </section>
  )
}

export function PermissionsSection({
  fields,
  onChange,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
}) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-3">
      {MODES.map((mode) => (
        <label
          key={mode}
          className={`flex cursor-pointer items-start gap-3 rounded-card px-3.5 py-3 shadow-[0_0_0_0.5px_var(--hair2)] ${
            fields.permissions === mode ? 'bg-accent-soft' : 'bg-raise'
          }`}
        >
          <input
            type="radio"
            name="agent-permissions"
            className="mt-1"
            checked={fields.permissions === mode}
            onChange={() => onChange(updateAgentField(fields, 'permissions', mode))}
          />
          <span>
            <span className="block text-ui font-medium text-fg">{t(`permissions.${mode}`)}</span>
            <span className="mt-0.5 block text-note text-muted">
              {t(`permissions.${mode}.hint`)}
            </span>
          </span>
        </label>
      ))}
    </section>
  )
}

export function LimitsSection({
  fields,
  onChange,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
}) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-3">
      <p className="text-note text-muted">{t('limits.intro')}</p>
      {(
        [
          ['maxStepsPerTurn', 'limits.steps', 1],
          ['maxTurnDurationMs', 'limits.duration', 60_000],
          ['maxTokensPerTurn', 'limits.tokens', 1],
          ['maxConsecutiveToolErrors', 'limits.toolErrors', 1],
        ] as const
      ).map(([key, label, scale]) => (
        <label key={key} className="block">
          <span className="mb-1 block text-[13px] text-fg2">{t(label)}</span>
          <input
            type="number"
            min="1"
            className={inputClass}
            value={fields.limits[key] === undefined ? '' : Math.round(fields.limits[key]! / scale)}
            onChange={(e) =>
              onChange(
                updateAgentField(fields, 'limits', {
                  ...fields.limits,
                  [key]: e.target.value === '' ? undefined : Number(e.target.value) * scale,
                }),
              )
            }
          />
        </label>
      ))}
    </section>
  )
}

export function ContextSection({
  fields,
  onChange,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
}) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <span className="text-[13px] text-fg2">{t('context.agentsMd')}</span>
        <Switch
          aria-label={t('context.agentsMd')}
          checked={fields.context.includeProjectInstructions}
          onCheckedChange={(on) =>
            onChange(
              updateAgentField(fields, 'context', {
                ...fields.context,
                includeProjectInstructions: on,
              }),
            )
          }
        />
      </div>
      <div>
        <span className="mb-1 block text-[13px] text-fg2">{t('context.compaction')}</span>
        <SegmentedControl
          label={t('context.compaction')}
          value={fields.context.compaction}
          onChange={(compaction) =>
            onChange(updateAgentField(fields, 'context', { ...fields.context, compaction }))
          }
          options={[
            { value: 'auto', label: t('context.auto') },
            { value: 'off', label: t('context.off') },
          ]}
        />
      </div>
      <label className="block">
        <span className="mb-1 block text-[13px] text-fg2">{t('context.reserve')}</span>
        <input
          type="number"
          min="1"
          className={inputClass}
          value={fields.context.reserveOutputTokens ?? ''}
          onChange={(e) =>
            onChange(
              updateAgentField(fields, 'context', {
                ...fields.context,
                ...(e.target.value === ''
                  ? { reserveOutputTokens: undefined }
                  : { reserveOutputTokens: Number(e.target.value) }),
              }),
            )
          }
        />
      </label>
    </section>
  )
}

export function MemorySection({ fields }: { readonly fields: AgentDraftFields }) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-3">
      <p className="text-note leading-relaxed text-muted">{t('memory.description')}</p>
      <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 text-note">
        <dt className="text-muted">{t('memory.scopes')}</dt>
        <dd className="text-fg">
          {fields.memory.scopes.length === 0
            ? t('memory.scopes.none')
            : fields.memory.scopes
                .map((scope) => t(`memory.scope.${scope}`))
                .join(t('memory.scopes.separator'))}
        </dd>
        <dt className="text-muted">{t('memory.write')}</dt>
        <dd className="text-fg">{t(`memory.write.${fields.memory.write}`)}</dd>
      </dl>
    </section>
  )
}

export function CapabilitiesSection({
  fields,
  onChange,
  validation,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
  readonly validation: AgentValidationResult | undefined
}) {
  const { t } = useTranslation('agents')
  const listSkills = useSessionStore((s) => s.listSkills)
  const listMcpServers = useSessionStore((s) => s.listMcpServers)
  const [skills, setSkills] = useState<readonly { name: string }[]>([])
  const [servers, setServers] = useState<readonly { serverId: string; name: string }[]>([])

  useEffect(() => {
    let cancelled = false
    void listSkills().then((list) => {
      if (!cancelled && list) setSkills(list.map((skill) => ({ name: skill.name })))
    })
    void listMcpServers().then((list) => {
      if (!cancelled && list)
        setServers(list.map((server) => ({ serverId: server.serverId, name: server.name })))
    })
    return () => {
      cancelled = true
    }
  }, [listSkills, listMcpServers])

  const allTools = fields.tools.allow.includes('*')
  const mcpSelectors = fields.tools.allow.filter((item) => item.startsWith('mcp:'))
  const allSkills = fields.skills.allow.includes('*')
  return (
    <section className="flex flex-col gap-6">
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[13px] font-medium text-fg">{t('capabilities.tools')}</span>
          <label className="flex items-center gap-2 text-note text-fg2">
            {t('capabilities.allTools')}
            <Switch
              aria-label={t('capabilities.allTools')}
              checked={allTools}
              onCheckedChange={(on) =>
                onChange(
                  updateAgentField(fields, 'tools', {
                    ...fields.tools,
                    allow: on ? ['*'] : [],
                  }),
                )
              }
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {CATEGORIES.map((category) => (
            <label
              key={category}
              className="flex items-center gap-2 rounded-item bg-raise px-3 py-2 text-ui text-fg2 shadow-hair2"
            >
              <input
                type="checkbox"
                checked={fields.tools.allow.includes(category)}
                disabled={allTools}
                onChange={() =>
                  onChange(
                    updateAgentField(fields, 'tools', {
                      ...fields.tools,
                      allow: toggleInList(fields.tools.allow, category),
                    }),
                  )
                }
              />
              {t(`capabilities.category.${category}`)}
            </label>
          ))}
        </div>
        <Issues list={issuesAt(validation, 'tools', 'errors')} tone="error" />
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[13px] font-medium text-fg">{t('capabilities.skills')}</span>
          <label className="flex items-center gap-2 text-note text-fg2">
            {t('capabilities.allSkills')}
            <Switch
              aria-label={t('capabilities.allSkills')}
              checked={allSkills}
              onCheckedChange={(on) =>
                onChange(
                  updateAgentField(fields, 'skills', {
                    ...fields.skills,
                    allow: on ? ['*'] : [],
                  }),
                )
              }
            />
          </label>
        </div>
        {skills.length === 0 ? (
          <p className="text-note text-muted">{t('capabilities.noSkills')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {skills.map((skill) => (
              <label key={skill.name} className="flex items-center gap-2 text-ui text-fg2">
                <input
                  type="checkbox"
                  checked={allSkills || fields.skills.allow.includes(skill.name)}
                  disabled={allSkills}
                  onChange={() =>
                    onChange(
                      updateAgentField(fields, 'skills', {
                        ...fields.skills,
                        allow: toggleInList(fields.skills.allow, skill.name),
                      }),
                    )
                  }
                />
                <code className="font-mono text-[12.5px]">{skill.name}</code>
              </label>
            ))}
          </div>
        )}
        <Issues list={issuesAt(validation, 'skills', 'errors')} tone="error" />
      </div>

      <div>
        <span className="mb-2 block text-[13px] font-medium text-fg">{t('capabilities.mcp')}</span>
        {servers.length === 0 ? (
          <p className="text-note text-muted">{t('capabilities.noMcp')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {servers.map((server) => {
              const selector = `mcp:${server.serverId}`
              return (
                <label key={server.serverId} className="flex items-center gap-2 text-ui text-fg2">
                  <input
                    type="checkbox"
                    checked={mcpSelectors.includes(selector)}
                    onChange={() =>
                      onChange(
                        updateAgentField(fields, 'tools', {
                          ...fields.tools,
                          allow: toggleInList(fields.tools.allow, selector),
                        }),
                      )
                    }
                  />
                  {server.name}
                </label>
              )
            })}
          </div>
        )}
        <p className="mt-1 text-note text-muted">{t('capabilities.mcpHint')}</p>
      </div>
    </section>
  )
}

/** 委派分区（M4-02）：开关、可委派的 Agent、深度 / 并发 / 预算与工作区方式。 */
export function DelegationSection({
  fields,
  currentId,
  onChange,
  validation,
}: {
  readonly fields: AgentDraftFields
  readonly currentId: string | undefined
  readonly onChange: (fields: AgentDraftFields) => void
  readonly validation: AgentValidationResult | undefined
}) {
  const { t, i18n } = useTranslation('agents')
  const agents = useSessionStore((s) => s.agents) ?? []
  const policy = fields.delegation ?? defaultDelegationPolicy()
  const change = (next: Partial<DelegationPolicy>) =>
    onChange(updateAgentField(fields, 'delegation', { ...policy, ...next }))
  const candidates = agents.filter(
    (agent) =>
      agent.agentId !== currentId &&
      !agent.archived &&
      agent.status === 'published' &&
      agent.version > 0,
  )
  const number = (value: string, current: number, min: number, max: number): number => {
    if (value === '') return current
    return Math.min(max, Math.max(min, Math.round(Number(value))))
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4 rounded-card bg-raise px-3.5 py-3 shadow-hair2">
        <span>
          <span className="block text-ui text-fg">{t('delegation.enabled')}</span>
          <span className="mt-0.5 block text-note text-muted">
            {policy.enabled ? t('delegation.enabledHint') : t('delegation.disabledHint')}
          </span>
        </span>
        <Switch
          aria-label={t('delegation.enabled')}
          checked={policy.enabled}
          onCheckedChange={(enabled) => change({ enabled })}
        />
      </div>

      {policy.enabled && (
        <>
          <div>
            <span className="mb-1 block text-[13px] font-medium text-fg">
              {t('delegation.allowed')}
            </span>
            {candidates.length === 0 ? (
              <p className="text-note text-muted">{t('delegation.noAgents')}</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {candidates.map((agent) => (
                  <label key={agent.agentId} className="flex items-center gap-2 text-ui text-fg2">
                    <input
                      type="checkbox"
                      checked={policy.allowedAgents.includes(agent.agentId)}
                      onChange={() =>
                        change({
                          allowedAgents: toggleInList(policy.allowedAgents, agent.agentId),
                        })
                      }
                    />
                    {agentName(agent, i18n.language)}
                  </label>
                ))}
              </div>
            )}
            <p className="mt-1 text-note text-muted">{t('delegation.allowedHint')}</p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('delegation.maxDepth')}</span>
              <input
                type="number"
                min="0"
                max={DELEGATION_MAX_DEPTH}
                className={inputClass}
                value={policy.maxDepth}
                onChange={(e) =>
                  change({
                    maxDepth: number(e.target.value, policy.maxDepth, 0, DELEGATION_MAX_DEPTH),
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('delegation.maxChildren')}</span>
              <input
                type="number"
                min="1"
                max={DELEGATION_MAX_CHILDREN_PER_TURN}
                className={inputClass}
                value={policy.maxChildrenPerTurn}
                onChange={(e) =>
                  change({
                    maxChildrenPerTurn: number(
                      e.target.value,
                      policy.maxChildrenPerTurn,
                      1,
                      DELEGATION_MAX_CHILDREN_PER_TURN,
                    ),
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('delegation.maxParallel')}</span>
              <input
                type="number"
                min="1"
                max={DELEGATION_MAX_PARALLEL}
                className={inputClass}
                value={policy.maxParallel}
                onChange={(e) =>
                  change({
                    maxParallel: number(
                      e.target.value,
                      policy.maxParallel,
                      1,
                      DELEGATION_MAX_PARALLEL,
                    ),
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('delegation.budgetShare')}</span>
              <input
                type="number"
                min="0"
                max="100"
                className={inputClass}
                value={Math.round(policy.childBudgetShare * 100)}
                onChange={(e) =>
                  change({
                    childBudgetShare:
                      number(e.target.value, Math.round(policy.childBudgetShare * 100), 0, 100) /
                      100,
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('delegation.workspace')}</span>
              <select
                aria-label={t('delegation.workspace')}
                className={selectClass}
                value={policy.defaultWorkspace}
                onChange={(e) =>
                  change({
                    defaultWorkspace: e.target.value as DelegationPolicy['defaultWorkspace'],
                  })
                }
              >
                {(['auto', 'shared', 'isolated'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(`delegation.workspace.${value}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('delegation.mergeReview')}</span>
              <select
                aria-label={t('delegation.mergeReview')}
                className={selectClass}
                value={policy.mergeReview}
                onChange={(e) =>
                  change({ mergeReview: e.target.value as DelegationPolicy['mergeReview'] })
                }
              >
                {(['user', 'parent-then-user'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(`delegation.mergeReview.${value}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Issues list={issuesAt(validation, 'delegation', 'errors')} tone="error" />
        </>
      )}
    </section>
  )
}
