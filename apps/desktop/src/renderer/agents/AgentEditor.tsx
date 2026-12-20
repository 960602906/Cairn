/**
 * Agent 编辑器（M3-12，管理界面 §4）：左侧分区导航，右侧表单，顶部固定操作栏。
 * 各分区控件拆在 `./AgentSections.tsx`。
 */
import {
  Archive,
  ArrowLeft,
  Check,
  Copy,
  Download,
  FolderOpen,
  MoreHorizontal,
  Save,
  Trash2,
  Upload,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDetail, AgentDraftFields, AgentValidationResult } from '@cairn/protocol'
import { getMainApi } from '../api.js'
import { useSessionStore, useSessionStoreApi } from '../store-context.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '../ui/index.js'
import { AgentAvatar } from './AgentAvatar.js'
import { AgentEffectiveConfig } from './AgentEffectiveConfig.js'
import {
  BasicSection,
  CapabilitiesSection,
  ContextSection,
  DelegationSection,
  InstructionsSection,
  Issues,
  LimitsSection,
  MemorySection,
  ModelSection,
  PermissionsSection,
  SectionNav,
  type AgentEditorView,
} from './AgentSections.js'
import { AgentVersions } from './AgentVersions.js'
import { DraftStatusBadge, useDraftEditorShortcuts } from './DraftEntityBadge.js'
import {
  AGENT_SECTIONS,
  agentSourceKey,
  defaultDraft,
  draftFieldsOf,
  sectionChanged,
  type AgentSection,
} from './model.js'

/** 另一种语言是否填了名称或描述：只在打开 / 切换 Agent 时用来决定是否展开。 */
const hasOtherLanguage = (fields: AgentDraftFields, language: 'zh-CN' | 'en-US'): boolean =>
  (fields.name[language] ?? '') !== '' || (fields.description[language] ?? '') !== ''

export interface AgentEditorProps {
  /** 打开时载入的 Agent；新草稿为 undefined。 */
  readonly agentId: string | undefined
  readonly initial?: AgentDetail | undefined
  readonly onBack: () => void
  readonly onOpenAgent?: ((agentId: string) => void) | undefined
  readonly onChanged: () => void
}

