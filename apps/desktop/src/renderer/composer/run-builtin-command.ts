/**
 * 内置斜杠指令的执行器（M15-01 从 `Composer.tsx` 拆出，使 `Composer.tsx` 远低于 800 行上限）。
 */
import type { TFunction } from 'i18next'
import type {
  AgentDefinitionRef,
  AgentSummary,
  ModelRef,
  PermissionMode,
  ProviderConfig,
  ReasoningEffort,
} from '@cairn/protocol'
import { availableAgents } from '../agents/AgentPicker.js'
import { agentName } from '../agents/model.js'
import type { RestoreTarget } from '../Checkpoints.js'
import type { PendingAttachment } from '../composer-attachments.js'
import { matchCommandArg, parseGoalCommand, SETTINGS_SECTIONS } from '../composer-commands.js'
import type { AvailableComposerCommand, ComposerPromptReferences } from '../composer-shared.js'
import { formatCompactTokens } from '../format.js'
import { enabledModelChoices, modelLabels } from '../model-labels.js'
import { rememberRecentModel } from '../recent-models.js'
import type { SessionPanel } from '../SessionPanels.js'
import type { SettingsSection } from '../settings/SettingsPage.js'
import type { SessionActions } from '../session-store/types.js'
import { PERMISSION_MODES } from './ModeMenu.js'
import type { SideQuestionState } from './useSideQuestion.js'

const EFFORT_LEVELS: readonly ReasoningEffort[] = ['low', 'medium', 'high']

export interface BuiltinCommandContext {
  readonly command: AvailableComposerCommand
  readonly args: string
  readonly sessionId: string
  readonly language: string
  readonly t: TFunction<'session'>
  readonly ts: TFunction<'settings'>
  readonly providers: readonly ProviderConfig[]
  readonly agents: readonly AgentSummary[]
  readonly agent: AgentDefinitionRef | undefined
  readonly model: ModelRef | undefined
  readonly permissionMode: PermissionMode
  readonly contextTokens: number | undefined
  readonly undoTarget: RestoreTarget | undefined
  readonly pendingAttachments: readonly PendingAttachment[]
  readonly referencesOf: (draft: string) => ComposerPromptReferences
  readonly sideQuestion: Pick<SideQuestionState, 'openPopover' | 'ask'>
  readonly setPlanMode: (updater: (on: boolean) => boolean) => void
  readonly setGoalMode: (updater: (on: boolean) => boolean) => void
  readonly setModelMenuOpen: (open: boolean) => void
  readonly setModeMenuOpen: (open: boolean) => void
  readonly setAgentPickerOpen: (open: boolean) => void
  readonly setContextOpen: (open: boolean) => void
  readonly setHelpOpen: (open: boolean) => void
  readonly setRestoreTarget: (target: RestoreTarget | undefined) => void
  readonly sendCommandPrompt: (
    historyEntry: string,
    deliver: () => Promise<boolean>,
  ) => Promise<void>
  readonly sendPrompt: SessionActions['sendPrompt']
  readonly sendGoalPrompt: (
    draft: string,
    pendingAttachments: readonly PendingAttachment[],
  ) => Promise<boolean>
  readonly setSessionModel: SessionActions['setSessionModel']
  readonly setSessionThinkingLevel: SessionActions['setSessionThinkingLevel']
  readonly setSessionAgent: SessionActions['setSessionAgent']
  readonly updateSettings: SessionActions['updateSettings']
  readonly renameSession: SessionActions['renameSession']
  readonly abort: () => Promise<void>
  readonly compactNow: () => Promise<boolean | undefined>
  readonly restore: () => void
  readonly showNotice: (
    key: string,
    tone: 'ok' | 'muted',
    command?: string,
    params?: Readonly<Record<string, string>>,
  ) => void
  readonly onOpenPanel?: ((panel: SessionPanel) => void) | undefined
  readonly onNewChat?: (() => void) | undefined
  readonly onOpenSettings?: ((section: SettingsSection) => void) | undefined
  readonly onOpenSearch?: (() => void) | undefined
}

