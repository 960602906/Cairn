/** 输入框表单（M11-06 从 Composer.tsx 拆出）：拖入/粘贴、附件、文本框与工具栏。 */
import { ArrowUp, Paperclip, Square } from 'lucide-react'
import { useId, type FormEvent, type MutableRefObject, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AgentDefinitionRef,
  GithubItemContext,
  ModelRef,
  ProviderConfig,
  ReasoningEffort,
} from '@cairn/protocol'
import type { SessionView } from '@cairn/core'
import { AgentPicker } from './agents/AgentPicker.js'
import {
  droppedAttachmentFiles,
  pastedAttachmentFiles,
  type PendingAttachment,
} from './composer-attachments.js'
import type { AvailableComposerCommand } from './composer-shared.js'
import { ComposerAttachments } from './ComposerAttachments.js'
import { GithubContextChips } from './ComposerGithubContext.js'
import { COMMAND_LIST_ID, commandOptionId } from './ComposerCommandList.js'
import { ComposerHighlight } from './ComposerHighlight.js'
import { MENTION_LIST_ID, type useMentionMenu } from './ComposerMentions.js'
import { ContextUsage } from './composer/ContextUsage.js'
import { ComposerSuggestion } from './composer/ComposerSuggestion.js'
import { ModeMenu } from './composer/ModeMenu.js'
import {
  FILE_DRAG_TYPE,
  draggedFile,
  externalDroppedFiles,
  pastedFilePaths,
  type ExternalFile,
} from './file-drag.js'
import { ModelPicker } from './ModelPicker.js'
import { Button, cn } from './ui/index.js'
import type { CommandNotice } from './composer-model.js'
import { useComposerPlaceholder } from './composer-placeholder.js'

export interface ComposerFormProps {
  readonly mention: ReturnType<typeof useMentionMenu>
  readonly commandPanelOpen: boolean
  readonly filteredCommands: readonly AvailableComposerCommand[]
  readonly activeCommandIndex: number
  readonly submit: (event: FormEvent<HTMLFormElement>) => void
  readonly textarea: RefObject<HTMLTextAreaElement | null>
  readonly sending: boolean
  readonly setDragging: (dragging: boolean) => void
  readonly dragging: boolean
  readonly insertReference: (path: string, kind: 'file' | 'dir') => void
  readonly insertExternalFiles: (
    files: readonly ExternalFile[],
    fileObjects?: readonly File[],
  ) => void
  readonly addAttachments: (files: readonly File[]) => void | Promise<void>
  readonly attachments: readonly PendingAttachment[]
  readonly setAttachments: (
    update: (current: readonly PendingAttachment[]) => readonly PendingAttachment[],
  ) => void
  readonly text: string
  readonly setText: (text: string) => void
  /** 空输入框里显示的提示建议；没有时为 null。 */
  readonly suggestion: string | null
  readonly dismissSuggestion: () => void
  readonly setCommandNotice: (notice: CommandNotice | null) => void
  readonly historyIndex: MutableRefObject<number>
  readonly ensureSkills: () => void
  readonly keyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void
  readonly commandNames: readonly string[]
  readonly sessionId: string
  readonly agent: AgentDefinitionRef | undefined
  readonly view: SessionView | undefined
  readonly active: boolean
  readonly agentPickerOpen: boolean
  readonly setAgentPickerOpen: (open: boolean) => void
  readonly onOpenSettings: ((section: 'agents' | 'teams') => void) | undefined
  readonly planMode: boolean
  readonly goalMode: boolean
  readonly setPlanMode: (update: (on: boolean) => boolean) => void
  readonly setGoalMode: (update: (on: boolean) => boolean) => void
  readonly modeMenuOpen: boolean
  readonly setModeMenuOpen: (open: boolean) => void
  readonly githubContexts?: readonly GithubItemContext[] | undefined
  readonly onRemoveGithubContext?: ((kind: 'issue' | 'pr', number: number) => void) | undefined
  readonly onPasteText?: ((text: string) => void) | undefined
  readonly commandNotice: CommandNotice | null
  readonly fileInput: RefObject<HTMLInputElement | null>
  readonly providers: readonly ProviderConfig[]
  readonly model: ModelRef | undefined
  readonly fixedModel: boolean
  readonly modelMenuDisabled: boolean
  readonly modelMenuOpen: boolean
  readonly setModelMenuOpen: (open: boolean) => void
  readonly setSessionModel: (sessionId: string, model: ModelRef) => unknown
  readonly setSessionThinkingLevel: (sessionId: string, level: ReasoningEffort) => unknown
  readonly contextTokens: number | undefined
  readonly contextOpen: boolean
  readonly setContextOpen: (open: boolean) => void
  readonly stopping: boolean
  readonly aborting: boolean
  readonly stop: () => void
  readonly canSend: boolean
}

