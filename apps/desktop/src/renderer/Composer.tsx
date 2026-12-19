/**
 * 输入框（M2-04，视觉规范 §6）：悬浮在纸面底部的卡片。
 * 权限模式菜单、上下文用量与草稿历史管理拆在 `./composer/`。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { RunView } from '@cairn/core'
import type { AgentDefinitionRef, ModelRef, SessionStatus, SkillSummary } from '@cairn/protocol'
import { availableAgents } from './agents/AgentPicker.js'
import { agentName } from './agents/model.js'
import { RestoreDialog, useCanRestore, type RestoreTarget } from './Checkpoints.js'
import { CommandHelpDialog } from './CommandHelp.js'
import {
  MAX_PROMPT_ATTACHMENTS,
  saveAttachment,
  type PendingAttachment,
} from './composer-attachments.js'
import {
  matchCommandArg,
  parseComposerCommand,
  parseGoalCommand,
  SETTINGS_SECTIONS,
} from './composer-commands.js'
import {
  availableCommands,
  commandPanel,
  composerMentionModel,
  EMPTY_SESSIONS,
  syncTextareaHeight,
  type AvailableComposerCommand,
} from './composer-shared.js'
import { insertMentionFiles } from './composer/insert-mentions.js'
import { sendGoalPrompt as runSendGoalPrompt } from './composer-actions.js'
import { composerKeyDown, useComposerEffects, useComposerNotice } from './composer-hooks.js'
import { ComposerForm, type ComposerFormProps } from './composer-form.js'
import { formatGithubContextsForPrompt, useComposerGithubContext } from './ComposerGithubContext.js'
import { lastTurnTarget, MAX_TEXTAREA_HEIGHT, type CommandNotice } from './composer-model.js'

export { lastTurnTarget } from './composer-model.js'
import { ComposerCommandList } from './ComposerCommandList.js'
import { useMentionMenu } from './ComposerMentions.js'
import { DEFAULT_PERMISSION_MODE, ModeMenu, PERMISSION_MODES } from './composer/ModeMenu.js'
import { useComposerDraft } from './composer/useComposerDraft.js'
import { prepareSlashCommandSend } from './composer/prepare-slash-command.js'
import { useSlashCommands } from './composer/useSlashCommands.js'
import { partitionExternalFiles, type ExternalFile } from './file-drag.js'
import { formatCompactTokens } from './format.js'
import { onIdle } from './idle.js'
import { COMPOSER_FOCUS_EVENT, COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { enabledModelChoices, modelLabels } from './model-labels.js'
import { ModelPicker } from './ModelPicker.js'
import { rememberRecentModel } from './recent-models.js'
import type { SessionPanel } from './SessionPanels.js'
import type { SettingsSection } from './settings/SettingsPage.js'
import { useSessionStore } from './store-context.js'
import { SessionStatuses } from '@cairn/protocol/runtime'

export { ModeMenu }
export { ModelPicker }

export interface ComposerProps {
  readonly sessionId: string
  readonly status: SessionStatus
  readonly run: RunView | undefined
  readonly agent?: AgentDefinitionRef | undefined
  readonly model: ModelRef | undefined
  readonly projectPath: string | undefined
  readonly contextTokens: number | undefined
  readonly onOpenPanel?: ((panel: SessionPanel) => void) | undefined
  readonly onNewChat?: (() => void) | undefined
  readonly onOpenSettings?: ((section: SettingsSection) => void) | undefined
  readonly onOpenSearch?: (() => void) | undefined
  readonly onPromptSent?: (() => void) | undefined
}

type AvailableCommand = AvailableComposerCommand

export function Composer({
  sessionId,
  status,
  run,
  agent,
  model,
  projectPath,
  contextTokens,
  onOpenPanel,
  onNewChat,
  onOpenSettings,
  onOpenSearch,
  onPromptSent,
}: ComposerProps) {
  const { t, i18n } = useTranslation('session')
  const { t: ts } = useTranslation('settings')
  const sendPrompt = useSessionStore((s) => s.sendPrompt)
  const { githubContexts, setGithubContexts, removeGithubContext, pasteGithubUrls } =
    useComposerGithubContext(sessionId, { projectPath })
  const setSessionModel = useSessionStore((s) => s.setSessionModel)
  const setSessionThinkingLevel = useSessionStore((s) => s.setSessionThinkingLevel)
  const compactSession = useSessionStore((s) => s.compactSession)
  const abort = useSessionStore((s) => s.abort)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const renameSession = useSessionStore((s) => s.renameSession)
  const setSessionAgent = useSessionStore((s) => s.setSessionAgent)
  const setGoal = useSessionStore((s) => s.setGoal)
  const permissionMode =
    useSessionStore((s) => s.settings?.permissionMode) ?? DEFAULT_PERMISSION_MODE
  const agents = useSessionStore((s) => s.agents) ?? []
  const sessionSummaries = useSessionStore((s) => s.sessions ?? EMPTY_SESSIONS)
  const listSkills = useSessionStore((s) => s.listSkills)
  const listSlashCommands = useSessionStore((s) => s.listSlashCommands)
  const delegationTargets = useSessionStore((s) => s.delegationTargets)
  const projects = useSessionStore((s) => s.projects)
  const providers = useSessionStore((s) => s.settings?.providers) ?? []
  const [skills, setSkills] = useState<readonly SkillSummary[]>([])
  const [delegateIds, setDelegateIds] = useState<readonly string[]>()
  const view = useSessionStore((s) => s.views[sessionId])
  const canRestore = useCanRestore(view)
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget>()
  const fixedAgentModel =
    agent !== undefined && agents.find((item) => item.agentId === agent.id)?.modelMode === 'fixed'

  const {
    text,
    planMode,
    goalMode,
    attachments,
    draftState,
    setText,
    setPlanMode,
    setGoalMode,
    setAttachments,
    promptHistory,
    historyIndex,
    draftBeforeHistory,
    recordHistory,
  } = useComposerDraft(sessionId)

  const [sending, setSending] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const [agentPickerOpen, setAgentPickerOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [commandIndex, setCommandIndex] = useState(0)
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null)
  const [commandNotice, setCommandNotice] = useState<CommandNotice | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const active =
    status === 'running' ||
    status === SessionStatuses.WAITING_APPROVAL ||
    status === SessionStatuses.WAITING_INPUT
  const stopping = run?.state === 'aborting'
  const fixedModel = agent !== undefined && run?.agent.id === agent.id && fixedAgentModel
  const enabledModelCount = providers
    .flatMap((provider) => provider.models)
    .filter((item) => item.enabled !== false).length
  const modelMenuDisabled = fixedModel || enabledModelCount === 0
  const undoTarget = lastTurnTarget(view)
  const projectId = projects?.find((project) => project.path === projectPath)?.projectId
  const skillsRequestedFor = useRef<string | undefined>(undefined)
  const ensureSkills = () => {
    if (projectId === undefined || skills.length > 0) return
    if (skillsRequestedFor.current === projectId) return
    skillsRequestedFor.current = projectId
    void listSkills(projectId).then((list) => setSkills(list ?? []))
  }
  useEffect(() => {
    if (projectId === undefined) {
      setSkills([])
      return
    }
    let alive = true
    const cancel = onIdle(() => {
      void listSkills(projectId).then((list) => {
        if (alive) setSkills(list ?? [])
      })
    }, 600)
    return () => {
      alive = false
      cancel()
    }
  }, [listSkills, projectId])

  const slashCommands = useSlashCommands(listSlashCommands, projectPath)

  useEffect(() => {
    let alive = true
    void delegationTargets(sessionId).then((targets) => {
      if (alive)
        setDelegateIds(targets === undefined ? undefined : targets.enabled ? targets.agentIds : [])
    })
    return () => {
      alive = false
    }
  }, [delegationTargets, sessionId])

  const mentionModel = useMemo(
    () =>
      composerMentionModel({
        agents,
        delegateIds,
        sessions: sessionSummaries,
        currentSessionId: sessionId,
        projectPath,
        language: i18n.language,
      }),
    [agents, delegateIds, i18n.language, projectPath, sessionId, sessionSummaries],
  )
  const referencesOf = mentionModel.referencesOf

  const commands: readonly AvailableCommand[] = availableCommands(
    skills,
    t,
    {
      active,
      modelMenuDisabled,
      undoAvailable: canRestore && undoTarget !== undefined,
      ...(onOpenPanel === undefined ? {} : { onOpenPanel }),
      ...(onNewChat === undefined ? {} : { onNewChat }),
      ...(onOpenSettings === undefined ? {} : { onOpenSettings }),
      ...(onOpenSearch === undefined ? {} : { onOpenSearch }),
    },
    true,
    slashCommands,
  )
  const commandNames = commands.map((command) => command.name)
  const parsedCommand = parseComposerCommand(text, commands)
  const canSend =
    !sending &&
    !stopping &&
    (text.trim() !== '' || attachments.length > 0) &&
    (parsedCommand !== undefined
      ? parsedCommand.command.unavailable === undefined &&
        (parsedCommand.command.kind === 'skill'
          ? parsedCommand.args !== '' && !active
          : !(active && parsedCommand.command.id === 'plan' && parsedCommand.args !== ''))
      : true)
  const mention = useMentionMenu({
    text,
    setText,
    textarea,
    root,
    scope: { sessionId },
    agents: mentionModel.agentOptions,
    sessions: mentionModel.sessionMentions,
    disabled: sending,
  })
  const panel = commandPanel(text, commands, dismissedDraft, commandIndex)
  const commandPanelOpen = !mention.open && panel.open && !sending
  const filteredCommands = commandPanelOpen ? panel.filtered : []
  const activeCommandIndex = panel.activeIndex

  const showNotice = useComposerNotice(setCommandNotice)

  useLayoutEffect(() => {
    const el = textarea.current
    if (!el) return
    syncTextareaHeight(el, MAX_TEXTAREA_HEIGHT)
  }, [text])

  useEffect(() => {
    const onFocus = () => textarea.current?.focus()
    const onInsert = (event: Event) => {
      const snippet = (event as CustomEvent<{ readonly text?: string }>).detail?.text
      if (!snippet) return
      setText((prev) => {
        if (prev === '') return snippet
        if (snippet.startsWith('```')) {
          return prev.endsWith('\n') ? `${prev}${snippet}` : `${prev}\n${snippet}`
        }
        const sep = /\s$/.test(prev) ? '' : ' '
        return `${prev}${sep}${snippet}`
      })
      textarea.current?.focus()
    }
    window.addEventListener(COMPOSER_FOCUS_EVENT, onFocus)
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)
    return () => {
      window.removeEventListener(COMPOSER_FOCUS_EVENT, onFocus)
      window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
    }
  }, [])

  const compactNow = async (): Promise<boolean | undefined> => {
    setSending(true)
    const compacted = await compactSession()
    setSending(false)
    if (compacted === true) showNotice('composer.command.compacted', 'ok', 'compact')
    else if (compacted === false)
      showNotice('composer.command.nothingToCompact', 'muted', 'compact')
    return compacted
  }

  const insertReference = (path: string, kind: 'file' | 'dir') =>
    insertMentionFiles(textarea, text, setText, [{ path, kind }])

  /**
   * 外部拖入 / 粘贴：工作空间内的文件插入 `@` 引用；工作空间外的文件自动转成附件。
   * 只有既不能引用也不能当附件的情况（例如工作区外的目录）才提示。
   */
  const insertExternalFiles = (
    files: readonly ExternalFile[],
    fileObjects: readonly File[] = [],
  ) => {
    const rootDir = projectPath
    if (rootDir === undefined || rootDir === '') {
      showNotice('input.needWorkspace', 'muted')
      return
    }
    const partition = partitionExternalFiles(
      files,
      fileObjects,
      rootDir,
      window.cairn?.windowControls?.platform,
      window.cairn?.filePaths?.fromFile,
    )
    if (partition.references.length > 0)
      insertMentionFiles(textarea, text, setText, partition.references)
    if (partition.attachments.length > 0) void addAttachments(partition.attachments)
    if (partition.skipped > 0) showNotice('input.outsideWorkspace', 'muted')
  }

  const addAttachments = async (files: readonly File[]) => {
    if (files.length === 0) return
    const room = MAX_PROMPT_ATTACHMENTS - draftState.current.attachments.length
    if (room <= 0) {
      showNotice('input.attachment.tooMany', 'muted')
      return
    }
    if (files.length > room) showNotice('input.attachment.tooMany', 'muted')
    const results = await Promise.all(files.slice(0, room).map((file) => saveAttachment(file)))
    const error = results.find((result) => 'error' in result)
    if (error !== undefined && 'error' in error) showNotice(error.error, 'muted')
    const added = results.flatMap((result) => ('attachment' in result ? [result.attachment] : []))
    if (added.length === 0) return
    setAttachments((current) => {
      const existing = new Set(current.map((attachment) => attachment.blobRef))
      return [...current, ...added.filter((attachment) => !existing.has(attachment.blobRef))].slice(
        0,
        MAX_PROMPT_ATTACHMENTS,
      )
    })
  }

  const restoreComposerFocus = () => {
    const activeEl = document.activeElement
    if (
      activeEl !== null &&
      activeEl !== document.body &&
      root.current?.contains(activeEl) !== true
    ) {
      return
    }
    textarea.current?.focus()
  }

  const sendGoalPrompt = (
    draft: string,
    pendingAttachments: readonly PendingAttachment[],
  ): Promise<boolean> =>
    runSendGoalPrompt({
      view,
      draft,
      pendingAttachments,
      sessionId,
      showNotice,
      referencesOf,
      sendPrompt,
      setGoal,
    })

  const send = async () => {
    if (!canSend) return
    const draft = text
    if (parsedCommand !== undefined) {
      await runCommand(parsedCommand.command, parsedCommand.args)
      return
    }
    recordHistory(draft)
    const pendingAttachments = draftState.current.attachments
    const pendingGithub = githubContexts
    const promptWithContext =
      pendingGithub.length > 0
        ? `${formatGithubContextsForPrompt(pendingGithub)}\n\n${draft}`
        : draft
    const sendingGoal = goalMode && !planMode
    setText('')
    setAttachments([])
    setGithubContexts([])
    setSending(true)
    onPromptSent?.()
    const sent = sendingGoal
      ? await sendGoalPrompt(promptWithContext, pendingAttachments)
      : await sendPrompt(promptWithContext, planMode ? 'plan' : 'normal', {
          ...referencesOf(draft),
          attachments: pendingAttachments,
        })
    setSending(false)
    if (sent) {
      setPlanMode(false)
      setGoalMode(false)
    }
    if (!sent) {
      setText((current) => (current === '' ? draft : current))
      setAttachments((current) => (current.length === 0 ? pendingAttachments : current))
      setGithubContexts((current) => (current.length === 0 ? pendingGithub : current))
    }
    restoreComposerFocus()
  }

  const runCommand = async (command: AvailableCommand, args = '', fromMenu = false) => {
    if (sending) return
    if (command.unavailable !== undefined) {
      showNotice(command.unavailable, 'muted', command.name)
      return
    }
    if (command.kind === 'skill' && args === '') {
      setDismissedDraft(null)
      setText(`/${command.name} `)
      textarea.current?.focus()
      return
    }
    const draft = text
    const pendingAttachments = draftState.current.attachments
    const restore = () => {
      setText((current) => (current === '' ? draft : current))
      setAttachments((current) => (current.length === 0 ? pendingAttachments : current))
    }
    setDismissedDraft(null)
    setText('')
    const sendCommandPrompt = async (
      historyEntry: string,
      deliver: () => Promise<boolean>,
    ): Promise<void> => {
      if (historyEntry !== '') recordHistory(historyEntry)
      setAttachments([])
      setSending(true)
      onPromptSent?.()
      const sent = await deliver()
      setSending(false)
      if (sent) {
        setPlanMode(false)
        setGoalMode(false)
      } else {
        restore()
      }
    }
    if (command.source === 'project' || command.source === 'global') {
      if (fromMenu && args === '') {
        setDismissedDraft(null)
        setText(`/${command.name} `)
        textarea.current?.focus()
        return
      }
      const prepared = prepareSlashCommandSend({
        command,
        args,
        active,
        planMode,
        references: referencesOf(args),
        attachments: pendingAttachments,
      })
      if (prepared.notice !== undefined) showNotice(prepared.notice, 'muted', command.name)
      await sendCommandPrompt(draft, () => sendPrompt(draft, prepared.mode, prepared.references))
      textarea.current?.focus()
      return
    }
    if (command.kind === 'skill') {
      await sendCommandPrompt(args === '' ? '' : `/${command.name} ${args}`, () =>
        sendPrompt(args, planMode ? 'plan' : 'normal', {
          ...referencesOf(args),
          skills: [command.name],
          attachments: pendingAttachments,
        }),
      )
      textarea.current?.focus()
      return
    }
    let keepFocus = true
    switch (command.id) {
      case 'plan':
        if (args === '') {
          setPlanMode((on) => !on)
        } else {
          await sendCommandPrompt(`/plan ${args}`, () =>
            sendPrompt(args, 'plan', {
              ...referencesOf(args),
              attachments: pendingAttachments,
            }),
          )
        }
        break
      case 'goal': {
        const action = parseGoalCommand(args)
        if (action.action === 'toggle') {
          setGoalMode((on) => !on)
          break
        }
        await sendCommandPrompt(`/goal ${action.prompt}`, () =>
          sendGoalPrompt(action.prompt, pendingAttachments),
        )
        break
      }
      case 'model': {
        const choice =
          args === ''
            ? undefined
            : matchCommandArg(args, enabledModelChoices(providers), (item) => [
                item.name,
                item.ref.modelId,
                `${item.provider}${item.name}`,
              ])
        if (choice === undefined) {
          if (args !== '')
            showNotice('composer.command.model.notFound', 'muted', 'model', { query: args })
          setModelMenuOpen(true)
          keepFocus = false
        } else {
          rememberRecentModel(choice.ref)
          await setSessionModel(sessionId, choice.ref)
          showNotice('composer.command.model.switched', 'ok', 'model', { name: choice.name })
        }
        break
      }
      case 'help':
        setHelpOpen(true)
        keepFocus = false
        break
      case 'agent': {
        if (args === '') {
          setAgentPickerOpen(true)
          keepFocus = false
          break
        }
        const choice = matchCommandArg(args, availableAgents(agents), (item) => [
          item.name['zh-CN'] ?? '',
          item.name['en-US'] ?? '',
          item.agentId,
        ])
        if (choice === undefined) {
          showNotice('composer.command.agent.notFound', 'muted', 'agent', { query: args })
          break
        }
        const switched = await setSessionAgent(sessionId, {
          id: choice.agentId,
          version: choice.version,
        })
        showNotice(
          switched ? 'composer.command.agent.switched' : 'composer.command.agent.switchFailed',
          switched ? 'ok' : 'muted',
          'agent',
          { name: agentName(choice, i18n.language) },
        )
        break
      }
      case 'permissions': {
        if (args === '') {
          setModeMenuOpen(true)
          keepFocus = false
          break
        }
        const mode = matchCommandArg(args, PERMISSION_MODES, (item) => [
          item,
          t(`composer.permission.${item}`),
        ])
        if (mode === undefined) {
          showNotice('composer.command.permissions.notFound', 'muted', 'permissions', {
            query: args,
          })
          break
        }
        const saved = await updateSettings({ permissionMode: mode })
        showNotice(
          saved === undefined
            ? 'composer.command.permissions.switchFailed'
            : 'composer.command.permissions.switched',
          saved === undefined ? 'muted' : 'ok',
          'permissions',
          { mode: t(`composer.permission.${mode}`) },
        )
        break
      }
      case 'context':
        setContextOpen(true)
        keepFocus = false
        break
      case 'status': {
        const current =
          agent === undefined ? undefined : agents.find((item) => item.agentId === agent.id)
        showNotice('composer.command.status', 'muted', 'status', {
          model: modelLabels(model, providers).full ?? t('composer.model.none'),
          agent:
            agent === undefined
              ? t('composer.agent.default')
              : current === undefined
                ? agent.id
                : agentName(current, i18n.language),
          permission: t(`composer.permission.${permissionMode}`),
          context:
            contextTokens === undefined
              ? t('composer.context.noUsage')
              : formatCompactTokens(contextTokens),
        })
        break
      }
      case 'stop':
        await abort()
        break
      case 'compact': {
        const compacted = await compactNow()
        if (compacted === undefined) restore()
        break
      }
      case 'undo':
        setRestoreTarget(undoTarget)
        keepFocus = false
        break
      case 'new':
      case 'clear':
        onNewChat?.()
        keepFocus = false
        break
      case 'rename': {
        if (args === '') {
          restore()
          showNotice('composer.command.rename.missing', 'muted', 'rename')
          break
        }
        const renamed = await renameSession(sessionId, args)
        if (renamed) showNotice('composer.command.rename.done', 'ok', 'rename', { title: args })
        else {
          restore()
          showNotice('composer.command.rename.failed', 'muted', 'rename')
        }
        break
      }
      case 'search':
        onOpenSearch?.()
        keepFocus = false
        break
      case 'settings':
      case 'mcp':
      case 'skills':
      case 'providers': {
        const section =
          command.settings ??
          (args === ''
            ? undefined
            : matchCommandArg(args, SETTINGS_SECTIONS, (id) => [id, ts(`section.${id}.title`)]))
        onOpenSettings?.(section ?? 'general')
        keepFocus = false
        break
      }
      default:
        if (command.panel !== undefined) onOpenPanel?.(command.panel)
        keepFocus = false
    }
    if (keepFocus) textarea.current?.focus()
  }

  const stop = async () => {
    setAborting(true)
    await abort()
    setAborting(false)
    restoreComposerFocus()
  }

  const canStop =
    (status === 'running' || status === SessionStatuses.WAITING_INPUT) && !stopping && !aborting

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const command = commandPanelOpen ? filteredCommands[activeCommandIndex] : undefined
    if (command !== undefined) {
      void runCommand(command, '', true)
      return
    }
    void send()
  }

  useComposerEffects({
    canStop,
    stop,
    setPlanMode,
    panelQuery: panel.query,
    setCommandIndex,
    setDismissedDraft,
    commandPanelOpen,
    root,
    text,
    commandNotice,
    setCommandNotice,
  })

  const keyDown = composerKeyDown({
    mention,
    commandPanelOpen,
    filteredCommands,
    activeCommandIndex,
    setCommandIndex,
    setText,
    setDismissedDraft,
    runCommand,
    send,
    textarea,
    text,
    promptHistory,
    historyIndex,
    draftBeforeHistory,
  })

  const formProps: ComposerFormProps = {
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
    onRemoveGithubContext: removeGithubContext,
    onPasteText: pasteGithubUrls,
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
    stop: () => void stop(),
    canSend,
  }

  return (
    <div ref={root}>
      <div className="relative">
        {mention.list}
        {commandPanelOpen && (
          <ComposerCommandList
            commands={filteredCommands}
            activeIndex={activeCommandIndex}
            onSelect={(command) => void runCommand(command, '', true)}
            onHover={setCommandIndex}
          />
        )}
        <ComposerForm {...formProps} />
      </div>
      <RestoreDialog
        sessionId={sessionId}
        target={restoreTarget}
        checkpoint={view?.checkpoints.find((c) => c.checkpointId === restoreTarget?.checkpointId)}
        onClose={() => {
          setRestoreTarget(undefined)
          textarea.current?.focus()
        }}
      />
      <CommandHelpDialog open={helpOpen} onOpenChange={setHelpOpen} commands={commands} />
    </div>
  )
}
