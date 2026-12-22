import { defineSide } from '../../rpc.js'
import { appEvents, appRequests } from './app.js'
import { approvalEvents, approvalRequests } from './approval.js'
import { filesEvents, filesRequests } from './files.js'
import { githubRequests } from './github.js'
import { hooksRequests } from './hooks.js'
import { goalRequests } from './goal.js'
import { inspectRequests } from './inspect.js'
import { integrationsEvents, integrationsRequests } from './integrations.js'
import { memoryEvents, memoryRequests } from './memory.js'
import { messagesRequests } from './messages.js'
import { planRequests } from './plan.js'
import { projectRequests } from './project.js'
import { questionEvents, questionRequests } from './question.js'
import {
  sessionCreateRequests,
  sessionEvents,
  sessionLifecycleRequests,
  sessionMiscRequests,
  sessionRequests,
} from './session.js'
import { settingsRequests } from './settings.js'
import { slashCommandRequests } from './slash-commands.js'
import { teamRequests } from './team.js'
import { worktreeEvents, worktreeRequests } from './worktree.js'
import { pluginsRequests } from './plugins.js'
import { channelsRequests } from './channels.js'
import { runtimeEvents, runtimeRequests } from './runtime.js'

export const MainForRenderer = defineSide({
  requests: {
    ...appRequests,
    ...sessionCreateRequests,
    ...projectRequests,
    ...filesRequests,
    ...sessionRequests,
    ...slashCommandRequests,
    ...planRequests,
    ...goalRequests,
    ...sessionMiscRequests,
    ...teamRequests,
    ...sessionLifecycleRequests,
    ...inspectRequests,
    ...settingsRequests,
    ...approvalRequests,
    ...questionRequests,
    ...memoryRequests,
    ...messagesRequests,
    ...integrationsRequests,
    ...hooksRequests,
    ...runtimeRequests,
    ...githubRequests,
    ...hooksRequests,
    ...worktreeRequests,
    ...pluginsRequests,
    ...channelsRequests,
  },
  events: {
    ...sessionEvents,
    ...approvalEvents,
    ...questionEvents,
    ...integrationsEvents,
    ...appEvents,
    ...memoryEvents,
    ...runtimeEvents,
    ...filesEvents,
    ...worktreeEvents,
  },
})

export const RendererForMain = defineSide({ requests: {}, events: {} })

/**
 * 已规划、尚未实现的接口名（架构 §15.2）。实现时从这里移入 MainForRenderer。
 *
 * 目前架构里列出的接口都已实现（`session.rename`、`session.archive`、`provider.test`
 * 分别在 M2-02、M2-02、M1-12 落地），保持空数组让「已规划但缺失」一目了然。
 */
export const RESERVED_RENDERER_MAIN_METHODS = [] as const

export * from './app.js'
export * from './approval.js'
export * from './files.js'
export * from './goal.js'
export * from './hooks.js'
export * from './inspect.js'
export * from './integrations.js'
export * from './hooks.js'
export * from './memory.js'
export * from './messages.js'
export * from './plan.js'
export * from './project.js'
export * from './prompt.js'
export * from './question.js'
export * from './runtime.js'
export * from './session.js'
export * from './settings.js'
export * from './slash-commands.js'
export * from './team.js'
export * from './worktree.js'
export * from './plugins.js'
export * from './channels.js'

export {
  DEFAULT_PROJECT_ID,
  DEFAULT_PROJECT_NAME,
  INSTRUCTIONS_MAX_LENGTH,
  PROJECT_NAME_MAX_LENGTH,
  SESSION_TITLE_MAX_LENGTH,
} from '../../limits.js'
export {
  APPROVAL_FEEDBACK_MAX_LENGTH,
  MAX_EXISTS_PATHS,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_PROMPT_AGENTS,
  MAX_PROMPT_ATTACHMENTS,
  MAX_PROMPT_MENTIONS,
  MAX_PROMPT_SESSIONS,
  MAX_PROMPT_SKILLS,
} from '../../limits.js'
