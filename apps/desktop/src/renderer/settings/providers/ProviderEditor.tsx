/** 供应商编辑弹窗：接入配置、连接测试、模型列表管理与高级兼容参数。 */
import { Check, ChevronRight, ExternalLink, Plus, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  findTemplateIn,
  keysUrlFor,
  regionOf,
  suggestedModelIds,
  type ProviderTemplate,
} from '@cairn/core'
import {
  MIN_CONTEXT_WINDOW,
  type ErrorInfo,
  type ModelCompat,
  type ModelProfile,
  type ProviderConfig,
  type ProviderKind,
  type RemoteModel,
  type ThinkingFormat,
} from '@cairn/protocol'
import { useSessionStore } from '../../store-context.js'
import {
  Button,
  cn,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  SearchInput,
  SegmentedControl,
  Spinner,
} from '../../ui/index.js'
import { inputClass, selectClass } from '../Field.js'
import {
  baseUrlForKind,
  configOf,
  credentialRefFor,
  defaultProviderIdForKind,
  draftOf,
  enabledModelIdsOf,
  LOCAL_AUTO_ENABLE_LIMIT,
  modelRowsOf,
  problemsOf,
  profileFrom,
  providerIconSourceOf,
  slugId,
  sourceOf,
  supportedKinds,
  templateIconSourceOf,
  templatesOf,
  testTargetOf,
  uniqueProviderId,
  type ModelRow,
  type ProviderDraft,
} from '../providers-model.js'
import { ModelCard, ModelEditDialog } from './ModelEditDialog.js'
import {
  DeleteProviderButton,
  failuresOf,
  Labeled,
  Logo,
  useErrorText,
  type KeyStatus,
  type TestOutcome,
  type TestSummary,
} from './shared.js'

const KINDS: readonly ProviderKind[] = ['anthropic', 'openai', 'gemini']
const MAX_TOKENS_FIELDS = ['max_tokens', 'max_completion_tokens'] as const
const THINKING_FORMATS: readonly ThinkingFormat[] = [
  'openai',
  'deepseek',
  'qwen',
  'openrouter',
  'zai',
]

/** 不可用的具体原因对应的文案 key（M6-04）；未知原因回退到通用说明。 */
function unavailableHintKey(reason: KeyStatus['reason']): string {
  switch (reason) {
    case 'insecure-linux-backend':
    case 'unknown-linux-backend':
    case 'system-encryption-unavailable':
      return `providers.key.unavailable.${reason}`
    default:
      return 'providers.key.unavailable'
  }
}

function KeysLink({ href }: { readonly href: string }) {
  const { t } = useTranslation('settings')
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-note text-muted transition-colors hover:text-fg [&_svg]:size-3"
    >
      {t('providers.key.getKey')}
      <ExternalLink />
    </a>
  )
}

function KeyField({
  status,
  secret,
  optional = false,
  keysUrl,
  autoFocus = false,
  onSecret,
}: {
  readonly status: KeyStatus | undefined
  readonly secret: string | undefined
  /** 本机服务通常不需要 Key。 */
  readonly optional?: boolean
  readonly keysUrl?: string | undefined
  readonly autoFocus?: boolean
  readonly onSecret: (secret: string | undefined) => void
}) {
  const { t } = useTranslation('settings')
  const id = useId()
  const unavailable = status?.available === false
  const action = keysUrl ? <KeysLink href={keysUrl} /> : undefined
  if (status?.configured && secret === undefined) {
    return (
      <Labeled label={t('providers.field.key')} action={action}>
        <div className={cn(inputClass, 'flex items-center gap-2 pr-1 font-mono text-[13px]')}>
          <span className="flex-1 truncate">
            {status.last4 ? t('providers.key.masked', { last4: status.last4 }) : '••••••••'}
          </span>
          <span className="font-sans text-note whitespace-nowrap text-muted">
            {t('providers.key.saved')}
          </span>
          <Button variant="ghost" size="sm" className="h-[26px]" onClick={() => onSecret('')}>
            {t('providers.key.replace')}
          </Button>
        </div>
      </Labeled>
    )
  }
  return (
    <Labeled
      label={t('providers.field.key')}
      labelFor={id}
      action={action}
      hint={
        unavailable
          ? t(unavailableHintKey(status?.reason))
          : optional
            ? t('providers.key.optionalHint')
            : t('providers.key.hint')
      }
    >
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          disabled={unavailable}
          data-autofocus={autoFocus || undefined}
          value={secret ?? ''}
          placeholder={
            optional ? t('providers.key.optionalPlaceholder') : t('providers.key.placeholder')
          }
          onChange={(e) => onSecret(e.target.value)}
          className={cn(inputClass, 'font-mono text-[13px]')}
        />
        {status?.configured && (
          <Button variant="ghost" size="sm" onClick={() => onSecret(undefined)}>
            {t('providers.key.keep')}
          </Button>
        )}
      </div>
    </Labeled>
  )
}