export function AgentEditor({
  agentId,
  initial,
  onBack,
  onOpenAgent,
  onChanged,
}: AgentEditorProps) {
  const { t, i18n } = useTranslation('agents')
  const store = useSessionStoreApi()
  const settings = useSessionStore((s) => s.settings)
  const [currentId, setCurrentId] = useState<string | undefined>(agentId)
  const [detail, setDetail] = useState<AgentDetail | undefined>(initial)
  const [fields, setFields] = useState<AgentDraftFields | undefined>(undefined)
  const [baseline, setBaseline] = useState<AgentDraftFields | undefined>(undefined)
  const [validation, setValidation] = useState<AgentValidationResult | undefined>(undefined)
  const [section, setSection] = useState<AgentSection>('basic')
  const [view, setView] = useState<AgentEditorView>('edit')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [showOtherLanguage, setShowOtherLanguage] = useState(false)
  const currentLanguage = i18n.language.startsWith('zh') ? 'zh-CN' : 'en-US'
  const otherLanguage = currentLanguage === 'zh-CN' ? 'en-US' : 'zh-CN'
  const dirty = useMemo(
    () =>
      fields !== undefined &&
      baseline !== undefined &&
      fields !== baseline &&
      JSON.stringify(fields) !== JSON.stringify(baseline),
    [fields, baseline],
  )

  useEffect(() => {
    setCurrentId(agentId)
  }, [agentId])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const loaded = agentId ? await store.getState().getAgent(agentId) : undefined
      if (cancelled) return
      setDetail(loaded)
      const next = loaded?.draft
        ? draftFieldsOf(loaded.draft)
        : loaded?.published
          ? draftFieldsOf(loaded.published)
          : defaultDraft()
      setFields(next)
      setBaseline(next)
      setValidation(loaded?.validation)
      setShowOtherLanguage(hasOtherLanguage(next, otherLanguage))
    }
    void load()
    return () => {
      cancelled = true
    }
    // store 是稳定的 API 集合，按 agentId 载入
  }, [agentId])

  const archived = detail?.archived === true
  const readonly = detail?.source === 'builtin' || detail?.source === 'project' || archived
  const published = detail?.published
  const dirtySections = useMemo(() => {
    if (!fields || !baseline) return new Set<AgentSection>()
    return new Set(AGENT_SECTIONS.filter((id) => sectionChanged(baseline, fields, id)))
  }, [fields, baseline])

  const save = useCallback(async (): Promise<boolean> => {
    if (!fields || readonly || saving) return false
    setSaving(true)
    const next = await store
      .getState()
      .saveAgentDraft({ ...fields, ...(currentId ? { id: currentId } : {}) })
    setSaving(false)
    if (!next) return false
    setCurrentId(next.agentId)
    setDetail(next)
    const saved = next.draft ? draftFieldsOf(next.draft) : fields
    setFields(saved)
    setBaseline(saved)
    setValidation(next.validation)
    setSavedAt(true)
    onChanged()
    return true
  }, [currentId, fields, onChanged, readonly, saving, store])

  const leave = async (saveFirst: boolean | 'discard') => {
    if (saveFirst === true) {
      const ok = await save()
      if (!ok) return
    }
    setConfirmLeave(false)
    onBack()
  }

  const back = () => {
    if (dirty) setConfirmLeave(true)
    else onBack()
  }

  useDraftEditorShortcuts({ onSave: save, onBack: back })

  const publish = async () => {
    const id = currentId ?? detail?.agentId
    if (!id) return
    setBusy(true)
    if (dirty) {
      const saved = fields ? await store.getState().saveAgentDraft({ ...fields, id }) : undefined
      if (!saved) {
        setBusy(false)
        return
      }
      setCurrentId(saved.agentId)
      setDetail(saved)
      const savedFields = saved.draft ? draftFieldsOf(saved.draft) : fields!
      setFields(savedFields)
      setBaseline(savedFields)
    }
    const next = await store.getState().publishAgent(id)
    setBusy(false)
    setConfirmPublish(false)
    if (!next) return
    setCurrentId(next.agentId)
    setDetail(next)
    const publishedFields = next.draft
      ? draftFieldsOf(next.draft)
      : next.published
        ? draftFieldsOf(next.published)
        : fields
    if (publishedFields) {
      setFields(publishedFields)
      setBaseline(publishedFields)
    }
    onChanged()
  }

  const duplicate = async () => {
    const id = currentId ?? detail?.agentId
    if (!id) return
    setBusy(true)
    const next = await store.getState().duplicateAgent(id)
    setBusy(false)
    if (!next) return
    onChanged()
    if (onOpenAgent) onOpenAgent(next.agentId)
    else onBack()
  }

  const openSource = () => {
    const projectId = detail?.projectId
    const filePath = detail?.filePath
    if (projectId === undefined || filePath === undefined) return
    void getMainApi()?.request('fs.reveal', { projectId, path: filePath })
  }

  const exportAgent = async () => {
    const id = currentId ?? detail?.agentId
    if (!id) return
    const markdown = await store.getState().exportAgent(id)
    if (markdown === undefined) return
    const blob = new Blob([markdown], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${id.replace(/[^\w.-]+/g, '-')}.md`
    link.click()
    URL.revokeObjectURL(url)
  }

  const archive = async () => {
    const id = currentId ?? detail?.agentId
    if (!id) return
    setConfirmArchive(false)
    setBusy(true)
    const next = await store.getState().archiveAgent(id)
    setBusy(false)
    if (!next) return
    setDetail(next)
    onChanged()
    onBack()
  }

  const unarchive = async () => {
    const id = currentId ?? detail?.agentId
    if (!id) return
    setBusy(true)
    const next = await store.getState().unarchiveAgent(id)
    setBusy(false)
    if (!next) return
    setDetail(next)
    onChanged()
  }

  const remove = async () => {
    const id = currentId ?? detail?.agentId
    if (!id) return
    setConfirmDelete(false)
    setBusy(true)
    const deleted = await store.getState().deleteAgent(id)
    setBusy(false)
    if (!deleted) return
    onChanged()
    onBack()
  }

  if (!fields) {
    return (
      <div className="mx-auto flex max-w-[860px] flex-col gap-4 px-8 pt-8">
        <p className="text-ui text-muted">{t('page.title')}</p>
      </div>
    )
  }

  const providers = settings?.providers ?? []
  const models = providers.flatMap((provider) =>
    provider.models.map((model) => ({
      ref: { providerId: provider.id, modelId: model.id },
      label: `${provider.displayName} · ${model.displayName ?? model.id}`,
      contextWindow: model.contextWindow,
    })),
  )
  const primary = fields.model.mode === 'fixed' ? fields.model.primary : undefined
  const contextWindow =
    models.find(
      (m) => m.ref.providerId === primary?.providerId && m.ref.modelId === primary?.modelId,
    )?.contextWindow ?? 128_000
  const nextVersion = (published?.version ?? 0) + 1
  const title = fields.name[currentLanguage] || t('editor.untitled')

  const moreActions = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={t('editor.more')} size="icon-sm" disabled={busy}>
          <MoreHorizontal />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={busy} onSelect={() => void duplicate()}>
          <Copy />
          {t('editor.duplicate')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={busy} onSelect={() => void exportAgent()}>
          <Download />
          {t('editor.export')}
        </DropdownMenuItem>
        {detail?.archived !== true && detail?.source !== 'project' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={busy} onSelect={() => setConfirmArchive(true)}>
              <Archive />
              {t('editor.archive')}
            </DropdownMenuItem>
          </>
        )}
        {detail !== undefined && detail.source !== 'project' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem tone="danger" disabled={busy} onSelect={() => setConfirmDelete(true)}>
              <Trash2 />
              {t('editor.delete')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b-hairline border-hair px-8 py-3">
        <Button variant="ghost" size="sm" className="shrink-0" onClick={back}>
          <ArrowLeft />
          {t('action.back')}
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <AgentAvatar icon={fields.icon} color={fields.color} size={26} />
          <h2 className="min-w-0 truncate text-ui font-medium text-fg">{title}</h2>
          {published && detail?.source !== 'builtin' && (
            <Badge shape="pill" size="md" className="tabular">
              {t('version', { version: published.version })}
            </Badge>
          )}
          {detail?.source && (
            <Badge shape="pill" size="md">
              {t(`source.${agentSourceKey(detail.source)}`)}
            </Badge>
          )}
          <DraftStatusBadge
            status={archived ? 'archived' : dirty ? 'dirty' : published ? 'published' : 'draft'}
            label={
              archived
                ? t('status.archived')
                : dirty
                  ? t('status.dirty')
                  : published
                    ? t('status.published')
                    : t('status.draft')
            }
          />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {savedAt && !dirty && <Check aria-label={t('editor.saved')} className="size-4 text-ok" />}
          {detail?.source === 'project' ? (
            <>
              <Button variant="secondary" size="sm" disabled={busy} onClick={openSource}>
                <FolderOpen />
                {t('editor.openSource')}
              </Button>
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void duplicate()}>
                <Copy />
                {t('editor.duplicateAsNew')}
              </Button>
            </>
          ) : detail?.source === 'builtin' ? (
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void duplicate()}>
              <Copy />
              {t('editor.duplicateAsNew')}
            </Button>
          ) : detail?.archived ? (
            <>
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void unarchive()}>
                <Upload />
                {t('editor.unarchive')}
              </Button>
              {moreActions}
            </>
          ) : (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={saving || !dirty}
                onClick={() => void save()}
              >
                <Save />
                {t('editor.save')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={busy || validation?.ok === false}
                onClick={() => setConfirmPublish(true)}
              >
                {t('editor.publishVersion', { version: nextVersion })}
              </Button>
              {moreActions}
            </>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="overflow-y-auto px-6 py-5">
          <SectionNav
            section={section}
            onSelect={setSection}
            baseline={baseline!}
            fields={fields}
            validation={validation}
            view={view}
            onView={setView}
          />
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto">
          <fieldset
            disabled={readonly}
            className="mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-5 border-0 px-6 py-5"
          >
            {readonly && (
              <p className="rounded-card bg-sunk px-3.5 py-2.5 text-note text-muted">
                {t(
                  detail?.source === 'project'
                    ? 'editor.projectReadonly'
                    : archived
                      ? 'editor.archivedReadonly'
                      : 'editor.readonly',
                )}
              </p>
            )}
            {view === 'versions' && detail && (
              <AgentVersions
                agentId={currentId ?? detail.agentId}
                readonly={readonly}
                onRestore={async (next) => {
                  setDetail(next)
                  setCurrentId(next.agentId)
                  const restored = next.draft ? draftFieldsOf(next.draft) : fields
                  setFields(restored)
                  setBaseline(restored)
                  setValidation(next.validation)
                  setView('edit')
                  onChanged()
                }}
              />
            )}
            {view === 'effective' && detail && (
              <AgentEffectiveConfig agentId={currentId ?? detail.agentId} />
            )}
            {view === 'edit' && section === 'basic' && (
              <BasicSection
                fields={fields}
                onChange={setFields}
                validation={validation}
                currentLanguage={currentLanguage}
                otherLanguage={otherLanguage}
                showOtherLanguage={showOtherLanguage}
                onToggleOtherLanguage={() => setShowOtherLanguage((value) => !value)}
              />
            )}
            {view === 'edit' && section === 'instructions' && (
              <InstructionsSection
                fields={fields}
                onChange={setFields}
                validation={validation}
                contextWindow={contextWindow}
              />
            )}
            {view === 'edit' && section === 'model' && (
              <ModelSection
                fields={fields}
                onChange={setFields}
                validation={validation}
                models={models}
              />
            )}
            {view === 'edit' && section === 'capabilities' && (
              <CapabilitiesSection fields={fields} onChange={setFields} validation={validation} />
            )}
            {view === 'edit' && section === 'permissions' && (
              <PermissionsSection fields={fields} onChange={setFields} />
            )}
            {view === 'edit' && section === 'delegation' && (
              <DelegationSection
                fields={fields}
                currentId={currentId}
                onChange={setFields}
                validation={validation}
              />
            )}
            {view === 'edit' && section === 'limits' && (
              <LimitsSection fields={fields} onChange={setFields} />
            )}
            {view === 'edit' && section === 'context' && (
              <ContextSection fields={fields} onChange={setFields} />
            )}
            {view === 'edit' && section === 'memory' && <MemorySection fields={fields} />}
            {dirtySections.size > 0 && view === 'edit' && (
              <p className="sr-only">{t('section.pending')}</p>
            )}
          </fieldset>
        </div>
      </div>

      <Dialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <DialogContent>
          <DialogTitle>{t('editor.leave.title')}</DialogTitle>
          <DialogDescription>{t('editor.leave.description')}</DialogDescription>
          <DialogFooter className="grid-cols-1">
            <Button variant="primary" onClick={() => void leave(true)}>
              {t('editor.leave.save')}
            </Button>
            <Button variant="secondary" onClick={() => void leave('discard')}>
              {t('editor.leave.discard')}
            </Button>
            <DialogClose asChild>
              <Button variant="ghost">{t('editor.leave.cancel')}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmPublish}
        onOpenChange={setConfirmPublish}
        title={t('publish.title')}
        description={
          published
            ? t('publish.changes', {
                version: published.version,
                fields:
                  dirtySections.size > 0
                    ? [...dirtySections].map((id) => t(`section.${id}`)).join('、')
                    : t('publish.noChanges'),
              })
            : t('publish.first')
        }
        cancelLabel={t('editor.leave.cancel')}
        confirmLabel={t('publish.confirm')}
        confirmDisabled={busy}
        onConfirm={publish}
      >
        {(validation?.warnings.length ?? 0) > 0 && (
          <div className="mt-3">
            <p className="text-note font-medium text-warn">{t('publish.warnings')}</p>
            <Issues list={validation!.warnings} tone="warn" />
          </div>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        title={t('archive.title')}
        description={t('archive.description')}
        cancelLabel={t('editor.leave.cancel')}
        confirmLabel={t('archive.confirm')}
        confirmDisabled={busy}
        onConfirm={archive}
      >
        {dirty && <p className="mt-3 text-note text-warn">{t('archive.dirty')}</p>}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        tone="danger"
        title={t('delete.title')}
        description={t('delete.description')}
        cancelLabel={t('editor.leave.cancel')}
        confirmLabel={t('delete.confirm')}
        confirmDisabled={busy}
        onConfirm={remove}
      >
        {dirty && <p className="mt-3 text-note text-warn">{t('archive.dirty')}</p>}
      </ConfirmDialog>
    </div>
  )
}