/** 输入框的可视部分；状态与副作用仍由 Composer 持有。 */
export function ComposerForm(props: ComposerFormProps) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const {
    mention,
    commandPanelOpen,
    filteredCommands,
    activeCommandIndex,
    submit,
    textarea,
    sending,
    setDragging,
    dragging,
    insertReference,
    insertExternalFiles,
    addAttachments,
    attachments,
    setAttachments,
    text,
    setText,
    suggestion,
    dismissSuggestion,
    setCommandNotice,
    historyIndex,
    ensureSkills,
    keyDown,
    commandNames,
    sessionId,
    agent,
    view,
    active,
    agentPickerOpen,
    setAgentPickerOpen,
    onOpenSettings,
    planMode,
    goalMode,
    setPlanMode,
    setGoalMode,
    modeMenuOpen,
    setModeMenuOpen,
    githubContexts,
    onRemoveGithubContext,
    onPasteText,
    commandNotice,
    fileInput,
    providers,
    model,
    fixedModel,
    modelMenuDisabled,
    modelMenuOpen,
    setModelMenuOpen,
    setSessionModel,
    setSessionThinkingLevel,
    contextTokens,
    contextOpen,
    setContextOpen,
    stopping,
    aborting,
    stop,
    canSend,
  } = props
  const suggestionDescriptionId = useId()
  const placeholder = useComposerPlaceholder(
    planMode ? 'plan' : goalMode ? 'goal' : active ? 'running' : 'normal',
  )
  const showSuggestion =
    suggestion !== null &&
    text === '' &&
    attachments.length === 0 &&
    !planMode &&
    !goalMode &&
    !sending &&
    !active &&
    !mention.open &&
    !commandPanelOpen
  return (
    <form
      onSubmit={submit}
      onClick={(e) => {
        if (e.target === e.currentTarget) textarea.current?.focus()
      }}
      onDragOver={(event) => {
        if (
          sending ||
          (!event.dataTransfer.types.includes(FILE_DRAG_TYPE) &&
            !event.dataTransfer.types.includes('Files'))
        ) {
          return
        }
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        setDragging(true)
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setDragging(false)
      }}
      onDrop={(event) => {
        setDragging(false)
        if (sending) return
        const internal = draggedFile(event)
        if (internal !== undefined) {
          event.preventDefault()
          insertReference(internal.path, internal.kind)
          return
        }
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        const paths = externalDroppedFiles(event, window.cairn?.filePaths?.fromFile)
        if (paths.length > 0) {
          insertExternalFiles(paths, Array.from(event.dataTransfer.files ?? []))
          return
        }
        void addAttachments(droppedAttachmentFiles(event, window.cairn?.filePaths?.fromFile))
      }}
      onPaste={(event) => {
        const files = pastedFilePaths(event, window.cairn?.filePaths?.fromFile)
        if (files.length > 0) {
          event.preventDefault()
          insertExternalFiles(files, Array.from(event.clipboardData.files ?? []))
          return
        }
        const dropped = pastedAttachmentFiles(event, window.cairn?.filePaths?.fromFile)
        if (dropped.length === 0) return
        event.preventDefault()
        void addAttachments(dropped)
      }}
      className={cn(
        'relative rounded-dialog border-hairline border-hair2 bg-raise px-3.5 pt-3 pb-2.5 shadow-2 transition-colors focus-within:border-accent/60',
        dragging && 'border-accent ring-2 ring-accent/20',
      )}
    >
      {dragging && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-dialog border-2 border-dashed border-accent bg-accent/5 text-note text-accent"
        >
          {t('input.dropFiles')}
        </div>
      )}
      <ComposerAttachments
        attachments={attachments}
        onRemove={(blobRef) =>
          setAttachments((current) =>
            current.filter((attachment) => attachment.blobRef !== blobRef),
          )
        }
      />
      {githubContexts && onRemoveGithubContext && (
        <GithubContextChips items={githubContexts} onRemove={onRemoveGithubContext} />
      )}
      <div className="relative">
        <ComposerSuggestion
          suggestion={showSuggestion ? suggestion : null}
          hint={t('input.suggestion.hint')}
        />
        <textarea
          ref={textarea}
          rows={1}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={t('input.label')}
          aria-describedby={showSuggestion ? suggestionDescriptionId : undefined}
          aria-expanded={commandPanelOpen || mention.open}
          aria-controls={
            mention.open ? MENTION_LIST_ID : commandPanelOpen ? COMMAND_LIST_ID : undefined
          }
          aria-activedescendant={
            mention.open
              ? mention.activeId
              : commandPanelOpen && activeCommandIndex >= 0
                ? commandOptionId(filteredCommands[activeCommandIndex]!)
                : undefined
          }
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            const next = e.target.value
            dismissSuggestion()
            setText(next)
            setCommandNotice(null)
            if (historyIndex.current !== -1) historyIndex.current = -1
            if (next.trimStart().startsWith('/')) ensureSkills()
          }}
          onKeyDown={keyDown}
          onSelect={mention.onCaret}
          onPaste={(e) => {
            const pasted =
              typeof e.clipboardData?.getData === 'function'
                ? e.clipboardData.getData('text/plain')
                : ''
            if (pasted) onPasteText?.(pasted)
          }}
          className={cn(
            'relative block max-h-[200px] min-h-6 w-full resize-none overflow-y-hidden break-words bg-transparent px-1 text-body text-transparent caret-fg outline-none',
            showSuggestion ? 'placeholder:text-transparent' : 'placeholder:text-faint',
          )}
        />
        <ComposerHighlight
          text={text}
          commands={commandNames}
          textarea={textarea}
          className="px-1 text-body text-fg break-words"
        />
        {showSuggestion && (
          <span id={suggestionDescriptionId} className="sr-only">
            {t('input.suggestion.description')}
          </span>
        )}
      </div>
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
            void addAttachments(files)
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
          sessionId={sessionId}
          agent={agent}
          team={view?.info?.team}
          disabled={active}
          open={agentPickerOpen}
          onOpenChange={setAgentPickerOpen}
          planMode={planMode}
          goalMode={goalMode}
          onSelectMode={(nextMode) => {
            if (nextMode === 'plan') {
              setGoalMode(() => false)
              setPlanMode(() => true)
            } else if (nextMode === 'goal') {
              setPlanMode(() => false)
              setGoalMode(() => true)
            } else {
              setPlanMode(() => false)
              setGoalMode(() => false)
            }
          }}
          returnFocus={() => textarea.current?.focus()}
          onManage={onOpenSettings === undefined ? undefined : () => onOpenSettings('agents')}
          onManageTeams={onOpenSettings === undefined ? undefined : () => onOpenSettings('teams')}
        />
        <ModeMenu
          open={modeMenuOpen}
          onOpenChange={setModeMenuOpen}
          returnFocus={() => textarea.current?.focus()}
        />
        {commandNotice && (
          <p
            role="status"
            title={t(commandNotice.key, commandNotice.params ?? {})}
            className={cn(
              'min-w-0 flex-1 truncate text-note',
              commandNotice.tone === 'ok' ? 'text-ok' : 'text-muted',
            )}
          >
            {commandNotice.command && (
              <span className="mr-1 font-mono text-fg2">/{commandNotice.command}</span>
            )}
            {t(commandNotice.key, commandNotice.params ?? {})}
          </p>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <ModelPicker
            providers={providers}
            model={model}
            fixed={fixedModel}
            disabled={modelMenuDisabled}
            open={modelMenuOpen}
            onOpenChange={setModelMenuOpen}
            returnFocus={() => textarea.current?.focus()}
            onSelect={(next) => void setSessionModel(sessionId, next)}
            thinkingLevel={view?.info?.thinkingLevel}
            onSelectThinkingLevel={(level) => void setSessionThinkingLevel(sessionId, level)}
          />
          <ContextUsage
            sessionId={sessionId}
            model={model}
            tokens={contextTokens}
            open={contextOpen}
            onOpenChange={setContextOpen}
            returnFocus={() => textarea.current?.focus()}
          />
          {active ? (
            <button
              type="button"
              aria-label={tc('action.stop')}
              title={tc('action.stop')}
              disabled={stopping || aborting}
              onClick={() => void stop()}
              className="flex size-8 shrink-0 items-center justify-center rounded-card bg-ink text-ink-fg outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45"
            >
              <Square className="size-3 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              aria-label={t('input.send')}
              title={t('input.send')}
              disabled={!canSend}
              className="flex size-8 shrink-0 items-center justify-center rounded-card bg-ink text-ink-fg outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-25"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
    </form>
  )
}