/** 测试全部已启用的模型：每个模型各发一次请求，先确认。 */
function TestAllButton({
  count,
  disabled,
  onConfirm,
}: {
  readonly count: number
  readonly disabled: boolean
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  return (
    <ConfirmDialog
      trigger={
        <Button variant="ghost" size="sm" disabled={disabled}>
          {t('providers.test.all', { count })}
        </Button>
      }
      icon={<TriangleAlert />}
      title={t('providers.test.allTitle', { count })}
      description={t('providers.test.allDescription')}
      cancelLabel={tc('action.cancel')}
      confirmLabel={t('providers.test.allConfirm')}
      closeOnConfirm
      onConfirm={onConfirm}
    />
  )
}

function TestBar({
  outcomes,
  testing,
  progress,
  disabled,
  enabledCount,
  onTest,
  onTestAll,
}: {
  readonly outcomes: TestSummary | undefined
  readonly testing: boolean
  readonly progress: { readonly done: number; readonly total: number } | undefined
  readonly disabled: boolean
  readonly enabledCount: number
  readonly onTest: () => void
  readonly onTestAll: () => void
}) {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const failures = failuresOf(outcomes)
  const latencyMs = (outcomes ?? []).reduce(
    (slowest, outcome) => Math.max(slowest, outcome.result.latencyMs ?? 0),
    0,
  )
  const total = outcomes?.length ?? 0
  const idle = outcomes === undefined || testing
  return (
    <div
      role="status"
      className={cn(
        'flex items-center gap-2.5 text-[13px] text-fg2',
        idle
          ? 'px-0 py-0'
          : cn(
              'rounded-[9px] px-2.5 py-2',
              failures.length === 0 ? 'bg-ok-soft' : 'bg-danger-soft',
            ),
      )}
    >
      {testing ? (
        <>
          <Spinner />
          <span>
            {t('providers.test.running', {
              done: progress?.done ?? 0,
              total: progress?.total ?? 0,
            })}
          </span>
        </>
      ) : outcomes === undefined ? (
        <span className="text-muted">{t('providers.test.idle')}</span>
      ) : failures.length === 0 ? (
        <>
          <Check className="size-3.5 text-ok" strokeWidth={2.2} />
          <span className="min-w-0">
            <b className="font-medium text-ok">
              {total === 1 ? t('providers.test.okOne') : t('providers.test.ok', { count: total })}
            </b>
            {' · '}
            {total === 1
              ? t('providers.test.okModel', { name: outcomes[0]!.modelId, ms: latencyMs })
              : t('providers.test.latency', { ms: latencyMs })}
          </span>
        </>
      ) : (
        <>
          <TriangleAlert className="size-3.5 shrink-0 text-danger" />
          <span className="min-w-0">
            <b className="font-medium text-danger">
              {total === 1
                ? t('providers.test.failedOne')
                : t('providers.test.failed', { failed: failures.length, total })}
            </b>
            {' · '}
            {t('providers.test.failedModel', {
              name: failures[0]!.modelId,
              reason: errorText(failures[0]!.error),
            })}
            {failures.length > 1 && ` ${t('providers.test.more', { count: failures.length - 1 })}`}
          </span>
        </>
      )}
      <span className="flex-1" />
      {enabledCount > 1 && (
        <TestAllButton count={enabledCount} disabled={disabled || testing} onConfirm={onTestAll} />
      )}
      <Button variant="ghost" size="sm" disabled={disabled || testing} onClick={onTest}>
        {outcomes === undefined ? t('providers.test.run') : t('providers.test.again')}
      </Button>
    </div>
  )
}

function ManualModel({
  onAdd,
  defaultContext,
}: {
  readonly onAdd: (model: RemoteModel) => void
  readonly defaultContext: number
}) {
  const { t } = useTranslation('settings')
  const [id, setId] = useState('')
  const [context, setContext] = useState(String(defaultContext))
  const contextValue = Number(context)
  const valid =
    id.trim() !== '' && Number.isInteger(contextValue) && contextValue >= MIN_CONTEXT_WINDOW
  return (
    <div className="flex items-center gap-2">
      <input
        aria-label={t('providers.manual.id')}
        placeholder={t('providers.manual.id')}
        value={id}
        spellCheck={false}
        onChange={(e) => setId(e.target.value)}
        className={cn(inputClass, 'h-8 flex-1 font-mono text-[12.5px]')}
      />
      <input
        aria-label={t('providers.manual.context')}
        inputMode="numeric"
        value={context}
        onChange={(e) => setContext(e.target.value.replace(/[^\d]/g, ''))}
        className={cn(inputClass, 'h-8 w-24 font-mono text-[12.5px]')}
      />
      <Button
        size="sm"
        disabled={!valid}
        onClick={() => {
          onAdd({ id: id.trim(), contextWindow: contextValue })
          setId('')
        }}
      >
        {t('providers.manual.add')}
      </Button>
    </div>
  )
}

function CompatOptions({
  compat,
  onChange,
}: {
  readonly compat: ModelCompat | undefined
  readonly onChange: (compat: ModelCompat) => void
}) {
  const { t } = useTranslation('settings')
  const set = <K extends keyof ModelCompat>(key: K, value: ModelCompat[K] | undefined) => {
    const next: Record<string, unknown> = { ...compat }
    if (value === undefined) delete next[key]
    else next[key] = value
    onChange(next as ModelCompat)
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Labeled label={t('providers.compat.thinkingFormat')}>
        <select
          aria-label={t('providers.compat.thinkingFormat')}
          className={cn(selectClass, 'h-8 text-[13px]')}
          value={compat?.thinkingFormat ?? ''}
          onChange={(e) =>
            set('thinkingFormat', (e.target.value || undefined) as ThinkingFormat | undefined)
          }
        >
          <option value="">{t('providers.compat.auto')}</option>
          {THINKING_FORMATS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </Labeled>
      <Labeled label={t('providers.compat.maxTokensField')}>
        <select
          aria-label={t('providers.compat.maxTokensField')}
          className={cn(selectClass, 'h-8 text-[13px]')}
          value={compat?.maxTokensField ?? ''}
          onChange={(e) =>
            set('maxTokensField', (e.target.value || undefined) as ModelCompat['maxTokensField'])
          }
        >
          <option value="">{t('providers.compat.auto')}</option>
          {MAX_TOKENS_FIELDS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </Labeled>
      {(
        [
          'requiresReasoningContentOnAssistantMessages',
          'supportsDeveloperRole',
          'supportsUsageInStreaming',
        ] as const
      ).map((key) => (
        <Labeled key={key} label={t(`providers.compat.${key}`)}>
          <SegmentedControl
            label={t(`providers.compat.${key}`)}
            value={compat?.[key] === undefined ? 'auto' : compat[key] ? 'yes' : 'no'}
            options={[
              { value: 'auto', label: t('providers.compat.auto') },
              { value: 'yes', label: t('providers.compat.yes') },
              { value: 'no', label: t('providers.compat.no') },
            ]}
            onChange={(v) => set(key, v === 'auto' ? undefined : v === 'yes')}
          />
        </Labeled>
      ))}
    </div>
  )
}

export function ProviderEditor({
  saved,
  initialDraft,
  providers,
  catalog,
  keyStatus,
  result,
  reuseCredentialRef,
  onResult,
  onSaved,
  onCancel,
}: {
  readonly saved: ProviderConfig | undefined
  readonly initialDraft: ProviderDraft
  readonly providers: readonly ProviderConfig[]
  /** 内置加插件的目录：用于查找模板（默认能力、建议模型、接入点）。 */
  readonly catalog: readonly ProviderTemplate[]
  readonly keyStatus: KeyStatus | undefined
  readonly result: TestSummary | undefined
  /** 添加同一服务的另一协议时沿用已有凭据引用。 */
  readonly reuseCredentialRef?: string | undefined
  readonly onResult: (result: TestSummary | undefined) => void
  readonly onSaved: (providerId: string | undefined) => void
  readonly onCancel: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const errorText = useErrorText()
  const settings = useSessionStore((s) => s.settings)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const saveCredential = useSessionStore((s) => s.saveCredential)
  const deleteCredential = useSessionStore((s) => s.deleteCredential)
  const testProvider = useSessionStore((s) => s.testProvider)
  const fetchModels = useSessionStore((s) => s.fetchModels)
  const credentialStatus = useSessionStore((s) => s.credentialStatus)
  const nameId = useId()
  const urlId = useId()

  const initial = useMemo(() => (saved ? draftOf(saved) : initialDraft), [saved, initialDraft])
  const [draft, setDraft] = useState<ProviderDraft>(initial)
  const [secret, setSecret] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testProgress, setTestProgress] = useState<
    { readonly done: number; readonly total: number } | undefined
  >()
  const [fetching, setFetching] = useState(false)
  const [fetchFailure, setFetchFailure] = useState<ErrorInfo | undefined>()
  const [manual, setManual] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [search, setSearch] = useState('')
  const [modelFilter, setModelFilter] = useState<'all' | 'enabled'>('all')
  const [touched, setTouched] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [saveError, setSaveError] = useState<'key' | 'settings' | 'settingsKeyKept' | undefined>()
  const [editingModelId, setEditingModelId] = useState<string | undefined>()
  const [editingIsProvisional, setEditingIsProvisional] = useState(false)
  const [defaultModelId, setDefaultModelId] = useState<string | undefined>(() =>
    saved && settings?.defaultModel?.providerId === saved.id
      ? settings.defaultModel.modelId
      : undefined,
  )

  const [newKeyStatus, setNewKeyStatus] = useState<KeyStatus | undefined>()

  const problems = problemsOf(draft)
  const valid = Object.keys(problems).length === 0
  const typedSecret = secret?.trim() ? secret.trim() : undefined
  const savedDefault =
    saved && settings?.defaultModel?.providerId === saved.id
      ? settings.defaultModel.modelId
      : undefined
  const catalogIsCache =
    saved !== undefined && saved.baseUrl === draft.baseUrl.trim() && saved.kind === draft.kind
  const withoutCachedCatalog = (value: ProviderDraft) => {
    if (!catalogIsCache) return value
    const { catalog: _catalog, ...rest } = value
    return rest
  }
  const dirty =
    saved === undefined ||
    JSON.stringify(withoutCachedCatalog(draft)) !== JSON.stringify(withoutCachedCatalog(initial)) ||
    typedSecret !== undefined ||
    defaultModelId !== savedDefault
  const unsaved = saved ? dirty : touched || typedSecret !== undefined
  const templates = templatesOf(draft.kind, catalog)
  const template = findTemplateIn(catalog, draft.template)
  const templateKinds = template ? supportedKinds(template) : []
  const [relayFieldsOpen, setRelayFieldsOpen] = useState(
    () => template !== undefined && sourceOf(initial, catalog) === 'relay',
  )
  const id =
    saved?.id ??
    (template
      ? uniqueProviderId(defaultProviderIdForKind(template, draft.kind), providers)
      : uniqueProviderId(draft.template ?? slugId(draft.displayName), providers))
  const keyReady =
    template?.requiresKey === false ||
    typedSecret !== undefined ||
    (saved ? keyStatus : newKeyStatus)?.configured === true ||
    (reuseCredentialRef !== undefined && typedSecret === undefined)
  useEffect(() => {
    if (saved) return
    let cancelled = false
    const timer = setTimeout(() => {
      void credentialStatus(id).then((status) => {
        if (!cancelled) setNewKeyStatus(status)
      })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [saved, id, credentialStatus])
  const keyOnly = template !== undefined
  const showRelayFields = keyOnly && (relayFieldsOpen || sourceOf(draft, catalog) === 'relay')
  const region = template ? regionOf(template, draft.baseUrl.trim()) : undefined
  const keysUrl = template ? keysUrlFor(template, draft.baseUrl.trim()) : undefined
  const autoFetch = !saved && (template?.models.length ?? 0) === 0
  const enabledCount = draft.models.filter((model) => model.enabled !== false).length
  const rows = modelRowsOf(draft.models, draft.catalog)
  const filteredRows = rows.filter((row) => {
    if (modelFilter === 'enabled' && (row.profile === undefined || row.profile.enabled === false)) {
      return false
    }
    const query = search.trim().toLowerCase()
    if (!query) return true
    return (
      row.id.toLowerCase().includes(query) || (row.displayName ?? '').toLowerCase().includes(query)
    )
  })
  const canEnableFiltered = filteredRows.some(
    (row) => row.profile === undefined || row.profile.enabled === false,
  )
  const canDisableFiltered = filteredRows.some(
    (row) =>
      row.profile !== undefined && row.profile.enabled !== false && row.id !== defaultModelId,
  )
  const update = (patch: Partial<ProviderDraft>) => {
    setDraft((d) => ({ ...d, ...patch }))
    setTouched(true)
    setSaveError(undefined)
    onResult(undefined)
  }

  const requestClose = () => {
    if (busy) return
    if (unsaved) setConfirmClose(true)
    else onCancel()
  }

  /** 兼容预设：只套用兼容参数，不改地址、名称和已有模型。 */
  const applyCompatPreset = (templateId: string | undefined) => {
    const next = findTemplateIn(catalog, templateId)
    update({
      template: next?.id,
      compat: next?.compat ? { ...next.compat } : undefined,
    })
  }

  const config = (): ProviderConfig => configOf(draft, id, saved?.credentialRef ?? id)

  /** 逐个测试给出的模型，每次并发 4 个。 */
  const runTests = async (modelIds: readonly string[]) => {
    if (modelIds.length === 0) return
    setTesting(true)
    setTestProgress({ done: 0, total: modelIds.length })
    const outcomes: TestOutcome[] = []
    for (let start = 0; start < modelIds.length; start += 4) {
      const batch = modelIds.slice(start, start + 4)
      const tested = await Promise.all(
        batch.map(async (modelId) => ({
          modelId,
          result: await testProvider(config(), modelId, typedSecret),
        })),
      )
      for (const outcome of tested) {
        if (outcome.result) outcomes.push({ modelId: outcome.modelId, result: outcome.result })
      }
      setTestProgress({
        done: Math.min(start + batch.length, modelIds.length),
        total: modelIds.length,
      })
    }
    setTesting(false)
    setTestProgress(undefined)
    onResult(outcomes.length > 0 ? outcomes : undefined)
  }

  const testOne = async () => {
    let target = testTargetOf(draft.models, defaultModelId)
    if (target === undefined && autoFetch && keyReady && valid && template) {
      const next = await fetchModels(config(), typedSecret)
      if (next?.ok === false) {
        setFetchFailure(next.error)
        setManual(true)
        return
      }
      if (next?.ok && next.models.length > 0) {
        const ids = next.models.map((model) => model.id)
        const suggested = suggestedModelIds(template, ids)
        const picked = suggested.length > 0 ? suggested : [ids[0]!]
        const added = picked.flatMap((modelId) => {
          const remote = next.models.find((model) => model.id === modelId)
          return remote ? [profileFrom(remote, draft.template, catalog)] : []
        })
        setDraft((current) => ({ ...current, catalog: next.models, models: added }))
        target = testTargetOf(added, defaultModelId) ?? added[0]?.id
      }
    }
    if (target === undefined) target = testTargetOf(draft.models, defaultModelId)
    if (target !== undefined) void runTests([target])
  }

  const testAll = () => void runTests(enabledModelIdsOf(draft.models))

  const fetchList = async () => {
    setFetching(true)
    const next = await fetchModels(config(), typedSecret)
    setFetching(false)
    if (!next) return
    if (!next.ok) {
      setFetchFailure(next.error)
      setManual(true)
      return
    }
    setFetchFailure(undefined)
    setDraft((current) => {
      const withCatalog = { ...current, catalog: next.models }
      if (saved || current.models.length > 0 || !template) return withCatalog
      const ids = next.models.map((m) => m.id)
      const suggested = suggestedModelIds(template, ids)
      const picked =
        suggested.length > 0
          ? suggested
          : template.category === 'local'
            ? ids.slice(0, LOCAL_AUTO_ENABLE_LIMIT)
            : []
      const models = picked.flatMap((modelId) => {
        const remote = next.models.find((m) => m.id === modelId)
        return remote ? [profileFrom(remote, current.template, catalog)] : []
      })
      return { ...withCatalog, models }
    })
    if (saved && saved.baseUrl === draft.baseUrl.trim() && saved.kind === draft.kind) {
      void updateSettings({
        providers: providers.map((provider) =>
          provider.id === saved.id ? { ...provider, catalog: next.models } : provider,
        ),
      })
    }
  }

  const autoFetched = useRef<string | undefined>(undefined)
  const canAutoFetch =
    autoFetch &&
    !fetching &&
    draft.catalog === undefined &&
    problems.baseUrl === undefined &&
    (typedSecret !== undefined ||
      template?.requiresKey === false ||
      newKeyStatus?.configured === true)
  const autoFetchKey = `${draft.baseUrl.trim()}\u0000${typedSecret ?? ''}`
  useEffect(() => {
    if (!canAutoFetch || autoFetched.current === autoFetchKey) return
    const timer = setTimeout(
      () => {
        autoFetched.current = autoFetchKey
        void fetchList()
      },
      typedSecret === undefined ? 0 : 500,
    )
    return () => clearTimeout(timer)
    // fetchList 每次渲染都是新函数；触发条件只看这两个值
  }, [canAutoFetch, autoFetchKey])

  const remoteOf = (row: ModelRow): RemoteModel => {
    const maxOutputTokens = draft.catalog?.find((item) => item.id === row.id)?.maxOutputTokens
    return {
      id: row.id,
      ...(row.displayName ? { displayName: row.displayName } : {}),
      ...(row.contextWindow ? { contextWindow: row.contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
    }
  }

  const addModels = (models: readonly RemoteModel[]) => {
    const have = new Set(draft.models.map((m) => m.id))
    const added = models
      .filter((m) => !have.has(m.id))
      .map((m) => profileFrom(m, draft.template, catalog))
    update({ models: [...draft.models, ...added] })
  }

  const setModel = (modelId: string, patch: Partial<ModelProfile>) =>
    update({ models: draft.models.map((m) => (m.id === modelId ? { ...m, ...patch } : m)) })

  const toggleRow = (row: ModelRow, enabled: boolean) => {
    if (enabled) {
      if (row.profile) setModel(row.id, { enabled: undefined })
      else addModels([remoteOf(row)])
    } else {
      setModel(row.id, { enabled: false })
    }
  }

  const enableFiltered = () => {
    const wanted = new Set(filteredRows.map((row) => row.id))
    const have = new Set(draft.models.map((model) => model.id))
    const updated = draft.models.map((model) =>
      wanted.has(model.id) && model.enabled === false ? { ...model, enabled: undefined } : model,
    )
    const added = filteredRows
      .filter((row) => !have.has(row.id))
      .map((row) => profileFrom(remoteOf(row), draft.template, catalog))
    update({ models: [...updated, ...added] })
  }

  const disableFiltered = () => {
    const wanted = new Set(
      filteredRows.filter((row) => row.id !== defaultModelId).map((row) => row.id),
    )
    update({
      models: draft.models.map((model) =>
        wanted.has(model.id) ? { ...model, enabled: false } : model,
      ),
    })
  }

  const setRowAsDefault = (row: ModelRow) => {
    if (!row.profile || row.profile.enabled === false) {
      toggleRow(row, true)
    }
    setDefaultModelId(row.id)
  }

  const openEdit = (row: ModelRow) => {
    if (!row.profile) {
      const profile = profileFrom(remoteOf(row), draft.template, catalog)
      update({ models: [...draft.models, profile] })
      setEditingIsProvisional(true)
    } else {
      setEditingIsProvisional(false)
    }
    setEditingModelId(row.id)
  }

  const closeEdit = () => {
    if (editingIsProvisional && editingModelId) {
      update({ models: draft.models.filter((model) => model.id !== editingModelId) })
    }
    setEditingIsProvisional(false)
    setEditingModelId(undefined)
  }

  const removeModel = (modelId: string) => {
    update({
      models: draft.models.filter((m) => m.id !== modelId),
      ...(draft.catalog ? { catalog: draft.catalog.filter((m) => m.id !== modelId) } : {}),
    })
    if (editingModelId === modelId) {
      setEditingIsProvisional(false)
      setEditingModelId(undefined)
    }
  }

  const editingModel = draft.models.find((model) => model.id === editingModelId)

  const save = async () => {
    const credentialRef =
      saved?.credentialRef ??
      (reuseCredentialRef && typedSecret === undefined
        ? reuseCredentialRef
        : credentialRefFor(saved, id, template, typedSecret !== undefined))
    const next = configOf(draft, id, credentialRef)
    const cleaned: ProviderConfig = {
      ...next,
      models: next.models.map(({ enabled, ...m }) => (enabled === false ? { ...m, enabled } : m)),
    }
    const list = saved
      ? providers.map((p) => (p.id === saved.id ? cleaned : p))
      : [...providers, cleaned]
    const firstEnabled = cleaned.models.find((m) => m.enabled !== false)
    const chosen =
      defaultModelId !== undefined
        ? { providerId: id, modelId: defaultModelId }
        : settings?.defaultModel === undefined && firstEnabled
          ? { providerId: id, modelId: firstEnabled.id }
          : undefined
    setBusy(true)
    setSaveError(undefined)
    let wroteNewKey = false
    if (typedSecret && credentialRef) {
      const hadKey = (saved ? keyStatus : newKeyStatus)?.configured === true
      if (!(await saveCredential(credentialRef, typedSecret))) {
        setBusy(false)
        setSaveError('key')
        return
      }
      wroteNewKey = !hadKey
    }
    const result = await updateSettings({
      providers: list,
      ...(chosen ? { defaultModel: chosen } : {}),
    })
    if (!result) {
      if (wroteNewKey && credentialRef) await deleteCredential(credentialRef)
      setBusy(false)
      setSaveError(typedSecret && !wroteNewKey ? 'settingsKeyKept' : 'settings')
      return
    }
    setBusy(false)
    onSaved(id)
  }

  const remove = async () => {
    if (!saved) return
    const remaining = providers.filter((p) => p.id !== saved.id)
    const clearsDefault = settings?.defaultModel?.providerId === saved.id
    const result = await updateSettings({
      providers: remaining,
      ...(clearsDefault ? { defaultModel: null } : {}),
    })
    if (result) onSaved(undefined)
  }

  const defaultModel =
    defaultModelId !== undefined
      ? draft.models.find((model) => model.id === defaultModelId)
      : undefined
  const defaultModelName = defaultModel?.displayName ?? defaultModel?.id ?? defaultModelId

  const identityFields = (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Labeled label={t('providers.field.name')} labelFor={nameId}>
        <input
          id={nameId}
          className={inputClass}
          value={draft.displayName}
          aria-invalid={problems.displayName ? true : undefined}
          onChange={(e) => update({ displayName: e.target.value })}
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
          className={cn(inputClass, 'font-mono text-[13px]')}
          value={draft.baseUrl}
          spellCheck={false}
          placeholder={t('providers.baseUrl.placeholder')}
          aria-invalid={problems.baseUrl && draft.baseUrl.trim() !== '' ? true : undefined}
          onChange={(e) => update({ baseUrl: e.target.value, catalog: undefined })}
        />
      </Labeled>
    </div>
  )

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-48px)] w-[min(800px,calc(100vw-32px))] flex-col gap-0 overflow-hidden p-0"
        onOpenAutoFocus={(event) => {
          const input = (event.currentTarget as HTMLElement).querySelector<HTMLInputElement>(
            'input[data-autofocus]',
          )
          if (input && !input.disabled) {
            event.preventDefault()
            input.focus()
          }
        }}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-hair px-6 pt-5 pb-4">
          <Logo
            name={draft.displayName || '?'}
            kind={draft.kind}
            template={draft.template}
            source={
              saved
                ? providerIconSourceOf(saved, catalog)
                : template
                  ? templateIconSourceOf(template)
                  : undefined
            }
            size={36}
          />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-[16px]">
              {saved ? t('providers.editProvider') : t('providers.new')}
            </DialogTitle>
            <p className="mt-0.5 text-note text-muted">
              {template?.displayName ?? t(`providers.kind.${draft.kind}.name`)} ·{' '}
              {template
                ? t(`providers.source.${sourceOf(draft, catalog)}`)
                : t('providers.source.generic')}
            </p>
          </div>
          {saved && (
            <DeleteProviderButton name={saved.displayName} onConfirm={() => void remove()} />
          )}
          <IconButton label={tc('action.close')} size="icon-sm" onClick={requestClose}>
            <X />
          </IconButton>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <section aria-label={t('providers.section.connection')} className="flex flex-col gap-2.5">
            <h3 className="text-[13px] font-medium text-fg">{t('providers.section.connection')}</h3>
            <div className="flex flex-col gap-3.5 rounded-[12px] bg-paper px-4 py-3.5 shadow-[inset_0_0_0_0.5px_var(--hair2)]">
              <div className="flex flex-col gap-3">
                {!keyOnly && (
                  <Labeled label={t('providers.field.kind')}>
                    <SegmentedControl
                      label={t('providers.field.kind')}
                      value={draft.kind}
                      options={KINDS.map((kind) => ({
                        value: kind,
                        label: t(`providers.kind.${kind}.name`),
                      }))}
                      onChange={(kind) => {
                        update({ kind, catalog: undefined })
                        onResult(undefined)
                      }}
                      className="w-fit"
                    />
                  </Labeled>
                )}
                {keyOnly && templateKinds.length > 1 && (
                  <Labeled label={t('providers.field.apiFormat')}>
                    <SegmentedControl
                      label={t('providers.field.apiFormat')}
                      value={draft.kind}
                      options={templateKinds.map((kind) => ({
                        value: kind,
                        label: t(`providers.kind.${kind}.name`),
                      }))}
                      onChange={(kind) => {
                        if (!template) return
                        const nextUrl = baseUrlForKind(template, kind, settings?.locale ?? '')
                        const nextCompat =
                          kind === 'openai' && template.compat
                            ? { ...template.compat }
                            : kind === template.kind && template.compat
                              ? { ...template.compat }
                              : undefined
                        update({
                          kind,
                          baseUrl: nextUrl,
                          compat: nextCompat,
                          catalog: undefined,
                          models:
                            kind === template.kind ? template.models.map((m) => ({ ...m })) : [],
                        })
                        onResult(undefined)
                      }}
                      className="w-fit"
                    />
                  </Labeled>
                )}
                {keyOnly && template.category !== 'local' && (
                  <Labeled
                    label={t('providers.field.source')}
                    hint={
                      showRelayFields
                        ? t('providers.source.relayAddressHint')
                        : t('providers.source.officialHint')
                    }
                  >
                    <SegmentedControl
                      label={t('providers.field.source')}
                      value={showRelayFields ? 'relay' : 'official'}
                      options={[
                        { value: 'official', label: t('providers.source.official') },
                        { value: 'relay', label: t('providers.source.relay') },
                      ]}
                      onChange={(next) => {
                        if (next === 'relay') {
                          setRelayFieldsOpen(true)
                          return
                        }
                        setRelayFieldsOpen(false)
                        if (sourceOf(draft, catalog) === 'relay') {
                          update({
                            baseUrl: baseUrlForKind(template, draft.kind, settings?.locale ?? ''),
                            catalog: undefined,
                          })
                        }
                      }}
                      className="w-fit"
                    />
                  </Labeled>
                )}
                {(!keyOnly || showRelayFields) && identityFields}
                {template?.regions && (
                  <Labeled label={t('providers.field.region')} hint={t('providers.region.hint')}>
                    <SegmentedControl
                      label={t('providers.field.region')}
                      value={region?.id ?? ''}
                      options={template.regions.map((r) => ({
                        value: r.id,
                        label: t(`providers.region.${r.id}`),
                      }))}
                      onChange={(next) => {
                        const picked = template.regions?.find((r) => r.id === next)
                        if (picked) update({ baseUrl: picked.baseUrl, catalog: undefined })
                      }}
                      className="w-fit"
                    />
                  </Labeled>
                )}
                <KeyField
                  status={saved ? keyStatus : newKeyStatus}
                  secret={secret}
                  optional={template?.requiresKey === false}
                  keysUrl={keysUrl}
                  autoFocus={!saved && template !== undefined && template.requiresKey}
                  onSecret={(s) => {
                    setSecret(s)
                    setTouched(true)
                    setSaveError(undefined)
                    onResult(undefined)
                  }}
                />
              </div>
              {(keyReady || !keyOnly) && (
                <div className="border-t border-hair pt-3">
                  <TestBar
                    outcomes={result}
                    testing={testing}
                    progress={testProgress}
                    disabled={!valid || !keyReady || (enabledCount === 0 && !autoFetch)}
                    enabledCount={enabledCount}
                    onTest={() => void testOne()}
                    onTestAll={testAll}
                  />
                </div>
              )}
            </div>
          </section>

          <section aria-label={t('providers.field.models')} className="mt-6 flex flex-col">
            <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
              <div className="min-w-0">
                <h3 className="text-[13px] font-medium text-fg">{t('providers.section.models')}</h3>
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
                onClick={() => void fetchList()}
              >
                {fetching ? <Spinner /> : <RefreshCw />}
                {t('providers.fetch.button')}
              </Button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <SearchInput
                className="min-w-[12rem] flex-1"
                value={search}
                onValueChange={setSearch}
                label={t('providers.model.search')}
                placeholder={t('providers.model.search')}
                autoComplete="off"
                spellCheck={false}
                inputClassName={cn(inputClass, 'h-8 text-[12.5px]')}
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
                        onClick={() => setModelFilter(mode)}
                        className={cn(
                          'h-8 rounded-item px-2.5 text-note tabular transition-colors',
                          selected
                            ? 'bg-paper font-medium text-fg shadow-[inset_0_0_0_0.5px_var(--hair2)]'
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
                <Button variant="ghost" size="sm" className="h-8" onClick={enableFiltered}>
                  {t('providers.model.enableAll')}
                </Button>
              )}
              {filteredRows.length > 1 && canDisableFiltered && (
                <Button variant="ghost" size="sm" className="h-8" onClick={disableFiltered}>
                  {t('providers.model.disableAll')}
                </Button>
              )}
            </div>

            {fetchFailure !== undefined && (
              <p
                role="alert"
                className="mt-2 rounded-[9px] bg-danger-soft px-3 py-1.5 text-note text-danger"
              >
                {t('providers.fetch.failed', { reason: errorText(fetchFailure) })}
              </p>
            )}

            {rows.length === 0 ? (
              <p className="mt-3 flex items-center justify-center gap-2 rounded-[12px] bg-sunk/70 px-4 py-10 text-center text-note text-muted">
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
              <p className="mt-3 rounded-[12px] bg-sunk/70 px-4 py-10 text-center text-note text-muted">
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
                      onToggle={(next) => toggleRow(row, next)}
                      onSetDefault={() => setRowAsDefault(row)}
                      onEdit={() => openEdit(row)}
                    />
                  )
                })}
              </ul>
            )}

            <div className="mt-2.5">
              {manual ? (
                <ManualModel
                  defaultContext={
                    (template?.modelDefaults ?? { contextWindow: 128_000 }).contextWindow
                  }
                  onAdd={(m) => addModels([m])}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setManual(true)}
                  className="inline-flex items-center gap-1 text-note text-muted transition-colors hover:text-fg"
                >
                  <Plus className="size-3" />
                  {t('providers.manual.button')}
                </button>
              )}
            </div>
          </section>

          <div className="mt-6 border-t border-hair pt-4">
            <button
              type="button"
              aria-expanded={advanced}
              onClick={() => setAdvanced((v) => !v)}
              className="flex items-center gap-2 text-[13px] text-muted hover:text-fg [&_svg]:size-3.5"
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
                        onChange={(e) => applyCompatPreset(e.target.value || undefined)}
                      >
                        <option value="">{t('providers.compat.auto')}</option>
                        {templates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.displayName}
                          </option>
                        ))}
                      </select>
                    </Labeled>
                    <CompatOptions
                      compat={draft.compat}
                      onChange={(compat) => update({ compat })}
                    />
                  </div>
                ) : (
                  !keyOnly && <p className="text-note text-muted">{t('providers.advanced.none')}</p>
                )}
              </div>
            )}
          </div>
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hair px-6 py-3">
          {saveError !== undefined && (
            <p role="alert" className="mr-auto min-w-0 text-note text-danger">
              {t(`providers.saveError.${saveError}`)}
            </p>
          )}
          <Button disabled={busy} onClick={requestClose}>
            {tc('action.cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !valid || !dirty} onClick={() => void save()}>
            {busy && <Spinner />}
            {t('providers.save')}
          </Button>
        </footer>
      </DialogContent>

      <ConfirmDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        layer="nested"
        tone="danger"
        icon={<TriangleAlert />}
        title={t('providers.discard.title')}
        description={
          typedSecret !== undefined
            ? t('providers.discard.descriptionKey')
            : t('providers.discard.description')
        }
        cancelLabel={t('providers.discard.keep')}
        confirmLabel={t('providers.discard.confirm')}
        onConfirm={onCancel}
      />

      {editingModel && (
        <ModelEditDialog
          key={editingModel.id}
          model={editingModel}
          isDefault={editingModel.id === defaultModelId}
          provisional={editingIsProvisional}
          onSave={(next, makeDefault) => {
            const modelId = editingModel.id
            const savedModel = makeDefault ? { ...next, enabled: undefined } : next
            update({
              models: draft.models.map((model) => (model.id === modelId ? savedModel : model)),
            })
            if (makeDefault) setDefaultModelId(modelId)
            setEditingIsProvisional(false)
            setEditingModelId(undefined)
          }}
          onCancel={closeEdit}
          onRemove={() => removeModel(editingModel.id)}
        />
      )}
    </Dialog>
  )
}
