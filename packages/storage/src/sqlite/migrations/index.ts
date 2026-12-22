import type { Migration } from '../migrate.js'
import { init } from './0001-init.js'
import { providers } from './0002-providers.js'
import { providerCompat } from './0003-provider-compat.js'
import { fileChanges } from './0004-file-changes.js'
import { permissionRules } from './0005-permission-rules.js'
import { projectSettings } from './0006-project-settings.js'
import { skillPrefs } from './0007-skill-prefs.js'
import { projectSkillsDefault } from './0008-project-skills-default.js'
import { mcp } from './0009-mcp.js'
import { agents } from './0010-agents.js'
import { runSnapshots } from './0011-run-snapshots.js'
import { changeSets } from './0012-change-sets.js'
import { changeSetBaselineTime } from './0013-change-set-baseline-time.js'
import { sessionKind } from './0014-session-kind.js'
import { backgroundCommands } from './0015-background-commands.js'
import { projectPinning } from './0016-project-pinning.js'
import { sessionThinkingLevel } from './0017-session-thinking-level.js'
import { memoryEntries } from './0018-memory-entries.js'
import { agentTeams } from './0019-agent-teams.js'
import { trialTeam } from './0020-trial-team.js'
import { providerCatalog } from './0021-provider-catalog.js'
import { autoFix } from './0022-auto-fix.js'
import { autoFixSessionIndex } from './0023-auto-fix-session-index.js'
import { autoFixLastComment } from './0024-auto-fix-last-comment.js'
import { sessionPinning } from './0025-session-pinning.js'
import { sessionSearch } from './0026-session-search.js'
import { autoFixGitBase } from './0027-auto-fix-git-base.js'
import { scheduledTasks } from './0028-scheduled-tasks.js'
import { eventsSessionTypeIndex } from './0029-events-session-type-index.js'
import { memoryCompletion } from './0030-memory-completion.js'
import { memorySearch } from './0031-memory-search.js'
import { autoFixUserState } from './0032-auto-fix-user-state.js'
import { autoFixPostMerge } from './0033-auto-fix-post-merge.js'
import { removeAutoFix } from './0034-remove-auto-fix.js'
import { scheduledSessionsNormal } from './0035-scheduled-sessions-normal.js'
import { sessionViewSnapshots } from './0036-session-view-snapshots.js'
import { memoryProposals } from './0037-memory-proposals.js'
import { scheduledTaskWorktree } from './0038-scheduled-task-worktree.js'
import { sessionListHeads } from './0039-session-list-heads.js'
import { memoryVectors } from './0040-memory-vectors.js'
import { sessionMessages } from './0041-session-messages.js'
import { sessionAutoHandleInbox } from './0042-session-auto-handle-inbox.js'
import { sessionMessageSystemSender } from './0043-session-message-system-sender.js'
import { projectTrust } from './0044-project-trust.js'
import { sessionWorkspaceReclaimed } from './0045-session-workspace-reclaimed.js'
import { projectFolders } from './0046-project-folders.js'
import { projectHookTrust } from './0047-project-hook-trust.js'
import { projectWorktreeScriptTrust } from './0048-project-worktree-script-trust.js'
import { sessionForkLineage } from './0049-session-fork-lineage.js'
import { pluginBundles } from './0050-plugin-bundles.js'
import { notificationChannels } from './0051-notification-channels.js'

/** 应用的全部迁移，按编号排列。新增迁移时追加到末尾。 */
export const MIGRATIONS: readonly Migration[] = [
  init,
  providers,
  providerCompat,
  fileChanges,
  permissionRules,
  projectSettings,
  skillPrefs,
  projectSkillsDefault,
  mcp,
  agents,
  runSnapshots,
  changeSets,
  changeSetBaselineTime,
  sessionKind,
  backgroundCommands,
  projectPinning,
  sessionThinkingLevel,
  memoryEntries,
  agentTeams,
  trialTeam,
  providerCatalog,
  autoFix,
  autoFixSessionIndex,
  autoFixLastComment,
  sessionPinning,
  sessionSearch,
  autoFixGitBase,
  scheduledTasks,
  eventsSessionTypeIndex,
  memoryCompletion,
  memorySearch,
  autoFixUserState,
  autoFixPostMerge,
  removeAutoFix,
  scheduledSessionsNormal,
  sessionViewSnapshots,
  memoryProposals,
  scheduledTaskWorktree,
  sessionListHeads,
  memoryVectors,
  sessionMessages,
  sessionAutoHandleInbox,
  sessionMessageSystemSender,
  projectTrust,
  sessionWorkspaceReclaimed,
  projectFolders,
  projectHookTrust,
  projectWorktreeScriptTrust,
  sessionForkLineage,
  pluginBundles,
  notificationChannels,
]
