/**
 * 设置页“模型供应商”（M2-10、ADR-0050）。
 *
 * 主界面渲染已配置列表、可添加目录与自定义/插件入口；目录、插件管理、模型参数弹窗与编辑弹窗拆分在 `./providers/`。
 */
import { findTemplateIn, type ProviderTemplate } from '@cairn/core'
import {
  BASE_URL_PATTERN,
  type IconSource,
  type ProviderConfig,
  type ProviderKind,
} from '@cairn/protocol'
import { Activity, Cpu, Plus, Puzzle, SquarePen } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSessionStore } from '../store-context.js'
import { Badge, Button, IconButton, Spinner } from '../ui/index.js'
import {
  catalogOf,
  draftOf,
  genericDraftFor,
  newDraftForTemplate,
  providerIconSourceOf,
  remainingKindsForTemplate,
  sourceOf,
  supportedKinds,
  testTargetOf,
  type ProviderDraft,
} from './providers-model.js'
import { AvailableCatalogSection } from './providers/AvailableCatalogSection.js'
import { ProviderEditor } from './providers/ProviderEditor.js'
import { ProviderPlugins } from './providers/ProviderPluginsSection.js'
import {
  DeleteProviderButton,
  failuresOf,
  Logo,
  StatusDot,
  type EditorLaunch,
  type KeyStatus,
  type TestSummary,
} from './providers/shared.js'
import { SettingsHeader } from './SettingsPage.js'

