/** 插件包运行时接线（M16-01）：与技能、Hooks、MCP、Agent 与宿主规则 RPC 共享同一服务实例。 */
import type { GitRunner } from '@cairn/checkpoint'
import type { Storage } from '@cairn/storage'
import {
  createPluginBundleService,
  type PluginBundleService,
} from './services/plugin-bundle-service.js'
import {
  assemblePluginScopedRules,
  loadPluginHooks,
} from './services/plugin-bundle-contributions.js'
import type { McpService } from './services/mcp-service.js'
import type { PluginMcpBridge } from './services/plugin-mcp-bridge.js'
import type { HookConfig } from '@cairn/protocol'

export interface StartupPluginWiringOptions {
  readonly storage: Pick<Storage, 'pluginBundles'>
  readonly pathsRoot: string
  readonly isSafeMode: () => boolean
  readonly getCatalogUrl: () => string | undefined
  readonly setCatalogUrl: (url: string | undefined) => void
  readonly git?: GitRunner | undefined
  readonly mcp: McpService
  readonly onPluginToolsChanged?: () => void
}

export interface StartupPluginWiring {
  readonly pluginBundles: PluginBundleService
  readonly pluginMcp: PluginMcpBridge
  readonly refreshPluginRuntime: () => Promise<void>
  readonly pluginHooksForSession: (
    sessionId: string,
    projectId: string | undefined,
  ) => ReturnType<typeof loadPluginHooks>
  readonly scopedRulesForProject: (projectId: string | undefined) => string | undefined
}

export function createStartupPluginWiring(
  options: StartupPluginWiringOptions,
): StartupPluginWiring {
  const pluginBundles = createPluginBundleService({
    storage: options.storage,
    isSafeMode: options.isSafeMode,
    cacheRoot: `${options.pathsRoot}/plugin-bundles`,
    ...(options.git ? { git: options.git } : {}),
    getCatalogUrl: options.getCatalogUrl,
    setCatalogUrl: options.setCatalogUrl,
  })
  const pluginMcp = options.mcp.attachPluginMcpBridge()

  const refreshPluginRuntime = async () => {
    await pluginMcp.refresh(pluginBundles.activeBundles())
    options.onPluginToolsChanged?.()
  }

  return {
    pluginBundles,
    pluginMcp,
    refreshPluginRuntime,
    pluginHooksForSession: (_sessionId, projectId) =>
      loadPluginHooks(pluginBundles.activeBundles(projectId)),
    scopedRulesForProject: (projectId) => {
      const text = assemblePluginScopedRules(pluginBundles.activeBundles(projectId))
      return text && text.trim() !== '' ? text : undefined
    },
  }
}

export interface PluginRuntimeRefs {
  readonly pluginBundlesRef: { current?: PluginBundleService }
  readonly pluginScopedRulesRef: {
    current: (projectId: string | undefined) => string | undefined
  }
  readonly pluginBundles: Pick<PluginBundleService, 'activeBundles'>
}

/** 供 `startup.ts` 在技能/Agent 装配前引用的插件闭包（避免初始化顺序耦合）。 */
export function createPluginRuntimeRefs(): PluginRuntimeRefs {
  const pluginBundlesRef: { current?: PluginBundleService } = {}
  return {
    pluginBundlesRef,
    pluginScopedRulesRef: { current: () => undefined },
    pluginBundles: {
      activeBundles: (projectId) => pluginBundlesRef.current?.activeBundles(projectId) ?? [],
    },
  }
}

export function createPluginRuntimeForStartup(options: {
  readonly refs: PluginRuntimeRefs
  readonly storage: Pick<Storage, 'sessions' | 'pluginBundles'>
  readonly pathsRoot: string
  readonly isSafeMode: () => boolean
  readonly getCatalogUrl: () => string | undefined
  readonly setCatalogUrl: (url: string | undefined) => void
  readonly git?: GitRunner | undefined
  readonly mcp: McpService
  readonly refreshIdleHosts: () => void
  readonly bindPluginHooks: (fn: (sessionId: string) => readonly HookConfig[]) => void
  readonly onError: (error: unknown) => void
}): StartupPluginWiring {
  return activatePluginRuntime({
    refs: options.refs,
    wiring: createStartupPluginWiring({
      storage: options.storage,
      pathsRoot: options.pathsRoot,
      isSafeMode: options.isSafeMode,
      getCatalogUrl: options.getCatalogUrl,
      setCatalogUrl: options.setCatalogUrl,
      ...(options.git ? { git: options.git } : {}),
      mcp: options.mcp,
      onPluginToolsChanged: options.refreshIdleHosts,
    }),
    bindPluginHooks: options.bindPluginHooks,
    sessions: options.storage,
    onError: options.onError,
  })
}

export function activatePluginRuntime(options: {
  readonly refs: PluginRuntimeRefs
  readonly wiring: StartupPluginWiring
  readonly bindPluginHooks: (fn: (sessionId: string) => readonly HookConfig[]) => void
  readonly sessions: Pick<Storage, 'sessions'>
  readonly onError: (error: unknown) => void
}): StartupPluginWiring {
  options.refs.pluginBundlesRef.current = options.wiring.pluginBundles
  options.refs.pluginScopedRulesRef.current = options.wiring.scopedRulesForProject
  options.bindPluginHooks((sessionId) => {
    const session = options.sessions.sessions.get(sessionId)
    return options.wiring.pluginHooksForSession(sessionId, session?.projectId)
  })
  void options.wiring.refreshPluginRuntime().catch(options.onError)
  return options.wiring
}
