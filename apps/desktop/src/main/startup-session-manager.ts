/** 会话管理器装配（从 startup.ts 拆出）。 */
import { join } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import type { SessionManager } from './services/session-manager.js'
import { createSessionManager } from './services/session-manager.js'
import type { GoalService } from './services/goal-service.js'
import type { SettingsService } from './services/settings-service.js'
import type { Storage } from '@cairn/storage'

type Supervisor = Parameters<typeof createSessionManager>[0]['supervisor']

export function createStartupSessionManager(options: {
  readonly storage: Storage
  readonly events: Parameters<typeof createSessionManager>[0]['events']
  readonly supervisor: Supervisor
  readonly readBlob: Parameters<typeof createSessionManager>[0]['readBlob']
  readonly runDefaults: Parameters<typeof createSessionManager>[0]['runDefaults']
  readonly resolveAgent: Parameters<typeof createSessionManager>[0]['resolveAgent']
  readonly resolveSessionAgent: Parameters<typeof createSessionManager>[0]['resolveSessionAgent']
  readonly resolveTeam: Parameters<typeof createSessionManager>[0]['resolveTeam']
  readonly resolveTeamAgent: Parameters<typeof createSessionManager>[0]['resolveTeamAgent']
  readonly settings: SettingsService
  readonly changes: { isReverting: (sessionId: string) => boolean }
  readonly checkpoints: { isRestoring: (sessionId: string) => boolean }
  readonly goals: GoalService | undefined
  readonly artifacts: {
    removeSessionArtifacts: (sessionId: string) => void
    exportPlanSnapshot: (sessionId: string, content: string) => unknown
  }
  readonly terminalService: { disposeSession: (sessionId: string) => void }
  readonly worktreeWiring: {
    deleteSessionWorkspace: (sessionId: string) => Promise<void>
    createIsolatedWorkspace: Parameters<typeof createSessionManager>[0]['createIsolatedWorkspace']
  }
  readonly compaction: {
    summarize: (sessionId: string, transcript: string) => Promise<string | undefined>
  }
  readonly onError: (error: unknown) => void
}): SessionManager {
  return createSessionManager({
    storage: options.storage,
    events: options.events,
    supervisor: options.supervisor,
    readBlob: options.readBlob,
    runDefaults: options.runDefaults,
    resolveAgent: options.resolveAgent,
    resolveSessionAgent: options.resolveSessionAgent,
    resolveTeam: options.resolveTeam,
    resolveTeamAgent: options.resolveTeamAgent,
    models: {
      defaultModel: () => options.settings.get().defaultModel,
      has: options.settings.hasModel,
    },
    isLocked: (sessionId) =>
      options.changes.isReverting(sessionId) || options.checkpoints.isRestoring(sessionId),
    onSessionDeleted: (sessionId) => {
      options.goals?.forget(sessionId)
      options.artifacts.removeSessionArtifacts(sessionId)
      options.terminalService.disposeSession(sessionId)
      void options.worktreeWiring.deleteSessionWorkspace(sessionId).catch(options.onError)
    },
    createIsolatedWorkspace: options.worktreeWiring.createIsolatedWorkspace,
    exportPlanSnapshot: (sessionId, content) =>
      options.artifacts.exportPlanSnapshot(sessionId, content),
    summarize: (sessionId, transcript) => options.compaction.summarize(sessionId, transcript),
    contextBudget: (sessionId) => {
      const session = options.storage.sessions.get(sessionId)
      const model = session?.model ?? options.settings.get().defaultModel
      const config = model ? options.settings.hostModelConfig(model) : undefined
      return {
        contextWindow: config?.profile.contextWindow ?? 128_000,
        maxOutputTokens: config?.profile.maxOutputTokens ?? 4_096,
        overheadTokens: 0,
      }
    },
    onError: options.onError,
    transcriptLocale: () => (options.settings.get().locale === 'en-US' ? 'en-US' : 'zh-CN'),
    showSaveDialog: async (defaultName) => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const dialogOptions = {
        defaultPath: join(app.getPath('downloads'), defaultName),
        filters: [{ name: 'Markdown', extensions: ['md'] }] as const,
      }
      const result = parent
        ? await dialog.showSaveDialog(parent, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions)
      return result.canceled ? undefined : result.filePath
    },
  })
}