/**
 * 官方供应商插件目录（ADR-0050）：只读 `https://github.com/960602906/cairn-provider-plugins` 默认分支上的文件。
 *
 * - `index.json` 列出插件（见 `docs/dev/provider-plugins.md`）；无效的项跳过，不影响其余插件。
 * - 插件文件只从同一仓库读取：`url` 是相对 `index.json` 的路径或仓库内的 https 地址（`path` 是旧名），
 *   省略时为 `plugins/<id>.json`；指向仓库以外的项被跳过。下载到的插件 id 必须与目录中的一致。
 * - `index.json` 的 `schemaVersion` 比 Cairn 支持的高时报 `providers.catalog.unsupported_version`。
 * - 只列出 `type` 为 `provider`（或省略）的项，其他类型留给以后的 Cairn（ADR-0050）。
 * - 来源：目录项声明 `source: official`、插件文件没写 `source` 或也写 `official` 时，安装为官方插件；
 *   否则是第三方。实际来源由插件服务记录，不从插件内容读取。
 * - 预览返回插件文件的 `sha256`；安装时内容必须与预览时相同，保证装的就是用户看过的服务与地址。
 * - 相对路径的图标一律相对仓库根目录，解析成 https 地址；写入插件目录的就是解析后的内容。
 * - 目录不可达时报 `providers.catalog.unreachable`，不影响内置服务与本地文件安装。
 */
import { createHash } from 'node:crypto'
import { claimsOfficial, PROVIDER_PLUGIN_MAX_BYTES, resolveAssetUrl } from '@cairn/core'
import {
  HTTPS_URL_PATTERN,
  PROVIDER_CATALOG_SCHEMA_VERSION,
  PROVIDER_PLUGIN_TYPE,
  ProviderCatalogIndex,
  ProviderCatalogIndexEntry,
  RELATIVE_ASSET_PATTERN,
  RpcError,
  type OfficialCatalogListParams,
  type ProviderCatalogItem,
  type ProviderPluginInfo,
} from '@cairn/protocol'
import type { OfficialCatalogIndexSession } from './official-catalog-index.js'
import { OFFICIAL_PROVIDER_CATALOG } from './official-catalog-index.js'
import type { ProviderPluginService } from './provider-plugin-service.js'
import { assertCatalogAllowsInstall, exactCatalogVersionSame } from './catalog-install-guard.js'
import { SafeFetchError, safeFetch } from './safe-fetch.js'

export { OFFICIAL_CATALOG_SOURCES, OFFICIAL_PROVIDER_CATALOG } from './official-catalog-index.js'

export const ProviderCatalogErrorCode = {
  Unreachable: 'providers.catalog.unreachable',
  Invalid: 'providers.catalog.invalid',
  NotFound: 'providers.catalog.not_found',
  Changed: 'providers.catalog.changed',
  UnsupportedVersion: 'providers.catalog.unsupported_version',
  AlreadyInstalled: 'providers.catalog.already_installed',
} as const

const TIMEOUT_MS = 15_000
/** 目录列表的缓存时间：浏览后马上预览、安装时不重复下载。 */
const INDEX_TTL_MS = 60_000

