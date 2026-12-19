import type { Settings } from '@cairn/protocol'
import type { SessionActions, SliceContext } from './types.js'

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
  | 'exportDiagnostics'
  | 'revealDiagnostics'
  | 'onDiagnosticsExportRequested'
  | 'getSafeMode'
  | 'exitSafeMode'
  | 'updateSettings'
  | 'saveCredential'
  | 'deleteCredential'
  | 'credentialStatus'
  | 'providerIcon'
  | 'shellOptions'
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

    exportDiagnostics: (input) =>
      run(() => api.request('app.exportDiagnostics', input, { timeoutMs: 0 })),

    async revealDiagnostics() {
      return (await run(() => api.request('app.revealDiagnostics', {}))) !== undefined
    },

    onDiagnosticsExportRequested: (listener) => api.on('app.exportDiagnosticsRequested', listener),

    getSafeMode: () => run(() => api.request('app.safeMode', {})),

    async exitSafeMode() {
      await run(() => api.request('app.exitSafeMode', {}))
    },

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

    shellOptions: () => run(() => api.request('settings.shell', {})),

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
