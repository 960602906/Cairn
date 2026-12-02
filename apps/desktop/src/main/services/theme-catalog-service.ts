/**
 * 官方主题插件目录：与 `provider-catalog-service.ts` 共用 `960602906/cairn-provider-plugins` 仓库的
 * `index.json`，只筛选 `type === "theme"` 的目录项。
 */
import { createHash } from 'node:crypto'
import { claimsOfficial, resolveAssetUrl, THEME_PLUGIN_MAX_BYTES } from '@cairn/core'
import {
  HTTPS_URL_PATTERN,
  PROVIDER_CATALOG_SCHEMA_VERSION,
  ProviderCatalogIndex,
  ProviderCatalogIndexEntry,
  RELATIVE_ASSET_PATTERN,
  RpcError,
  THEME_PLUGIN_TYPE,
  type ProviderCatalogItem,
  type ThemePluginInfo,
} from '@cairn/protocol'
import { OFFICIAL_PROVIDER_CATALOG, ProviderCatalogErrorCode } from './provider-catalog-service.js'
import { SafeFetchError, safeFetch } from './safe-fetch.js'
import type { ThemePluginService } from './theme-plugin-service.js'

const INDEX_MAX_BYTES = 512 * 1024
const TIMEOUT_MS = 15_000
const INDEX_TTL_MS = 60_000

export interface ThemeCatalogServiceOptions {
  readonly plugins: Pick<ThemePluginService, 'previewText' | 'installText'>
  readonly files?: string
  readonly page?: string
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

export interface ThemeCatalogService {
  list(): Promise<{ source: string; plugins: ProviderCatalogItem[] }>
  preview(input: { id: string }): Promise<{
    replaces: boolean
    sha256: string
    plugin: ThemePluginInfo
  }>
  install(input: { id: string; sha256: string }): Promise<{
    installed: boolean
    replaces: boolean
    plugin: ThemePluginInfo
  }>
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

export function createThemeCatalogService(
  options: ThemeCatalogServiceOptions,
): ThemeCatalogService {
  const files = options.files ?? OFFICIAL_PROVIDER_CATALOG.files
  const page = options.page ?? OFFICIAL_PROVIDER_CATALOG.page
  const official = files === OFFICIAL_PROVIDER_CATALOG.files
  const now = options.now ?? Date.now
  const indexUrl = `${files}index.json`
  let index: { at: number; entries: (ProviderCatalogIndexEntry & { file: string })[] } | undefined

  const fileOf = (entry: ProviderCatalogIndexEntry): string | undefined => {
    const location = entry.url ?? entry.path ?? `themes/${entry.id}.json`
    if (HTTPS_URL_PATTERN.test(location)) return location.startsWith(files) ? location : undefined
    if (!RELATIVE_ASSET_PATTERN.test(location)) return undefined
    return `${files}${location
      .split('/')
      .filter((part) => part !== '' && part !== '.')
      .join('/')}`
  }

  const downloads = new Map<
    string,
    { sha256: string; text: string; origin: 'official' | 'third-party' }
  >()

  const originOf = (entrySource: string | undefined, text: string): 'official' | 'third-party' => {
    if (!claimsOfficial(entrySource)) return 'third-party'
    let fileSource: unknown
    try {
      fileSource = (JSON.parse(text.replace(/^\uFEFF/, '')) as { source?: unknown } | null)?.source
    } catch {
      return 'third-party'
    }
    return fileSource === undefined || fileSource === 'official' ? 'official' : 'third-party'
  }

  const read = async (url: string, maxBytes: number): Promise<string> => {
    try {
      const response = await safeFetch(url, {
        ...(options.fetch ? { fetch: options.fetch } : {}),
        accept: 'application/json, text/plain;q=0.5',
        maxBytes,
        timeoutMs: TIMEOUT_MS,
        ...(official ? {} : { publicOnly: false, allowHttp: true }),
      })
      return response.body.toString('utf8')
    } catch (error) {
      if (error instanceof SafeFetchError && error.reason === 'too_large') {
        throw new RpcError(ProviderCatalogErrorCode.Invalid)
      }
      const status = error instanceof SafeFetchError ? error.status : undefined
      throw new RpcError(
        ProviderCatalogErrorCode.Unreachable,
        status === undefined ? undefined : { status },
      )
    }
  }

  const entries = async () => {
    if (index && now() - index.at < INDEX_TTL_MS) return index.entries
    const text = await read(indexUrl, INDEX_MAX_BYTES)
    let json: unknown
    try {
      json = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      throw new RpcError(ProviderCatalogErrorCode.Invalid)
    }
    const version = (json as { schemaVersion?: unknown } | null)?.schemaVersion
    if (typeof version === 'number' && version > PROVIDER_CATALOG_SCHEMA_VERSION) {
      throw new RpcError(ProviderCatalogErrorCode.UnsupportedVersion)
    }
    const parsed = ProviderCatalogIndex.safeParse(json)
    if (!parsed.success) throw new RpcError(ProviderCatalogErrorCode.Invalid)
    const seen = new Set<string>()
    const list: (ProviderCatalogIndexEntry & { file: string })[] = []
    for (const raw of parsed.data.plugins) {
      const entry = ProviderCatalogIndexEntry.safeParse(raw)
      if (!entry.success || seen.has(entry.data.id)) continue
      if (entry.data.type !== THEME_PLUGIN_TYPE) continue
      const file = fileOf(entry.data)
      if (file === undefined) continue
      seen.add(entry.data.id)
      list.push({ ...entry.data, file })
    }
    index = { at: now(), entries: list }
    return list
  }

  const download = async (id: string) => {
    const entry = (await entries()).find((item) => item.id === id)
    if (!entry) throw new RpcError(ProviderCatalogErrorCode.NotFound, { id })
    const text = await read(entry.file, THEME_PLUGIN_MAX_BYTES)
    const result = { sha256: sha256(text), text, origin: originOf(entry.source, text) }
    downloads.set(id, result)
    return result
  }

  return {
    async list() {
      const plugins = (await entries()).map((entry): ProviderCatalogItem => {
        const icon = entry.icon === undefined ? undefined : resolveAssetUrl(entry.icon, indexUrl)
        return {
          id: entry.id,
          name: entry.name,
          ...(entry.author ? { author: entry.author } : {}),
          source: claimsOfficial(entry.source) ? 'official' : 'third-party',
          ...(entry.description ? { description: entry.description } : {}),
          ...(entry.version ? { version: entry.version } : {}),
          ...(entry.homepage ? { homepage: entry.homepage } : {}),
          ...(icon ? { icon } : {}),
        }
      })
      return { source: page, plugins }
    },

    async preview({ id }) {
      const fetched = await download(id)
      const { replaces, plugin } = options.plugins.previewText(fetched.text, {
        base: indexUrl,
        expectId: id,
        origin: fetched.origin,
      })
      return { replaces, sha256: fetched.sha256, plugin }
    },

    async install({ id, sha256: expected }) {
      const cached = downloads.get(id)
      const fetched = cached?.sha256 === expected ? cached : await download(id)
      if (fetched.sha256 !== expected) {
        throw new RpcError(ProviderCatalogErrorCode.Changed, { id })
      }
      const { installed, replaces, plugin } = options.plugins.installText(fetched.text, {
        base: indexUrl,
        expectId: id,
        origin: fetched.origin,
      })
      downloads.delete(id)
      return { installed, replaces, plugin }
    },
  }
}
