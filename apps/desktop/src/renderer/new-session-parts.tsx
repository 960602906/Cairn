/** 新对话页的问候、输入工具栏与建议提示词（M11-06 从 NewSession.tsx 拆出）。 */
import { ArrowUp, GitBranch, Paperclip } from 'lucide-react'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AgentSummary,
  AgentTeamSummary,
  ModelRef,
  ProviderConfig,
  SessionSummary,
} from '@cairn/protocol'
import { AgentPicker } from './agents/AgentPicker.js'
import { ModeMenu } from './Composer.js'
import type { PendingAttachment } from './composer-attachments.js'
import { ModelPicker } from './ModelPicker.js'
import { Button } from './ui/index.js'
import { writeNewSessionModel } from './composer-drafts.js'

/** 问候语按小时分段的类型。 */
export type GreetingPeriod = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night'

export function NewSessionGreeting({
  period,
  sessionOnlyNotice,
  dropNotice,
  settingsLoaded,
  hasModel,
  onOpenSettings,
}: {
  readonly period: GreetingPeriod
  readonly sessionOnlyNotice: string | false
  readonly dropNotice: string | null
  readonly settingsLoaded: boolean
  readonly hasModel: boolean
  readonly onOpenSettings: ((section: 'providers') => void) | undefined
}) {
  const { t } = useTranslation('session')
  return (
    <>
      <h2 className="text-center text-display leading-[1.2] font-semibold tracking-[-0.02em] text-fg">
        {t(`new.greeting.${period}`)}
      </h2>
      {sessionOnlyNotice && (
        <p role="status" className="mt-4 px-1 text-center text-note text-muted">
          {t(`composer.command.${sessionOnlyNotice}.needsSession`, {
            defaultValue: t('composer.command.needsSession', { command: sessionOnlyNotice }),
          })}
        </p>
      )}
      {dropNotice && (
        <p role="status" className="mt-4 px-1 text-center text-note text-muted">
          {t(dropNotice)}
        </p>
      )}
      {settingsLoaded && !hasModel && (
        <div
          role="status"
          className="mx-auto mt-4 flex max-w-[560px] flex-col items-center gap-2 rounded-card border-hairline border-hair2 bg-raise px-4 py-3 text-center"
        >
          <p className="text-note font-medium text-fg">{t('new.noModel.title')}</p>
          <p className="text-note leading-normal text-muted">{t('new.noModel.hint')}</p>
          {onOpenSettings !== undefined && (
            <Button size="sm" variant="primary" onClick={() => onOpenSettings('providers')}>
              {t('new.noModel.configure')}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

export interface NewSessionToolbarProps {
  readonly selectedAgent: AgentSummary | undefined
  readonly selectedTeam: AgentTeamSummary | undefined
  readonly agentPickerOpen: boolean
  readonly onAgentPickerOpenChange: (open: boolean) => void
  readonly textarea: RefObject<HTMLTextAreaElement | null>
  readonly onSelectAgent: (agent: AgentSummary) => void
  readonly onSelectTeam: (team: AgentTeamSummary) => void
  readonly onManageAgents: (() => void) | undefined
  readonly onManageTeams: (() => void) | undefined
  readonly planMode: boolean
  readonly goalMode: boolean
  readonly worktree: boolean
  readonly onTogglePlan: () => void
  readonly onToggleGoal: () => void
  readonly onToggleWorktree: () => void
  readonly fileInput: RefObject<HTMLInputElement | null>
  readonly onAddAttachments: (files: readonly File[]) => void
  readonly providers: readonly ProviderConfig[]
  readonly model: ModelRef | undefined
  readonly fixedModel: ModelRef | undefined
  readonly hasModel: boolean
  readonly modelMenuOpen: boolean
  readonly onModelMenuOpenChange: (open: boolean) => void
  readonly onSelectModel: (model: ModelRef) => void
  readonly projectPath: string
  readonly busy: boolean
  readonly text: string
  readonly attachments: readonly PendingAttachment[]
  readonly onSubmit: () => void
}

/** 输入框下方：Agent / 团队、计划与目标模式、附件、模型与发送。 */
export function NewSessionToolbar({
  selectedAgent,
  selectedTeam,
  agentPickerOpen,
  onAgentPickerOpenChange,
  textarea,
  onSelectAgent,
  onSelectTeam,
  onManageAgents,
  onManageTeams,
  planMode,
  goalMode,
  worktree,
  onTogglePlan,
  onToggleGoal,
  onToggleWorktree,
  fileInput,
  onAddAttachments,
  providers,
  model,
  fixedModel,
  hasModel,
  modelMenuOpen,
  onModelMenuOpenChange,
  onSelectModel,
  projectPath,
  busy,
  text,
  attachments,
  onSubmit,
}: NewSessionToolbarProps) {
  const { t } = useTranslation('session')
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1">
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void onAddAttachments(files)
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('input.attachment.add')}
        title={t('input.attachment.add')}
        onClick={() => fileInput.current?.click()}
      >
        <Paperclip />
      </Button>
      <AgentPicker
        agent={
          selectedAgent === undefined
            ? undefined
            : { id: selectedAgent.agentId, version: selectedAgent.version }
        }
        team={selectedTeam}
        open={agentPickerOpen}
        onOpenChange={onAgentPickerOpenChange}
        planMode={planMode}
        goalMode={goalMode}
        onSelectMode={(nextMode) => {
          if (nextMode === 'plan') {
            if (!planMode) onTogglePlan()
          } else if (nextMode === 'goal') {
            if (!goalMode) onToggleGoal()
          } else {
            if (planMode) onTogglePlan()
            if (goalMode) onToggleGoal()
          }
        }}
        returnFocus={() => textarea.current?.focus()}
        onSelect={(next) => onSelectAgent(next)}
        onSelectTeam={(next) => onSelectTeam(next)}
        onManage={onManageAgents}
        onManageTeams={onManageTeams}
      />
      <ModeMenu returnFocus={() => textarea.current?.focus()} />
      <Button
        type="button"
        variant={worktree ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={worktree}
        aria-label={t('new.worktree.label')}
        title={t('new.worktree.title')}
        onClick={onToggleWorktree}
        className={
          worktree
            ? 'gap-1 px-2 text-note text-accent ring-1 ring-accent/40'
            : 'gap-1 px-2 text-note'
        }
      >
        <GitBranch className="size-3.5" />
        <span>{t('new.worktree.label')}</span>
      </Button>
      <div className="ml-auto flex min-w-0 items-center gap-1">
        <ModelPicker
          providers={providers}
          model={model}
          fixed={fixedModel !== undefined}
          disabled={fixedModel !== undefined || !hasModel}
          open={modelMenuOpen}
          onOpenChange={onModelMenuOpenChange}
          returnFocus={() => textarea.current?.focus()}
          onSelect={(next) => {
            onSelectModel(next)
            writeNewSessionModel(projectPath.trim(), next)
          }}
        />
        <button
          type="button"
          aria-label={t('input.send')}
          title={t('input.send')}
          disabled={
            busy ||
            projectPath.trim() === '' ||
            (text.trim() === '' && attachments.length === 0) ||
            model === undefined
          }
          onClick={onSubmit}
          className="flex size-8 shrink-0 items-center justify-center rounded-card bg-ink text-ink-fg outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-25"
        >
          <ArrowUp className="size-4" />
        </button>
      </div>
    </div>
  )
}

export function NewSessionSuggestions({
  suggestions,
  busy,
  onPick,
  recentSessions,
  onContinueSession,
}: {
  readonly suggestions: readonly string[]
  readonly busy: boolean
  readonly onPick: (suggestion: string) => void
  readonly recentSessions: readonly SessionSummary[]
  readonly onContinueSession: ((sessionId: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  return (
    <>
      {/* 建议提示词：点一下填进输入框，用户可以改写或补充后再发送。 */}
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            disabled={busy}
            onClick={() => onPick(suggestion)}
            className="rounded-full bg-raise px-3.5 py-1.5 text-note text-muted shadow-hair outline-none transition-colors hover:bg-sunk2 hover:text-fg2 focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40"
          >
            {suggestion}
          </button>
        ))}
      </div>
      {recentSessions.length > 0 && onContinueSession !== undefined && (
        <p className="mt-8 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-note text-faint">
          <span>{tc('action.continue')}</span>
          {recentSessions.map((session, index) => (
            <span key={session.sessionId} className="inline-flex items-center gap-2">
              {index > 0 && <span aria-hidden>·</span>}
              <button
                type="button"
                disabled={busy}
                onClick={() => onContinueSession(session.sessionId)}
                className="max-w-[min(100vw-4rem,240px)] truncate text-fg2 outline-none transition-colors hover:text-fg focus-visible:underline disabled:opacity-40"
              >
                {session.title.trim() === '' ? t('title.untitled') : session.title}
              </button>
            </span>
          ))}
        </p>
      )}
    </>
  )
}
