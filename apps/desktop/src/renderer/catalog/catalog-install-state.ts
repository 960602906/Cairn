/**
 * 官方插件目录行：安装 / 可更新 / 已安装（同版本不可重装）。
 */
import { agentPluginPublishedVersion, teamPluginPublishedVersion } from '@cairn/core'

export type CatalogRowAction = 'install' | 'update' | 'installed'

export type CatalogVersionSame = (
  catalogVersion: string | undefined,
  installedVersion: string | undefined,
) => boolean

export const agentCatalogVersionSame: CatalogVersionSame = (catalog, installed) =>
  agentPluginPublishedVersion(catalog) === agentPluginPublishedVersion(installed)

export const teamCatalogVersionSame: CatalogVersionSame = (catalog, installed) =>
  teamPluginPublishedVersion(catalog) === teamPluginPublishedVersion(installed)

/** 供应商与主题目录：版本字符串一致视为同版本（双方缺省视为相同）。 */
export const exactCatalogVersionSame: CatalogVersionSame = (catalog, installed) =>
  (catalog ?? '') === (installed ?? '')

export function catalogRowAction(
  installed: { readonly version?: string | undefined } | undefined,
  catalogVersion: string | undefined,
  sameVersion: CatalogVersionSame,
): CatalogRowAction {
  if (installed === undefined) return 'install'
  if (sameVersion(catalogVersion, installed.version)) return 'installed'
  return 'update'
}
