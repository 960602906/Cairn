/**
 * 输入框（M2-04，视觉规范 §6）：悬浮在纸面底部的卡片。
 * 权限模式菜单、上下文用量与草稿历史管理拆在 `./composer/`。
 */
import { ArrowUp, Paperclip, Square } from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { openGoal, resolveGoalModeIntent, type RunView, type SessionView } from '@cairn/core'
import { GOAL_CONDITION_MAX } from '@cairn/protocol'
import type { AgentDefinitionRef, ModelRef, SessionStatus, SkillSummary } from '@cairn/protocol'
import { AgentPicker, availableAgents } from './agents/AgentPicker.js'
import { agentName } from './agents/model.js'
import {
  RestoreDialog,
  turnCheckpoints,
  turnNumbers,
  useCanRestore,
  type RestoreTarget,
} from './Checkpoints.js'
import { CommandHelpDialog } from './CommandHelp.js'
import {
  attachmentPart,
  droppedAttachmentFiles,
  MAX_PROMPT_ATTACHMENTS,
  pastedAttachmentFiles,
  saveAttachment,
  type PendingAttachment,
} from './composer-attachments.js'
import {
  goalErrorNoticeKey,
  matchCommandArg,
  parseComposerCommand,
  parseGoalCommand,
  SETTINGS_SECTIONS,
} from './composer-commands.js'
import {
  agentMentionCandidates,
  agentMentionOptions,
  availableCommands,
  commandPanel,
  type AvailableComposerCommand,
} from './composer-shared.js'
import { extractAgents, mentionText } from './composer-tokens.js'
import { ComposerAttachments } from './ComposerAttachments.js'
import { COMMAND_LIST_ID, commandOptionId, ComposerCommandList } from './ComposerCommandList.js'
import { ComposerHighlight } from './ComposerHighlight.js'
import { MENTION_LIST_ID, useMentionMenu } from './ComposerMentions.js'
import { ContextUsage } from './composer/ContextUsage.js'
import { DEFAULT_PERMISSION_MODE, ModeMenu, PERMISSION_MODES } from './composer/ModeMenu.js'
import { useComposerDraft } from './composer/useComposerDraft.js'
import {
  FILE_DRAG_TYPE,
  draggedFile,
  externalDroppedFiles,
  partitionExternalFiles,
  pastedFilePaths,
  type ExternalFile,
} from './file-drag.js'
import { formatCompactTokens } from './format.js'
import { onIdle } from './idle.js'
import { COMPOSER_FOCUS_EVENT, COMPOSER_INSERT_EVENT, isPlanModeKey } from './layout/shortcuts.js'
import { enabledModelChoices, modelLabels } from './model-labels.js'
import { ModelPicker } from './ModelPicker.js'
import { rememberRecentModel } from './recent-models.js'
import type { SessionPanel } from './SessionPanels.js'
import type { SettingsSection } from './settings/SettingsPage.js'
import { useSessionStore } from './store-context.js'
import { Button, cn } from './ui/index.js'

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

type CommandNotice = {
  readonly id: number
  readonly key: string
  readonly tone: 'ok' | 'muted'
  readonly command?: string
  readonly params?: Readonly<Record<string, string>>
}

type AvailableCommand = AvailableComposerCommand

const MAX_TEXTAREA_HEIGHT = 200

