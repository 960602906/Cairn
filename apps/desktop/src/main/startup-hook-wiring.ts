/** Hooks 设置页与管理服务接线（从 startup.ts 拆出）。 */
import { join } from 'node:path'
import type { Shell } from 'electron'
import type { HookConfig } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import { createHookAdminService } from './services/hook-admin-service.js'
import { createWorkspaceTrustService } from './services/workspace-trust-service.js'

type HookAdminStorage = Pick<Storage, 'sessions' | 'projects'>

export function createStartupHookWiring(options: {
  readonly pathsRoot: string
  readonly storage: HookAdminStorage
  readonly revealPath: Shell['showItemInFolder']
  readonly safeMode: () => boolean
}) {
  let resolvePluginHooks: (sessionId: string) => readonly HookConfig[] = () => []
  let refreshHooks: ((sessionIds?: readonly string[]) => void) | undefined
  const workspaceTrust = createWorkspaceTrustService({
    storage: options.storage,
    safeMode: options.safeMode,
  })
  const hookAdmin = createHookAdminService({
    globalFile: join(options.pathsRoot, 'hooks.json'),
    storage: options.storage,
    workspaceTrust,
    revealPath: options.revealPath,
    safeMode: options.safeMode,
    onHooksChanged: (sessionId) => refreshHooks?.(sessionId ? [sessionId] : undefined),
    pluginHooksForSession: (sessionId) => [...resolvePluginHooks(sessionId)],
  })
  return {
    hookAdmin,
    bindPluginHooks: (fn: (sessionId: string) => readonly HookConfig[]) => {
      resolvePluginHooks = fn
    },
    bindRefreshHooks: (fn: (sessionIds?: readonly string[]) => void) => {
      refreshHooks = fn
    },
    hookSettings: {
      list: (params: { sessionId?: string }) => hookAdmin.listSettings(params),
      setEnabled: (params: {
        sessionId?: string
        hookId: string
        fingerprint: string
        enabled: boolean
      }) => hookAdmin.setEnabled(params),
      revealFile: (params: { sessionId?: string; source: 'global' | 'project' }) => {
        hookAdmin.revealFile(params)
        return {}
      },
    },
  }
}
