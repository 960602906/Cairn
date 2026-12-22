/**
 * 统一声明式插件包存储类型（从 `types.ts` 拆出以保持 800 行门禁）。
 */
import type { PluginSourceType, PluginTrustState } from '@cairn/protocol'

export interface PluginBundleRecord {
  readonly pluginId: string
  readonly version: string
  readonly name: string
  readonly description: string
  readonly license?: string
  readonly sourceType: PluginSourceType
  readonly sourceRef: string
  readonly installPath: string
  readonly contentSha256: string
  readonly trustedSha256?: string
  readonly trustState: PluginTrustState
  readonly enabledGlobal: boolean
  readonly installedAt: number
  readonly updatedAt: number
}

export interface UpsertPluginBundleInput {
  readonly pluginId: string
  readonly version: string
  readonly name: string
  readonly description: string
  readonly license?: string
  readonly sourceType: PluginSourceType
  readonly sourceRef: string
  readonly installPath: string
  readonly contentSha256: string
  readonly trustedSha256?: string
  readonly trustState: PluginTrustState
  readonly enabledGlobal: boolean
}

export interface PluginBundleStore {
  get(pluginId: string): PluginBundleRecord | undefined
  list(): PluginBundleRecord[]
  upsert(input: UpsertPluginBundleInput): PluginBundleRecord
  setEnabledGlobal(pluginId: string, enabled: boolean): void
  setProjectOverride(projectId: string, pluginId: string, enabled: boolean): void
  getProjectOverrides(projectId: string): Map<string, boolean>
  setTrust(pluginId: string, trustState: PluginTrustState, trustedSha256?: string): void
  remove(pluginId: string): void
}
