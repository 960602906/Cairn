/**
 * 拉取并校验插件仓库目录 JSON（ADR-0072，M16-01）。
 */
import {
  PluginCatalogSchema,
  RpcError,
  type PluginCatalog,
  type PluginCatalogEntry,
} from '@cairn/protocol'

/** 合并多目录：按插件 `id` 去重，后出现的条目覆盖先前的。 */
export function mergePluginCatalogs(catalogs: readonly PluginCatalog[]): PluginCatalog {
  const byId = new Map<string, PluginCatalogEntry>()
  let updatedAt: string | undefined
  for (const catalog of catalogs) {
    if (catalog.updatedAt) updatedAt = catalog.updatedAt
    for (const entry of catalog.plugins) byId.set(entry.id, entry)
  }
  return {
    schemaVersion: 1,
    ...(updatedAt ? { updatedAt } : {}),
    plugins: [...byId.values()],
  }
}

export async function fetchPluginCatalog(
  catalogUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ReturnType<typeof PluginCatalogSchema.parse>> {
  const url = catalogUrl.trim()
  if (url === '') throw new RpcError('plugins.invalid_catalog', { reason: 'empty_url' })
  let response: Response
  try {
    response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    throw new RpcError('plugins.invalid_catalog', {
      reason: error instanceof Error ? error.message.slice(0, 200) : 'fetch_failed',
    })
  }
  if (!response.ok) {
    throw new RpcError('plugins.invalid_catalog', { reason: `http_${response.status}` })
  }
  let raw: unknown
  try {
    raw = await response.json()
  } catch {
    throw new RpcError('plugins.invalid_catalog', { reason: 'invalid_json' })
  }
  const parsed = PluginCatalogSchema.safeParse(raw)
  if (!parsed.success) {
    throw new RpcError('plugins.invalid_catalog', { reason: 'schema_invalid' })
  }
  return parsed.data
}
