/**
 * 团队模板编辑器（M7-09，多 Agent 协作 §15）：基本信息、主控与成员、协作模式、校验、发布。
 * 各表单分组拆在 `./TeamSections.tsx`。
 */
import {
  Archive,
  ArrowLeft,
  Check,
  Copy,
  Download,
  MoreHorizontal,
  Save,
  Upload,
  UsersRound,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDefinition, AgentTeamDetail, TeamDraftFields } from '@cairn/protocol'
import { DraftStatusBadge, useDraftEditorShortcuts } from '../agents/DraftEntityBadge.js'
import { localized } from '../agents/model.js'
import { SettingsCard } from '../settings/Field.js'
import { useSessionStore } from '../store-context.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '../ui/index.js'
import {
  defaultTeamDraft,
  normalizeTeamFields,
  referencedAgents,
  sameTeamFields,
  teamFieldsOf,
  teamIssues,
  validateTeamFields,
} from './model.js'
import {
  IssueList,
  TeamBasicSection,
  TeamMembersSection,
  TeamPatternSection,
} from './TeamSections.js'
import { TeamOriginBadge } from './TeamTemplatesMarket.js'
import { TeamVersions } from './TeamVersions.js'

export function TeamEditor({
  teamId,
  onBack,
  onChanged,
  onOpenTeam,
}: {
  readonly teamId: string | undefined
  readonly onBack: () => void
  readonly onChanged: () => void
  readonly onOpenTeam: (teamId: string) => void
}) {
  const { t, i18n } = useTranslation('teams')
  const agents = useSessionStore((s) => s.agents)
  const refreshAgents = useSessionStore((s) => s.refreshAgents)
  const getTeam = useSessionStore((s) => s.getTeam)
  const saveTeamDraft = useSessionStore((s) => s.saveTeamDraft)
  const publishTeam = useSessionStore((s) => s.publishTeam)
  const archiveTeam = useSessionStore((s) => s.archiveTeam)
  const unarchiveTeam = useSessionStore((s) => s.unarchiveTeam)
  const exportTeam = useSessionStore((s) => s.exportTeam)
  const getAgent = useSessionStore((s) => s.getAgent)

  const [initialFields] = useState<TeamDraftFields | undefined>(() =>
    teamId === undefined ? defaultTeamDraft(agents) : undefined,
  )
  const [currentId, setCurrentId] = useState<string | undefined>(teamId)
  const [detail, setDetail] = useState<AgentTeamDetail | undefined>()
  const [fields, setFields] = useState<TeamDraftFields | undefined>(initialFields)
  const [baseline, setBaseline] = useState<TeamDraftFields | undefined>(initialFields)
  const [loading, setLoading] = useState(teamId !== undefined)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [savedAt, setSavedAt] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [definitions, setDefinitions] = useState<Readonly<Record<string, AgentDefinition>>>({})
  const [pendingAgents, setPendingAgents] = useState(0)
  const requestedAgents = useRef(new Set<string>())

  useEffect(() => {
    void refreshAgents({ includeArchived: true })
  }, [refreshAgents])

  useEffect(() => {
    if (teamId === undefined) return
    let cancelled = false
    setLoading(true)
    void getTeam(teamId).then((next) => {
      if (cancelled) return
      setLoading(false)
      if (!next) return
      const restored = teamFieldsOf(next)
      if (!restored) return
      setDetail(next)
      setCurrentId(next.teamId)
      setFields(restored)
      setBaseline(restored)
    })
    return () => {
      cancelled = true
    }
  }, [getTeam, teamId])

  const refsKey = fields ? referencedAgents(fields).join('\n') : ''
  useEffect(() => {
    const ids = (refsKey === '' ? [] : refsKey.split('\n')).filter(
      (agentId) => !requestedAgents.current.has(agentId),
    )
    if (ids.length === 0) return
    for (const agentId of ids) requestedAgents.current.add(agentId)
    setPendingAgents((count) => count + ids.length)
    void Promise.all(ids.map(async (agentId) => ({ agentId, detail: await getAgent(agentId) })))
      .then((entries) => {
        setDefinitions((previous) => {
          const next = { ...previous }
          for (const entry of entries) {
            if (entry.detail?.published) next[entry.agentId] = entry.detail.published
          }
          return next
        })
      })
      .finally(() => setPendingAgents((count) => Math.max(0, count - ids.length)))
  }, [getAgent, refsKey])

  const localValidation = useMemo(
    () => (fields ? validateTeamFields(fields, definitions) : undefined),
    [definitions, fields],
  )
  const validation = pendingAgents === 0 ? localValidation : detail?.validation
  const dirty = fields !== undefined && baseline !== undefined && !sameTeamFields(fields, baseline)
  const published = detail?.published
  const archived = detail?.archived === true
  const readonlyTeam = detail?.source !== 'user' && detail?.source !== undefined
  const readonly = archived || readonlyTeam
  const status = archived ? 'archived' : dirty ? 'dirty' : published ? 'published' : 'draft'
  const nextVersion = (published?.version ?? 0) + 1
  const title =
    fields === undefined
      ? t('editor.untitled')
      : localized(fields.name, i18n.language, t('editor.untitled'))

  const change = useCallback((patch: Partial<TeamDraftFields>) => {
    setFields((current) =>
      current === undefined ? current : normalizeTeamFields({ ...current, ...patch }),
    )
  }, [])

  const save = useCallback(async (): Promise<string | undefined> => {
    if (!fields || saving || archived || readonlyTeam) return undefined
    setSaving(true)
    const next = await saveTeamDraft({
      ...fields,
      ...(currentId === undefined ? {} : { id: currentId }),
    })
    setSaving(false)
    if (!next) return undefined
    setCurrentId(next.teamId)
    setDetail(next)
    const saved = teamFieldsOf(next) ?? fields
    setFields(saved)
    setBaseline(saved)
    setSavedAt(true)
    onChanged()
    return next.teamId
  }, [archived, readonlyTeam, currentId, fields, onChanged, saveTeamDraft, saving])

  const leave = async (saveFirst: boolean | 'discard') => {
    if (saveFirst === true) {
      const id = await save()
      if (id === undefined) return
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
    setBusy(true)
    let id = currentId
    if (id === undefined || dirty || detail?.draft === undefined) {
      const saved = fields
        ? await saveTeamDraft({ ...fields, ...(id === undefined ? {} : { id }) })
        : undefined
      if (!saved) {
        setBusy(false)
        return
      }
      id = saved.teamId
      setCurrentId(id)
      setDetail(saved)
      const nextFields = teamFieldsOf(saved) ?? fields
      if (nextFields) {
        setFields(nextFields)
        setBaseline(nextFields)
      }
    }
    if (id === undefined) {
      setBusy(false)
      return
    }
    const next = await publishTeam(id)
    setBusy(false)
    setConfirmPublish(false)
    if (!next) return
    setCurrentId(next.teamId)
    setDetail(next)
    const publishedFields = teamFieldsOf(next)
    if (publishedFields) {
      setFields(publishedFields)
      setBaseline(publishedFields)
    }
    setSavedAt(true)
    onChanged()
  }

  const archive = async () => {
    if (currentId === undefined) return
    setConfirmArchive(false)
    setBusy(true)
    const next = await archiveTeam(currentId)
    setBusy(false)
    if (!next) return
    setDetail(next)
    onChanged()
    onBack()
  }

  const unarchive = async () => {
    if (currentId === undefined) return
    setBusy(true)
    const next = await unarchiveTeam(currentId)
    setBusy(false)
    if (!next) return
    setDetail(next)
    onChanged()
  }

  const duplicate = async () => {
    if (!fields) return
    setBusy(true)
    const next = await saveTeamDraft({
      ...fields,
      name: {
        'zh-CN': `${localized(fields.name, 'zh-CN', t('editor.untitled'))} 副本`,
        'en-US': `${localized(fields.name, 'en-US', 'Team')} copy`,
      },
    })
    setBusy(false)
    if (!next) return
    onChanged()
    onOpenTeam(next.teamId)
  }

  const exportPlugin = async () => {
    if (currentId === undefined) return
    const json = await exportTeam(currentId)
    if (json === undefined) return
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${currentId.replace(/[^\w.-]+/g, '-')}.team.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  const restoreVersion = async (version: number): Promise<boolean> => {
    if (currentId === undefined) return false
    const versionDetail = await getTeam(currentId, version)
    const restored = versionDetail
      ? teamFieldsOf({ published: versionDetail.published })
      : undefined
    if (!restored) return false
    const saved = await saveTeamDraft({ ...restored, id: currentId })
    if (!saved) return false
    setDetail(saved)
    const next = teamFieldsOf(saved) ?? restored
    setFields(next)
    setBaseline(next)
    setSavedAt(true)
    onChanged()
    return true
  }

  if (loading || fields === undefined) {
    return (
      <div className="flex w-full flex-col gap-5">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft />
            {t('editor.back')}
          </Button>
        </div>
        <p className="text-ui text-muted">
          {loading ? t('editor.loading') : t('editor.loadFailed')}
        </p>
      </div>
    )
  }

  const invalid = validation?.ok === false || pendingAgents > 0

  return (
    <div className="flex w-full flex-col gap-5">
      <header className="flex flex-wrap items-center gap-2 border-b-[0.5px] border-hair pb-3">
        <Button variant="ghost" size="sm" className="shrink-0" onClick={back}>
          <ArrowLeft />
          {t('editor.back')}
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            aria-hidden
            className="grid size-7 shrink-0 place-items-center rounded-[9px] bg-accent-soft text-accent shadow-hair [&_svg]:size-4"
          >
            <UsersRound />
          </span>
          <h2 className="min-w-0 truncate text-ui font-medium text-fg">{title}</h2>
          {published && (
            <Badge shape="pill" size="md" className="tabular">
              {t('version', { version: published.version })}
            </Badge>
          )}
          <TeamOriginBadge source={detail?.source ?? 'user'} />
          <DraftStatusBadge status={status} label={t(`status.${status}`)} />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {savedAt && !dirty && <Check aria-label={t('editor.saved')} className="size-4 text-ok" />}
          {archived ? (
            <>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void duplicate()}>
                <Copy />
                {t('editor.duplicate')}
              </Button>
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void unarchive()}>
                <Upload />
                {t('editor.unarchive')}
              </Button>
            </>
          ) : readonlyTeam ? (
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void duplicate()}>
              <Copy />
              {t('editor.duplicate')}
            </Button>
          ) : (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  saving || fields.coordinator === '' || (currentId !== undefined && !dirty)
                }
                onClick={() => void save()}
              >
                <Save />
                {t('editor.save')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={busy || saving || invalid || fields.coordinator === ''}
                onClick={() => setConfirmPublish(true)}
              >
                {t('editor.publish', { version: nextVersion })}
              </Button>
              {currentId !== undefined && (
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
                    {published && !readonlyTeam && (
                      <DropdownMenuItem disabled={busy} onSelect={() => void exportPlugin()}>
                        <Download />
                        {t('editor.exportPlugin')}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={busy} onSelect={() => setConfirmArchive(true)}>
                      <Archive />
                      {t('editor.archive')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          )}
        </div>
      </header>

      {readonly && (
        <p className="text-note text-muted">
          {t(readonlyTeam ? 'editor.pluginHint' : 'editor.archivedHint')}
        </p>
      )}

      <fieldset disabled={readonly} className="flex w-full min-w-0 flex-col gap-5">
        {teamIssues(validation, 'basic', 'errors').length === 0 &&
          teamIssues(validation, 'members', 'errors').length === 0 &&
          teamIssues(validation, 'pattern', 'errors').length === 0 &&
          !dirty &&
          published && <p className="text-note text-muted">{t('editor.noChanges')}</p>}

        <TeamBasicSection fields={fields} validation={validation} onChange={change} />
        <TeamMembersSection
          fields={fields}
          agents={agents}
          validation={validation}
          onChange={change}
        />
        <TeamPatternSection
          fields={fields}
          agents={agents}
          validation={validation}
          onChange={change}
        />

        {currentId !== undefined && (
          <TeamVersions
            key={detail?.published?.version ?? 0}
            teamId={currentId}
            current={fields}
            readonly={readonly}
            onRestore={restoreVersion}
          />
        )}

        <SettingsCard className="gap-2 bg-sunk/60 py-4">
          <p className="text-note leading-relaxed text-muted">{t('editor.footer')}</p>
        </SettingsCard>
      </fieldset>

      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title={t('editor.leave.title')}
        description={t('editor.leave.description')}
        cancelLabel={t('editor.leave.cancel')}
        secondaryAction={{ label: t('editor.leave.discard'), onClick: () => leave('discard') }}
        confirmLabel={t('editor.leave.save')}
        confirmDisabled={saving}
        onConfirm={() => leave(true)}
      />

      <ConfirmDialog
        open={confirmPublish}
        onOpenChange={setConfirmPublish}
        title={t('editor.publishConfirm.title', { version: nextVersion })}
        description={t('editor.publishConfirm.description', { count: fields.members.length + 1 })}
        cancelLabel={t('editor.leave.cancel')}
        confirmLabel={t('editor.publishConfirm.confirm')}
        confirmDisabled={busy}
        onConfirm={publish}
      >
        {validation && validation.warnings.length > 0 && (
          <div className="mt-3">
            <p className="text-note font-medium text-warn">{t('editor.publishConfirm.warnings')}</p>
            <IssueList issues={validation.warnings} tone="warn" />
          </div>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        title={t('editor.archiveConfirm.title')}
        description={t('editor.archiveConfirm.description')}
        cancelLabel={t('editor.archiveConfirm.cancel')}
        confirmLabel={t('editor.archiveConfirm.confirm')}
        confirmDisabled={busy}
        onConfirm={archive}
      >
        {dirty && <p className="text-note text-warn">{t('editor.archiveConfirm.dirty')}</p>}
      </ConfirmDialog>
    </div>
  )
}