function ProviderCard({
  provider,
  template,
  catalog,
  iconSource,
  defaultModelId,
  keyStatus,
  result,
  testing,
  providers,
  onEdit,
  onDelete,
  onQuickTest,
  onAddProtocol,
}: {
  readonly provider: ProviderConfig
  readonly template: ProviderTemplate | undefined
  readonly catalog: readonly ProviderTemplate[]
  readonly iconSource: IconSource | undefined
  readonly defaultModelId: string | undefined
  readonly keyStatus: KeyStatus | undefined
  readonly result: TestSummary | undefined
  readonly testing: boolean
  readonly providers: readonly ProviderConfig[]
  readonly onEdit: () => void
  readonly onDelete: () => void
  readonly onQuickTest: () => void
  readonly onAddProtocol: (template: ProviderTemplate, kind: ProviderKind) => void
}) {
  const { t } = useTranslation('settings')
  const enabled = provider.models.filter((model) => model.enabled !== false).length
  const missingKey = provider.credentialRef !== undefined && keyStatus?.configured === false
  const failed = failuresOf(result)
  const remaining = template ? remainingKindsForTemplate(template, providers) : []
  const isDefault = defaultModelId !== undefined
  const defaultModel = isDefault
    ? provider.models.find((model) => model.id === defaultModelId)
    : undefined
  const defaultModelName = defaultModel?.displayName ?? defaultModel?.id ?? defaultModelId
  const isLocal = template?.category === 'local'
  const isRelay =
    !isLocal &&
    (template === undefined ||
      template.category === 'relay' ||
      sourceOf(provider, catalog) === 'relay')
  const showProtocol =
    provider.template === undefined ||
    (template !== undefined && supportedKinds(template).length > 1) ||
    providers.filter((p) => p.displayName === provider.displayName).length > 1
  const canQuickTest = BASE_URL_PATTERN.test(provider.baseUrl.trim()) && enabled > 0 && !missingKey
  const latencyMs = (result ?? []).reduce(
    (slowest, outcome) => Math.max(slowest, outcome.result.latencyMs ?? 0),
    0,
  )
  return (
    <li className="group flex items-center gap-3 rounded-card bg-raise px-4 py-3 shadow-raise transition-colors hover:bg-sunk">
      <Logo
        name={provider.displayName}
        kind={provider.kind}
        template={provider.template}
        source={iconSource}
        size={34}
      />
      <button type="button" onClick={onEdit} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[14px] font-medium text-fg">
          {provider.displayName}
        </span>
        <span className="mt-0.5 block truncate font-mono text-[11.5px] text-muted">
          {provider.baseUrl || t('providers.card.noUrl')}
          <span className="font-sans">
            {' · '}
            {t('providers.card.modelCount', {
              count: provider.models.length,
              enabled,
            })}
            {defaultModelName !== undefined &&
              ` · ${t('providers.card.defaultModel', { model: defaultModelName })}`}
          </span>
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-2 text-note text-muted">
        {isRelay && (
          <Badge tone="paper" size="xs">
            {t('providers.source.relay')}
          </Badge>
        )}
        {isLocal && (
          <Badge tone="paper" size="xs">
            {t('providers.category.local')}
          </Badge>
        )}
        {showProtocol && (
          <Badge tone="paper" size="xs">
            {t(`providers.kind.${provider.kind}.name`)}
          </Badge>
        )}
        {isDefault && (
          <Badge tone="ok" className="h-[18px] font-medium">
            {t('providers.default')}
          </Badge>
        )}
        {missingKey && (
          <Badge tone="warn" className="h-[18px] font-medium">
            {t('providers.noKey')}
          </Badge>
        )}
        {result &&
          (failed.length > 0 ? (
            <StatusDot tone="danger">{t('providers.status.failed')}</StatusDot>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone="ok">{t('providers.status.ok')}</StatusDot>
              {latencyMs > 0 && (
                <span className="tabular text-muted">
                  {t('providers.card.latency', { ms: latencyMs })}
                </span>
              )}
            </span>
          ))}
        {template && remaining.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-note"
            onClick={() => onAddProtocol(template, remaining[0]!)}
          >
            {t('providers.addOtherProtocol')}
          </Button>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        {canQuickTest && (
          <IconButton
            label={t('providers.card.test', { name: provider.displayName })}
            title={t('providers.test.run')}
            size="icon-sm"
            disabled={testing}
            onClick={onQuickTest}
          >
            {testing ? <Spinner /> : <Activity />}
          </IconButton>
        )}
        <IconButton label={t('providers.edit')} size="icon-sm" onClick={onEdit}>
          <SquarePen />
        </IconButton>
        <DeleteProviderButton compact name={provider.displayName} onConfirm={onDelete} />
      </span>
    </li>
  )
}

export function ProvidersSettings() {
  const { t, i18n } = useTranslation('settings')
  const settings = useSessionStore((s) => s.settings)
  const pluginList = useSessionStore((s) => s.providerPlugins)
  const loadProviderPlugins = useSessionStore((s) => s.loadProviderPlugins)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const credentialStatus = useSessionStore((s) => s.credentialStatus)
  const testProvider = useSessionStore((s) => s.testProvider)
  const providers = settings?.providers ?? []
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [testingId, setTestingId] = useState<string>()
  const [editor, setEditor] = useState<
    | {
        readonly saved: ProviderConfig | undefined
        readonly draft: ProviderDraft
        readonly reuseCredentialRef?: string | undefined
      }
    | undefined
  >()
  const [results, setResults] = useState<Readonly<Record<string, TestSummary>>>({})
  const [keys, setKeys] = useState<Readonly<Record<string, KeyStatus>>>({})
  const [keysVersion, setKeysVersion] = useState(0)

  useEffect(() => {
    void loadProviderPlugins()
  }, [loadProviderPlugins])

  const plugins = pluginList?.plugins ?? []
  const catalog = useMemo(() => catalogOf(plugins), [plugins])

  const refList = providers
    .flatMap((p) => (p.credentialRef ? [p.credentialRef] : []))
    .join('\u0000')
  useEffect(() => {
    let cancelled = false
    setKeys({})
    for (const ref of refList === '' ? [] : refList.split('\u0000')) {
      void credentialStatus(ref).then((status) => {
        if (!cancelled && status) setKeys((current) => ({ ...current, [ref]: status }))
      })
    }
    return () => {
      cancelled = true
    }
  }, [refList, credentialStatus, keysVersion])

  const resultKey = editor?.saved?.id ?? (editor ? '\u0000new' : undefined)

  const openCatalog = (choice: EditorLaunch) => {
    const template = findTemplateIn(catalog, choice.template)
    const draft = template
      ? newDraftForTemplate(template, providers, i18n.language, choice.kind)
      : genericDraftFor(choice.kind, t('providers.add.genericName'), providers)
    setEditor({
      saved: undefined,
      draft,
      ...(choice.reuseCredentialRef ? { reuseCredentialRef: choice.reuseCredentialRef } : {}),
    })
  }

  const openCustom = () =>
    setEditor({
      saved: undefined,
      draft: genericDraftFor('openai', t('providers.add.genericName'), providers),
    })

  const openAddProtocol = (template: ProviderTemplate, kind: ProviderKind) => {
    const sibling = providers.find((provider) => provider.template === template.id)
    setEditor({
      saved: undefined,
      draft: newDraftForTemplate(template, providers, i18n.language, kind),
      reuseCredentialRef: sibling?.credentialRef,
    })
  }

  const openEdit = (provider: ProviderConfig) =>
    setEditor({ saved: provider, draft: draftOf(provider) })

  const removeProvider = async (provider: ProviderConfig) => {
    const remaining = providers.filter((p) => p.id !== provider.id)
    const clearsDefault = settings?.defaultModel?.providerId === provider.id
    await updateSettings({
      providers: remaining,
      ...(clearsDefault ? { defaultModel: null } : {}),
    })
  }

  const quickTestProvider = async (provider: ProviderConfig) => {
    const preferredModelId =
      settings?.defaultModel?.providerId === provider.id ? settings.defaultModel.modelId : undefined
    const target = testTargetOf(provider.models, preferredModelId)
    if (target === undefined) return
    setTestingId(provider.id)
    const outcome = await testProvider(provider, target)
    setTestingId((current) => (current === provider.id ? undefined : current))
    if (outcome)
      setResults((all) => ({ ...all, [provider.id]: [{ modelId: target, result: outcome }] }))
  }

  return (
    <>
      <SettingsHeader
        icon={<Cpu />}
        title={t('section.providers.title')}
        description={t('section.providers.description')}
      />

      <section aria-label={t('providers.section.added')} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[13px] font-medium text-fg">{t('providers.section.added')}</h2>
          <span className="flex-1" />
          <Button
            variant="secondary"
            size="sm"
            title={t('providers.add.genericHint')}
            onClick={openCustom}
          >
            <Plus />
            {t('providers.custom')}
          </Button>
          <Button
            variant={pluginsOpen ? 'secondary' : 'ghost'}
            size="sm"
            aria-label={t('providers.plugins.footer')}
            aria-expanded={pluginsOpen}
            className={pluginsOpen ? undefined : 'text-muted'}
            onClick={() => setPluginsOpen((v) => !v)}
          >
            <Puzzle />
            <span>{t('providers.plugins.footer')}</span>
            {plugins.length > 0 && (
              <span aria-hidden className="tabular text-[11px] text-muted">
                {plugins.length}
              </span>
            )}
          </Button>
        </div>
        {pluginsOpen && (
          <div className="rounded-card bg-sunk/60 p-4 shadow-[inset_0_0_0_0.5px_var(--hair2)]">
            <ProviderPlugins />
          </div>
        )}
        {providers.length === 0 ? (
          <p className="rounded-card bg-sunk/60 px-4 py-6 text-note text-muted">
            {t('providers.empty')}
          </p>
        ) : (
          <ul aria-label={t('providers.list')} className="flex flex-col gap-2">
            {providers.map((provider) => {
              const found = findTemplateIn(catalog, provider.template)
              const defaultModelId =
                settings?.defaultModel?.providerId === provider.id
                  ? settings.defaultModel.modelId
                  : undefined
              return (
                <ProviderCard
                  key={provider.id}
                  provider={provider}
                  template={found}
                  catalog={catalog}
                  iconSource={providerIconSourceOf(provider, catalog)}
                  defaultModelId={defaultModelId}
                  keyStatus={provider.credentialRef ? keys[provider.credentialRef] : undefined}
                  result={results[provider.id]}
                  testing={testingId === provider.id}
                  providers={providers}
                  onEdit={() => openEdit(provider)}
                  onDelete={() => void removeProvider(provider)}
                  onQuickTest={() => void quickTestProvider(provider)}
                  onAddProtocol={openAddProtocol}
                />
              )
            })}
          </ul>
        )}
      </section>

      <AvailableCatalogSection
        catalog={catalog}
        plugins={plugins}
        providers={providers}
        onPick={openCatalog}
      />

      {editor && (
        <ProviderEditor
          key={editor.saved?.id ?? '\u0000new'}
          saved={editor.saved}
          initialDraft={editor.draft}
          providers={providers}
          catalog={catalog}
          reuseCredentialRef={editor.reuseCredentialRef}
          keyStatus={
            editor.saved?.credentialRef
              ? keys[editor.saved.credentialRef]
              : editor.reuseCredentialRef
                ? keys[editor.reuseCredentialRef]
                : undefined
          }
          result={resultKey ? results[resultKey] : undefined}
          onResult={(result) =>
            setResults((all) => {
              const next = { ...all }
              if (!resultKey) return all
              if (result) next[resultKey] = result
              else delete next[resultKey]
              return next
            })
          }
          onSaved={(providerId) => {
            setResults((all) => {
              const pending = all['\u0000new']
              if (!pending || !providerId) return all
              const { ['\u0000new']: _, ...rest } = all
              return { ...rest, [providerId]: pending }
            })
            setEditor(undefined)
            setKeysVersion((v) => v + 1)
          }}
          onCancel={() => setEditor(undefined)}
        />
      )}
    </>
  )
}