/** `/undo` 的目标：最后一轮及其检查点；没有可撤销的轮次时为 undefined。 */
export function lastTurnTarget(view: SessionView | undefined): RestoreTarget | undefined {
  if (view === undefined) return undefined
  const turns = turnNumbers(view)
  let last: { turnId: string; turn: number } | undefined
  for (const [turnId, turn] of turns)
    if (last === undefined || turn > last.turn) last = { turnId, turn }
  if (last === undefined) return undefined
  const checkpoint = turnCheckpoints(view).get(last.turnId)
  return checkpoint === undefined
    ? undefined
    : { checkpointId: checkpoint.checkpointId, turn: last.turn, later: false }
}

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
  const { t: tc } = useTranslation()
  const { t: ts } = useTranslation('settings')
  const sendPrompt = useSessionStore((s) => s.sendPrompt)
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
  const listSkills = useSessionStore((s) => s.listSkills)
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
  const noticeId = useRef(0)
  const active = status === 'running' || status === 'waiting_approval' || status === 'waiting_input'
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

  const agentOptions = useMemo(
    () => agentMentionOptions(agents, i18n.language, delegateIds),
    [agents, delegateIds, i18n.language],
  )
  const agentMentions = useMemo(
    () => agentMentionCandidates(agents, delegateIds),
    [agents, delegateIds],
  )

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
    agents: agentOptions,
    disabled: sending,
  })
  const panel = commandPanel(text, commands, dismissedDraft, commandIndex)
  const commandPanelOpen = !mention.open && panel.open && !sending
  const filteredCommands = commandPanelOpen ? panel.filtered : []
  const activeCommandIndex = panel.activeIndex

  const showNotice = (
    key: string,
    tone: CommandNotice['tone'],
    command?: string,
    params?: Readonly<Record<string, string>>,
  ) => {
    noticeId.current += 1
    setCommandNotice({
      id: noticeId.current,
      key,
      tone,
      ...(command ? { command } : {}),
      ...(params ? { params } : {}),
    })
  }

  useLayoutEffect(() => {
    const el = textarea.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`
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

  const referencesOf = (draft: string) => ({
    agents: extractAgents(draft, agentMentions),
    agentNames: agentMentions.map((item) => item.name),
  })

  const insertReference = (path: string, kind: 'file' | 'dir') => {
    const element = textarea.current
    const start = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? start
    const inserted = mentionText(path, kind)
    setText(text.slice(0, start) + inserted + text.slice(end))
    requestAnimationFrame(() => {
      const caret = start + inserted.length
      element?.focus()
      element?.setSelectionRange(caret, caret)
    })
  }

  const insertMentions = (files: readonly { path: string; kind: 'file' | 'dir' }[]) => {
    const element = textarea.current
    const start = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? start
    const inserted = files.map((file) => mentionText(file.path, file.kind)).join('')
    setText(text.slice(0, start) + inserted + text.slice(end))
    requestAnimationFrame(() => {
      const caret = start + inserted.length
      element?.focus()
      element?.setSelectionRange(caret, caret)
    })
  }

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
    if (partition.references.length > 0) insertMentions(partition.references)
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

  const sendGoalPrompt = async (
    draft: string,
    pendingAttachments: readonly PendingAttachment[],
  ): Promise<boolean> => {
    const current = view === undefined ? undefined : openGoal(view)
    if (current !== undefined) {
      return await sendPrompt(draft, 'normal', {
        ...referencesOf(draft),
        attachments: pendingAttachments,
      })
    }
    const intent = resolveGoalModeIntent(draft)
    if (intent.kind === 'skip') {
      const sent = await sendPrompt(draft, 'normal', {
        ...referencesOf(draft),
        attachments: pendingAttachments,
      })
      if (sent) showNotice('composer.goal.skipped', 'muted', 'goal')
      return sent
    }
    if (intent.condition.length > GOAL_CONDITION_MAX) {
      showNotice('composer.command.goal.tooLong', 'muted', 'goal', {
        max: String(GOAL_CONDITION_MAX),
      })
      return false
    }
    // 只有带附件时才构造 content；纯文本仍走 prompt，保持旧协议载荷不变。
    const content =
      pendingAttachments.length === 0
        ? undefined
        : [{ type: 'text' as const, text: draft.trim() }, ...pendingAttachments.map(attachmentPart)]
    const outcome =
      content === undefined
        ? await setGoal(sessionId, intent.condition, draft)
        : await setGoal(sessionId, intent.condition, draft, content)
    if (outcome.ok) {
      showNotice('composer.command.goal.started', 'ok', 'goal')
      return true
    }
    showNotice(goalErrorNoticeKey(outcome.code), 'muted', 'goal')
    return false
  }

  const send = async () => {
    if (!canSend) return
    const draft = text
    if (parsedCommand !== undefined) {
      await runCommand(parsedCommand.command, parsedCommand.args)
      return
    }
    recordHistory(draft)
    const pendingAttachments = draftState.current.attachments
    const sendingGoal = goalMode && !planMode
    setText('')
    setAttachments([])
    setSending(true)
    onPromptSent?.()
    const sent = sendingGoal
      ? await sendGoalPrompt(draft, pendingAttachments)
      : await sendPrompt(draft, planMode ? 'plan' : 'normal', {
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
    }
    restoreComposerFocus()
  }

  const runCommand = async (command: AvailableCommand, args = '') => {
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

  const canStop = (status === 'running' || status === 'waiting_input') && !stopping && !aborting
  const stopRef = useRef(stop)
  stopRef.current = stop
  useEffect(() => {
    if (!canStop) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"]:not([aria-hidden="true"]), [role="menu"]')) return
      event.preventDefault()
      void stopRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canStop])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isPlanModeKey(event) || event.defaultPrevented) return
      if (
        document.querySelector(
          '[role="dialog"]:not([aria-hidden="true"]), [role="menu"], ' +
            `[role="listbox"]:not(#${COMMAND_LIST_ID}):not(#${MENTION_LIST_ID})`,
        )
      )
        return
      event.preventDefault()
      setPlanMode((on) => !on)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const command = commandPanelOpen ? filteredCommands[activeCommandIndex] : undefined
    if (command !== undefined) {
      void runCommand(command)
      return
    }
    void send()
  }

  useEffect(() => {
    setCommandIndex(0)
    if (panel.query === null) setDismissedDraft(null)
  }, [panel.query])

  useEffect(() => {
    if (!commandPanelOpen) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (root.current?.contains(event.target) === true) return
      setDismissedDraft(text)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [commandPanelOpen, text])

  useEffect(() => {
    if (commandNotice === null) return
    const timer = setTimeout(() => setCommandNotice(null), 3_500)
    return () => clearTimeout(timer)
  }, [commandNotice])

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (mention.onKeyDown(event)) return
    if (commandPanelOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (filteredCommands.length === 0) return
        event.preventDefault()
        setCommandIndex((current) => {
          const base = Math.min(current, filteredCommands.length - 1)
          const next = event.key === 'ArrowDown' ? base + 1 : base - 1
          return (next + filteredCommands.length) % filteredCommands.length
        })
        return
      }
      if (event.key === 'Tab' && !event.shiftKey) {
        const command = filteredCommands[activeCommandIndex]
        if (command === undefined) return
        event.preventDefault()
        setText(command.args === 'none' ? `/${command.name}` : `/${command.name} `)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedDraft(text)
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        const command = filteredCommands[activeCommandIndex]
        if (command !== undefined) {
          event.preventDefault()
          void runCommand(command)
          return
        }
      }
    }
    if (!mention.open && !commandPanelOpen) {
      if (
        event.key === 'ArrowUp' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        const isAtStart =
          textarea.current?.selectionStart === 0 && textarea.current?.selectionEnd === 0
        if (isAtStart && promptHistory.current.length > 0) {
          if (historyIndex.current === -1) {
            draftBeforeHistory.current = text
          }
          const nextIndex = Math.min(historyIndex.current + 1, promptHistory.current.length - 1)
          const item = promptHistory.current[nextIndex]
          if (item !== undefined) {
            event.preventDefault()
            historyIndex.current = nextIndex
            setText(item)
            requestAnimationFrame(() => {
              textarea.current?.setSelectionRange(item.length, item.length)
            })
            return
          }
        }
      }
      if (
        event.key === 'ArrowDown' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        historyIndex.current >= 0
      ) {
        event.preventDefault()
        const nextIndex = historyIndex.current - 1
        historyIndex.current = nextIndex
        if (nextIndex < 0) {
          setText(draftBeforeHistory.current)
        } else {
          const item = promptHistory.current[nextIndex]
          if (item !== undefined) {
            setText(item)
            requestAnimationFrame(() => {
              textarea.current?.setSelectionRange(item.length, item.length)
            })
          }
        }
        return
      }
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    void send()
  }

  return (
    <div ref={root}>
      <div className="relative">
        {mention.list}
        {commandPanelOpen && (
          <ComposerCommandList
            commands={filteredCommands}
            activeIndex={activeCommandIndex}
            onSelect={(command) => void runCommand(command)}
            onHover={setCommandIndex}
          />
        )}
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
          <div className="relative">
            <textarea
              ref={textarea}
              rows={1}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={t('input.label')}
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
              placeholder={
                planMode
                  ? t('composer.plan.placeholder')
                  : goalMode
                    ? t('composer.goal.placeholder')
                    : t('input.placeholder')
              }
              value={text}
              onChange={(e) => {
                const next = e.target.value
                setText(next)
                setCommandNotice(null)
                if (historyIndex.current !== -1) historyIndex.current = -1
                if (next.trimStart().startsWith('/')) ensureSkills()
              }}
              onKeyDown={keyDown}
              onSelect={mention.onCaret}
              className="relative block max-h-[200px] min-h-6 w-full resize-none break-words bg-transparent px-1 text-body text-transparent caret-fg outline-none placeholder:text-faint"
            />
            <ComposerHighlight
              text={text}
              commands={commandNames}
              textarea={textarea}
              className="px-1 text-body text-fg break-words"
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <AgentPicker
              sessionId={sessionId}
              agent={agent}
              team={view?.info?.team}
              disabled={active}
              open={agentPickerOpen}
              onOpenChange={setAgentPickerOpen}
              returnFocus={() => textarea.current?.focus()}
              onManage={onOpenSettings === undefined ? undefined : () => onOpenSettings('agents')}
              onManageTeams={
                onOpenSettings === undefined ? undefined : () => onOpenSettings('teams')
              }
            />
            <ModeMenu
              planMode={planMode}
              goalMode={goalMode}
              onTogglePlan={() => setPlanMode((on) => !on)}
              onToggleGoal={() => setGoalMode((on) => !on)}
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
