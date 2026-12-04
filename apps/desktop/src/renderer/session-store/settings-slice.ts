import type { Settings } from '@cairn/protocol'
import { toError } from './helpers.js'
import type {
  Outcome,
  ProviderPluginInstall,
  SessionActions,
  SliceContext,
  TeamPluginInstall,
  AgentPluginInstall,
} from './types.js'

export type SettingsActionKeys =
  | 'loadSettings'
  | 'loadAppInfo'
  | 'loadUpdateStatus'
  | 'checkUpdate'
  | 'downloadUpdate'
  | 'installUpdate'
  | 'cancelUpdate'
  | 'skipUpdateVersion'
  | 'restoreSkippedUpdate'
  | 'licenses'
  | 'updateSettings'
  | 'saveCredential'
  | 'deleteCredential'
  | 'credentialStatus'
  | 'loadProviderPlugins'
  | 'pickProviderPlugin'
  | 'installProviderPlugin'
  | 'removeProviderPlugin'
  | 'loadProviderCatalog'
  | 'previewCatalogPlugin'
  | 'installCatalogPlugin'
  | 'syncTeamCatalog'
  | 'loadTeamCatalog'
  | 'previewTeamCatalogPlugin'
  | 'installTeamCatalogPlugin'
  | 'pickTeamPlugin'
  | 'installTeamPlugin'
  | 'loadAgentPlugins'
  | 'loadTeamPlugins'
  | 'syncAgentCatalog'
  | 'loadAgentCatalog'
  | 'previewAgentCatalogPlugin'
  | 'installAgentCatalogPlugin'
  | 'pickAgentPlugin'
  | 'installAgentPlugin'
  | 'removeAgentPlugin'
  | 'removeTeamPlugin'
  | 'loadThemePlugins'
  | 'pickThemePlugin'
  | 'installThemePlugin'
  | 'removeThemePlugin'
  | 'loadThemeCatalog'
  | 'previewThemeCatalogPlugin'
  | 'installThemeCatalogPlugin'
  | 'providerIcon'
  | 'shellOptions'
  | 'terminalOptions'
  | 'openTerminal'
  | 'permissionRules'
  | 'addPermissionRule'
  | 'deletePermissionRule'
  | 'testProvider'
  | 'fetchModels'
  | 'sandboxStatus'