/** 执行一条内置 `/` 指令，返回是否应将焦点保留在主输入框。 */
export async function runBuiltinComposerCommand(ctx: BuiltinCommandContext): Promise<boolean> {
  const { command, args, sessionId, t, ts, showNotice } = ctx
  let keepFocus = true

  switch (command.id) {
    case 'plan':
      if (args === '') {
        ctx.setPlanMode((on) => !on)
      } else {
        await ctx.sendCommandPrompt(`/plan ${args}`, () =>
          ctx.sendPrompt(args, 'plan', {
            ...ctx.referencesOf(args),
            attachments: ctx.pendingAttachments,
          }),
        )
      }
      break
    case 'goal': {
      const action = parseGoalCommand(args)
      if (action.action === 'toggle') {
        ctx.setGoalMode((on) => !on)
        break
      }
      await ctx.sendCommandPrompt(`/goal ${action.prompt}`, () =>
        ctx.sendGoalPrompt(action.prompt, ctx.pendingAttachments),
      )
      break
    }
    case 'btw':
      if (args === '') {
        ctx.sideQuestion.openPopover()
      } else {
        void ctx.sideQuestion.ask(args)
      }
      keepFocus = false
      break
    case 'effort': {
      if (args === '') {
        ctx.setModelMenuOpen(true)
        keepFocus = false
        break
      }
      const effort = matchCommandArg(args, EFFORT_LEVELS, (level) => [
        level,
        t(`composer.thinkingLevel.${level}`),
      ])
      if (effort === undefined) {
        showNotice('composer.command.effort.notFound', 'muted', 'effort', { query: args })
        break
      }
      await ctx.setSessionThinkingLevel(sessionId, effort)
      showNotice('composer.command.effort.switched', 'ok', 'effort', {
        level: t(`composer.thinkingLevel.${effort}`),
      })
      break
    }
    case 'model': {
      const choice =
        args === ''
          ? undefined
          : matchCommandArg(args, enabledModelChoices(ctx.providers), (item) => [
              item.name,
              item.ref.modelId,
              `${item.provider}${item.name}`,
            ])
      if (choice === undefined) {
        if (args !== '')
          showNotice('composer.command.model.notFound', 'muted', 'model', { query: args })
        ctx.setModelMenuOpen(true)
        keepFocus = false
      } else {
        rememberRecentModel(choice.ref)
        await ctx.setSessionModel(sessionId, choice.ref)
        showNotice('composer.command.model.switched', 'ok', 'model', { name: choice.name })
      }
      break
    }
    case 'help':
      ctx.setHelpOpen(true)
      keepFocus = false
      break
    case 'agent': {
      if (args === '') {
        ctx.setAgentPickerOpen(true)
        keepFocus = false
        break
      }
      const choice = matchCommandArg(args, availableAgents(ctx.agents), (item) => [
        item.name['zh-CN'] ?? '',
        item.name['en-US'] ?? '',
        item.agentId,
      ])
      if (choice === undefined) {
        showNotice('composer.command.agent.notFound', 'muted', 'agent', { query: args })
        break
      }
      const switched = await ctx.setSessionAgent(sessionId, {
        id: choice.agentId,
        version: choice.version,
      })
      showNotice(
        switched ? 'composer.command.agent.switched' : 'composer.command.agent.switchFailed',
        switched ? 'ok' : 'muted',
        'agent',
        { name: agentName(choice, ctx.language) },
      )
      break
    }
    case 'permissions': {
      if (args === '') {
        ctx.setModeMenuOpen(true)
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
      const saved = await ctx.updateSettings({ permissionMode: mode })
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
      ctx.setContextOpen(true)
      keepFocus = false
      break
    case 'status': {
      const current =
        ctx.agent === undefined
          ? undefined
          : ctx.agents.find((item) => item.agentId === ctx.agent?.id)
      showNotice('composer.command.status', 'muted', 'status', {
        model: modelLabels(ctx.model, ctx.providers).full ?? t('composer.model.none'),
        agent:
          ctx.agent === undefined
            ? t('composer.agent.default')
            : current === undefined
              ? ctx.agent.id
              : agentName(current, ctx.language),
        permission: t(`composer.permission.${ctx.permissionMode}`),
        context:
          ctx.contextTokens === undefined
            ? t('composer.context.noUsage')
            : formatCompactTokens(ctx.contextTokens),
      })
      break
    }
    case 'stop':
      await ctx.abort()
      break
    case 'compact': {
      const compacted = await ctx.compactNow()
      if (compacted === undefined) ctx.restore()
      break
    }
    case 'undo':
      ctx.setRestoreTarget(ctx.undoTarget)
      keepFocus = false
      break
    case 'new':
    case 'clear':
      ctx.onNewChat?.()
      keepFocus = false
      break
    case 'rename': {
      if (args === '') {
        ctx.restore()
        showNotice('composer.command.rename.missing', 'muted', 'rename')
        break
      }
      const renamed = await ctx.renameSession(sessionId, args)
      if (renamed) showNotice('composer.command.rename.done', 'ok', 'rename', { title: args })
      else {
        ctx.restore()
        showNotice('composer.command.rename.failed', 'muted', 'rename')
      }
      break
    }
    case 'search':
      ctx.onOpenSearch?.()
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
      ctx.onOpenSettings?.(section ?? 'general')
      keepFocus = false
      break
    }
    default:
      if (command.panel !== undefined) ctx.onOpenPanel?.(command.panel)
      keepFocus = false
  }
  return keepFocus
}
