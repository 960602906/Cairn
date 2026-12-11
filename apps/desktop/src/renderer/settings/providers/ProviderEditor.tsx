/** 供应商编辑弹窗：接入配置、连接测试、模型列表管理与高级兼容参数。 */
import { TriangleAlert, X } from 'lucide-react'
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
  type ErrorInfo,
  type ModelProfile,
  type ProviderConfig,
  type RemoteModel,
} from '@cairn/protocol'
import { useSessionStore } from '../../store-context.js'
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  SegmentedControl,
  Spinner,
} from '../../ui/index.js'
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
import { KINDS, KeyField, TestBar } from './ProviderEditorParts.js'
import {
  ProviderAdvancedSection,
  ProviderIdentityFields,
  ProviderModelSection,
} from './ProviderEditorSections.js'
import { ModelEditDialog } from './ModelEditDialog.js'
import {
  DeleteProviderButton,
  Labeled,
  Logo,
  type KeyStatus,
  type TestOutcome,
  type TestSummary,
} from './shared.js'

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
    <ProviderIdentityFields
      nameId={nameId}
      urlId={urlId}
      draft={draft}
      problems={problems}
      onChange={update}
    />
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
        <header className="flex shrink-0 items-start gap-3 border-b-hairline border-hair px-6 pt-5 pb-4">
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
            <DialogTitle className="truncate">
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
            <h3 className="text-ui font-medium text-fg">{t('providers.section.connection')}</h3>
            <div className="flex flex-col gap-3.5 rounded-paper bg-paper px-4 py-3.5 shadow-field">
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
                <div className="border-t-hairline border-hair pt-3">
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

          <ProviderModelSection
            fetching={fetching}
            autoFetch={autoFetch}
            fetchFailure={fetchFailure}
            template={template}
            rows={rows}
            filteredRows={filteredRows}
            search={search}
            onSearchChange={setSearch}
            enabledCount={enabledCount}
            defaultModelName={defaultModelName}
            valid={valid}
            onFetch={() => void fetchList()}
            canEnableFiltered={canEnableFiltered}
            canDisableFiltered={canDisableFiltered}
            onEnableFiltered={enableFiltered}
            onDisableFiltered={disableFiltered}
            modelFilter={modelFilter}
            onModelFilterChange={setModelFilter}
            onToggleRow={toggleRow}
            onSetDefault={(row) => setRowAsDefault(row)}
            onEditRow={(row) => openEdit(row)}
            defaultModelId={defaultModelId}
            manual={manual}
            onManualChange={setManual}
            onAddModels={addModels}
          />

          <ProviderAdvancedSection
            advanced={advanced}
            onAdvancedChange={setAdvanced}
            keyOnly={keyOnly}
            showRelayFields={showRelayFields}
            identityFields={identityFields}
            draft={draft}
            templates={templates}
            template={template}
            onApplyCompatPreset={applyCompatPreset}
            onCompatChange={(compat) => update({ compat })}
          />
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t-hairline border-hair px-6 py-3">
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