export function createSettingsSlice({
  api,
  set,
  get,
  run,
}: SliceContext): Pick<SessionActions, SettingsActionKeys> {
  /** 首屏多处同时读取的全局数据：进行中请求复用，避免重复 IPC。 */
  let settingsLoad: Promise<Settings | undefined> | undefined
  /** 供应商图标：同一来源在这个窗口里只向主进程请求一次。 */
  const providerIcons = new Map<string, Promise<string | undefined>>()

  const requestOutcome = async <T>(action: () => Promise<T>): Promise<Outcome<T>> => {
    try {
      return { ok: true, result: await action() }
    } catch (error) {
      return { ok: false, error: toError(error) }
    }
  }

  return {
    async loadSettings() {
      // 首屏 main.tsx 的语言读取与 ThemeSync/WhatsNew 会同时触发；未读到时复用进行中的请求。
      if (get().settings === undefined && settingsLoad !== undefined) return settingsLoad
      const request = (async () => {
        const result = await run(() => api.request('settings.get', {}))
        if (result) set({ settings: result })
        return result
      })().finally(() => {
        settingsLoad = undefined
      })
      settingsLoad = request
      return request
    },

    async loadAppInfo() {
      const result = await run(() => api.request('app.info', {}))
      if (result) set({ appInfo: result })
      return result
    },

    async loadUpdateStatus() {
      const result = await run(() => api.request('update.status', {}))
      if (result) set({ updateStatus: result })
      return result
    },

    async checkUpdate(force) {
      const result = await run(() =>
        api.request('update.check', force === true ? { force: true } : {}),
      )
      if (result) set({ updateStatus: result })
      return result
    },

    async downloadUpdate() {
      // 主进程要等整个安装包下载完才返回，可能远超默认 30 秒 RPC 超时（P1-5）。
      const result = await run(() => api.request('update.download', {}, { timeoutMs: 0 }))
      if (result) set({ updateStatus: result })
      return result
    },

    async installUpdate() {
      const result = await run(() => api.request('update.install', {}))
      if (result) set({ updateStatus: result })
      return result
    },

    async cancelUpdate() {
      const result = await run(() => api.request('update.cancel', {}))
      if (result) set({ updateStatus: result })
      return result
    },

    async skipUpdateVersion(version) {
      const saved = await get().updateSettings({ updateSkippedVersion: version })
      if (!saved) return false
      await get().loadUpdateStatus()
      return true
    },

    async restoreSkippedUpdate() {
      const saved = await get().updateSettings({ updateSkippedVersion: null })
      if (!saved) return false
      await get().loadUpdateStatus()
      return true
    },

    licenses: () => run(() => api.request('app.licenses', {})),

    async updateSettings(patch) {
      const result = await run(() => api.request('settings.update', patch))
      if (result) set({ settings: result })
      return result
    },

    async saveCredential(ref, secret) {
      return (await run(() => api.request('credentials.set', { ref, secret }))) !== undefined
    },

    async deleteCredential(ref) {
      return (await run(() => api.request('credentials.delete', { ref }))) !== undefined
    },

    credentialStatus: (ref) => run(() => api.request('credentials.status', { ref })),

    async loadProviderPlugins() {
      const result = await run(() => api.request('providerPlugin.list', {}))
      if (result) set({ providerPlugins: result })
      return result
    },

    pickProviderPlugin: async () => (await run(() => api.request('providerPlugin.pick', {})))?.path,

    async installProviderPlugin(path, confirm) {
      const outcome = await requestOutcome<ProviderPluginInstall>(() =>
        api.request('providerPlugin.install', confirm ? { path, confirm } : { path }),
      )
      if (outcome.ok && outcome.result.installed) await get().loadProviderPlugins()
      return outcome
    },

    loadProviderCatalog: (pin) =>
      requestOutcome(() => api.request('providerCatalog.list', pin ? { pin } : {})),

    previewCatalogPlugin: (id) =>
      requestOutcome(() => api.request('providerCatalog.preview', { id })),

    async installCatalogPlugin(id, sha256) {
      const outcome = await requestOutcome(() =>
        api.request('providerCatalog.install', { id, sha256 }),
      )
      if (outcome.ok) await get().loadProviderPlugins()
      return outcome
    },

    async syncTeamCatalog() {
      const outcome = await requestOutcome(() => api.request('teamCatalog.sync', {}))
      if (outcome.ok) {
        await get().refreshTeams(true)
        await get().loadTeamPlugins()
      }
      return outcome
    },

    loadTeamCatalog: (pin) =>
      requestOutcome(() => api.request('teamCatalog.list', pin ? { pin } : {})),

    previewTeamCatalogPlugin: (id) =>
      requestOutcome(() => api.request('teamCatalog.preview', { id })),

    async installTeamCatalogPlugin(id, sha256) {
      const outcome = await requestOutcome(() => api.request('teamCatalog.install', { id, sha256 }))
      if (outcome.ok) {
        await get().refreshTeams(true)
        await get().loadTeamPlugins()
      }
      return outcome
    },

    pickTeamPlugin: async () => (await run(() => api.request('teamPlugin.pick', {})))?.path,

    async installTeamPlugin(path, confirm) {
      const outcome = await requestOutcome<TeamPluginInstall>(() =>
        api.request('teamPlugin.install', confirm ? { path, confirm } : { path }),
      )
      if (outcome.ok && outcome.result.installed) {
        await get().refreshTeams(true)
        await get().loadTeamPlugins()
      }
      return outcome
    },

    async loadTeamPlugins() {
      const result = await run(() => api.request('teamPlugin.list', {}))
      if (result) set({ teamPlugins: result })
      return result
    },

    async syncAgentCatalog() {
      const outcome = await requestOutcome(() => api.request('agentCatalog.sync', {}))
      if (outcome.ok) {
        await get().refreshAgents({ includeArchived: true })
        await get().loadAgentPlugins()
      }
      return outcome
    },

    loadAgentCatalog: (pin) =>
      requestOutcome(() => api.request('agentCatalog.list', pin ? { pin } : {})),

    previewAgentCatalogPlugin: (id) =>
      requestOutcome(() => api.request('agentCatalog.preview', { id })),

    async installAgentCatalogPlugin(id, sha256) {
      const outcome = await requestOutcome<AgentPluginInstall>(() =>
        api.request('agentCatalog.install', { id, sha256 }),
      )
      if (outcome.ok) {
        await get().refreshAgents({ includeArchived: true })
        await get().loadAgentPlugins()
      }
      return outcome
    },

    async loadAgentPlugins() {
      const result = await run(() => api.request('agentPlugin.list', {}))
      if (result) set({ agentPlugins: result })
      return result
    },

    pickAgentPlugin: async () => (await run(() => api.request('agentPlugin.pick', {})))?.path,

    async installAgentPlugin(path, confirm) {
      const outcome = await requestOutcome<AgentPluginInstall>(() =>
        api.request('agentPlugin.install', confirm ? { path, confirm } : { path }),
      )
      if (outcome.ok && outcome.result.installed) {
        await get().refreshAgents({ includeArchived: true })
        await get().loadAgentPlugins()
      }
      return outcome
    },

    async removeAgentPlugin(id) {
      const removed = (await run(() => api.request('agentPlugin.remove', { id }))) !== undefined
      if (removed) await get().refreshAgents({ includeArchived: true })
      return removed
    },

    async removeTeamPlugin(id) {
      const removed = (await run(() => api.request('teamPlugin.remove', { id }))) !== undefined
      if (removed) await get().refreshTeams(true)
      return removed
    },

    providerIcon(source) {
      const key = JSON.stringify([source.icon, source.homepage, source.keysUrl, source.baseUrl])
      const cached = providerIcons.get(key)
      if (cached) return cached
      const pending = api.request('providerIcon.resolve', source).then(
        (result) => result.dataUrl,
        () => undefined,
      )
      providerIcons.set(key, pending)
      return pending
    },

    async removeProviderPlugin(id) {
      const removed = (await run(() => api.request('providerPlugin.remove', { id }))) !== undefined
      if (removed) await get().loadProviderPlugins()
      return removed
    },

    async loadThemePlugins() {
      const result = await run(() => api.request('themePlugin.list', {}))
      if (result) set({ themePlugins: result })
      return result
    },

    pickThemePlugin: async () => (await run(() => api.request('themePlugin.pick', {})))?.path,

    async installThemePlugin(path, confirm) {
      const outcome = await requestOutcome(() =>
        api.request('themePlugin.install', confirm ? { path, confirm } : { path }),
      )
      if (outcome.ok && outcome.result.installed) await get().loadThemePlugins()
      return outcome
    },

    loadThemeCatalog: (pin) =>
      requestOutcome(() => api.request('themeCatalog.list', pin ? { pin } : {})),

    previewThemeCatalogPlugin: (id) =>
      requestOutcome(() => api.request('themeCatalog.preview', { id })),

    async installThemeCatalogPlugin(id, sha256) {
      const outcome = await requestOutcome(() =>
        api.request('themeCatalog.install', { id, sha256 }),
      )
      if (outcome.ok) await get().loadThemePlugins()
      return outcome
    },

    async removeThemePlugin(id) {
      const removed = (await run(() => api.request('themePlugin.remove', { id }))) !== undefined
      if (removed) {
        if (get().settings?.themePlugin?.startsWith(`${id}.`)) {
          await get().updateSettings({ themePlugin: null })
        }
        await get().loadThemePlugins()
      }
      return removed
    },

    shellOptions: () => run(() => api.request('settings.shell', {})),

    terminalOptions: () => run(() => api.request('settings.terminal', {})),

    openTerminal: async (projectId, path) =>
      (await run(() =>
        api.request('fs.openTerminal', {
          projectId,
          ...(path !== undefined ? { path } : {}),
        }),
      )) !== undefined,

    permissionRules: async () => (await run(() => api.request('permissions.list', {})))?.rules,

    addPermissionRule: (rule, projectId) =>
      run(() =>
        api.request('permissions.add', {
          rule,
          ...(projectId !== undefined ? { projectId } : {}),
        }),
      ),

    deletePermissionRule: async (ruleId) =>
      (await run(() => api.request('permissions.delete', { ruleId }))) !== undefined,

    testProvider: (provider, modelId, secret) =>
      // 主进程内部的探测有 30 秒超时；RPC 给双倍余量，让探测的真实错误能返回（P1-5）。
      run(() =>
        api.request(
          'provider.test',
          { provider, modelId, ...(secret ? { secret } : {}) },
          { timeoutMs: 60_000 },
        ),
      ),

    fetchModels: (provider, secret) =>
      run(() =>
        api.request(
          'provider.models',
          { provider, ...(secret ? { secret } : {}) },
          { timeoutMs: 60_000 },
        ),
      ),

    sandboxStatus: () => run(() => api.request('sandbox.status', {})),
  }
}