export interface ProviderCatalogServiceOptions {
  readonly plugins: Pick<ProviderPluginService, 'list' | 'previewText' | 'installText'>
  readonly index: OfficialCatalogIndexSession
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

export interface ProviderCatalogService {
  list(input?: OfficialCatalogListParams): Promise<{
    source: string
    origin: 'github' | 'gitee'
    fallbackFrom?: 'github' | 'gitee'
    pinned: boolean
    plugins: ProviderCatalogItem[]
  }>
  preview(input: { id: string }): Promise<{
    replaces: boolean
    sha256: string
    plugin: ProviderPluginInfo
  }>
  install(input: { id: string; sha256: string }): Promise<{
    installed: boolean
    replaces: boolean
    plugin: ProviderPluginInfo
  }>
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

export function createProviderCatalogService(
  options: ProviderCatalogServiceOptions,
): ProviderCatalogService {
  const now = options.now ?? Date.now
  let index:
    | {
        at: number
        files: string
        indexUrl: string
        entries: (ProviderCatalogIndexEntry & { file: string })[]
      }
    | undefined

  const activeSource = async (input?: OfficialCatalogListParams) => options.index.load(input)

  /** 插件文件的地址；不在目录仓库里时为 undefined。 */
  const fileOf = (entry: ProviderCatalogIndexEntry, files: string): string | undefined => {
    const location = entry.url ?? entry.path ?? `plugins/${entry.id}.json`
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

  /** 官方：目录项声明官方，插件文件没写来源或也声明官方。 */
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

  const read = async (url: string, maxBytes: number, publicOnly: boolean): Promise<string> => {
    try {
      const response = await safeFetch(url, {
        ...(options.fetch ? { fetch: options.fetch } : {}),
        accept: 'application/json, text/plain;q=0.5',
        maxBytes,
        timeoutMs: TIMEOUT_MS,
        ...(publicOnly ? {} : { publicOnly: false, allowHttp: true }),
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

  const entries = async (input?: OfficialCatalogListParams) => {
    const source = await activeSource(input)
    if (index && index.files === source.files && now() - index.at < INDEX_TTL_MS) {
      return { source, entries: index.entries }
    }
    const text = source.indexText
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
      if ((entry.data.type ?? PROVIDER_PLUGIN_TYPE) !== PROVIDER_PLUGIN_TYPE) continue
      const file = fileOf(entry.data, source.files)
      if (file === undefined) continue
      seen.add(entry.data.id)
      list.push({ ...entry.data, file })
    }
    index = { at: now(), files: source.files, indexUrl: source.indexUrl, entries: list }
    return { source, entries: list }
  }

  const download = async (id: string) => {
    const { source, entries: list } = await entries()
    const entry = list.find((item) => item.id === id)
    if (!entry) throw new RpcError(ProviderCatalogErrorCode.NotFound, { id })
    const text = await read(entry.file, PROVIDER_PLUGIN_MAX_BYTES, source.dualSource)
    const result = { sha256: sha256(text), text, origin: originOf(entry.source, text) }
    downloads.set(id, result)
    return { fetched: result, indexUrl: source.indexUrl }
  }

  return {
    async list(input) {
      const { source, entries: list } = await entries(input)
      const plugins = list.map((entry): ProviderCatalogItem => {
        const icon =
          entry.icon === undefined ? undefined : resolveAssetUrl(entry.icon, source.indexUrl)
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
      return {
        source: source.source,
        origin: source.origin,
        pinned: source.pinned,
        ...(source.fallbackFrom ? { fallbackFrom: source.fallbackFrom } : {}),
        plugins,
      }
    },

    async preview({ id }) {
      const { fetched, indexUrl } = await download(id)
      const { replaces, plugin } = options.plugins.previewText(fetched.text, {
        base: indexUrl,
        expectId: id,
        origin: fetched.origin,
      })
      return { replaces, sha256: fetched.sha256, plugin }
    },

    async install({ id, sha256: expected }) {
      const { entries: list } = await entries()
      const entry = list.find((item) => item.id === id)
      if (!entry) throw new RpcError(ProviderCatalogErrorCode.NotFound, { id })
      assertCatalogAllowsInstall({
        list: () => options.plugins.list(),
        id,
        catalogVersion: entry.version,
        sameVersion: exactCatalogVersionSame,
        alreadyInstalledCode: ProviderCatalogErrorCode.AlreadyInstalled,
      })
      const { fetched, indexUrl } = await download(id)
      if (fetched.sha256 !== expected) throw new RpcError(ProviderCatalogErrorCode.Changed, { id })
      const result = options.plugins.installText(fetched.text, {
        base: indexUrl ?? `${OFFICIAL_PROVIDER_CATALOG.files}index.json`,
        expectId: id,
        origin: fetched.origin,
      })
      downloads.delete(id)
      return result
    },
  }
}
