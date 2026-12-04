/**
 * 官方目录安装：同版本已安装时拒绝重复安装，避免误触重装与模糊错误。
 */
import { agentPluginPublishedVersion, teamPluginPublishedVersion } from '@cairn/core'
import { RpcError } from '@cairn/protocol'

export const agentCatalogVersionSame: CatalogVersionSame = (catalog, installed) =>
  agentPluginPublishedVersion(catalog) === agentPluginPublishedVersion(installed)

export const teamCatalogVersionSame: CatalogVersionSame = (catalog, installed) =>
  teamPluginPublishedVersion(catalog) === teamPluginPublishedVersion(installed)

export const exactCatalogVersionSame: CatalogVersionSame = (catalog, installed) =>
  (catalog ?? '') === (installed ?? '')

export type CatalogVersionSame = (
  catalogVersion: string | undefined,
  installedVersion: string | undefined,
) => boolean

export function assertCatalogAllowsInstall(input: {
  readonly list: () => {
    readonly plugins: readonly { readonly id: string; readonly version?: string | undefined }[]
  }
  readonly id: string
  readonly catalogVersion: string | undefined
  readonly sameVersion: CatalogVersionSame
  readonly alreadyInstalledCode: string
}): void {
  const installed = input.list().plugins.find((plugin) => plugin.id === input.id)
  if (installed === undefined) return
  if (input.sameVersion(input.catalogVersion, installed.version)) {
    throw new RpcError(input.alreadyInstalledCode, { id: input.id })
  }
}
