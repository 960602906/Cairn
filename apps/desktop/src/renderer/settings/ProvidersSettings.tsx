/**
 * 设置页“模型供应商”（M2-10、ADR-0050）。
 *
 * 主界面渲染已配置列表、可添加目录与自定义/插件入口；目录、插件管理、模型参数弹窗与编辑弹窗拆分在 `./providers/`。
 */
import { findTemplateIn, type ProviderTemplate } from '@cairn/core'
import type { IconSource, ProviderConfig, ProviderKind } from '@cairn/protocol'
import { Cpu, Plus, Puzzle, SquarePen } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSessionStore } from '../store-context.js'
import { Badge, Button, IconButton } from '../ui/index.js'
import {
  catalogOf,
  draftOf,
  genericDraftFor,
  iconSourceOf,
  newDraftForTemplate,
  remainingKindsForTemplate,
  supportedKinds,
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
  iconSource,
  isDefault,
  keyStatus,
  result,
  providers,
  onEdit,
  onDelete,
  onAddProtocol,
}: {
  readonly provider: ProviderConfig
  readonly template: ProviderTemplate | undefined
  readonly iconSource: IconSource | undefined
  readonly isDefault: boolean
  readonly keyStatus: KeyStatus | undefined
  readonly result: TestSummary | undefined
  readonly providers: readonly ProviderConfig[]
  readonly onEdit: () => void
  readonly onDelete: () => void
  readonly onAddProtocol: (template: ProviderTemplate, kind: ProviderKind) => void
}) {
  const { t } = useTranslation('settings')
  const enabled = provider.models.filter((model) => model.enabled !== false).length
  const missingKey = provider.credentialRef !== undefined && keyStatus?.configured === false
  const failed = failuresOf(result)
  const remaining = template ? remainingKindsForTemplate(template, providers) : []
  const showProtocol =
    (template !== undefined && supportedKinds(template).length > 1) ||
    providers.filter((p) => p.displayName === provider.displayName).length > 1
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
          </span>
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-2.5 text-note text-muted">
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
            <StatusDot tone="ok">{t('providers.status.ok')}</StatusDot>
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
  const providers = settings?.providers ?? []
  const [pluginsOpen, setPluginsOpen] = useState(false)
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

  return (
    <>
      <SettingsHeader
        icon={<Cpu />}
        title={t('section.providers.title')}
        description={t('section.providers.description')}
      />

      <section aria-label={t('providers.section.added')} className="flex flex-col gap-2">
        <h2 className="text-[13px] font-medium text-fg">{t('providers.section.added')}</h2>
        {providers.length === 0 ? (
          <p className="rounded-card bg-sunk/60 px-4 py-6 text-note text-muted">
            {t('providers.empty')}
          </p>
        ) : (
          <ul aria-label={t('providers.list')} className="flex flex-col gap-2">
            {providers.map((provider) => {
              const found = findTemplateIn(catalog, provider.template)
              return (
                <ProviderCard
                  key={provider.id}
                  provider={provider}
                  template={found}
                  iconSource={found ? iconSourceOf(found) : undefined}
                  providers={providers}
                  isDefault={settings?.defaultModel?.providerId === provider.id}
                  keyStatus={provider.credentialRef ? keys[provider.credentialRef] : undefined}
                  result={results[provider.id]}
                  onEdit={() => openEdit(provider)}
                  onDelete={() => void removeProvider(provider)}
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

      <footer className="mt-8 flex flex-wrap items-center gap-2 border-t border-hair pt-4">
        <Button variant="ghost" size="sm" onClick={openCustom}>
          <Plus />
          {t('providers.custom')}
        </Button>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          className="text-muted"
          onClick={() => setPluginsOpen((v) => !v)}
        >
          <Puzzle />
          {t('providers.plugins.footer')}
        </Button>
      </footer>
      {pluginsOpen && (
        <div className="mt-3 border-t border-hair pt-4">
          <ProviderPlugins />
        </div>
      )}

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
