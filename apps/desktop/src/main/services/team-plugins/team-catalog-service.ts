/**
 * 官方团队模板插件目录（ADR-0056）：与供应商插件共用 `cairn-provider-plugins` 仓库，按 `type: team` 筛选。
 */
import { createHash } from 'node:crypto'
import { claimsOfficial, TEAM_PLUGIN_MAX_BYTES, resolveAssetUrl } from '@cairn/core'
import {
  HTTPS_URL_PATTERN,
  LocalizedText,
  PROVIDER_CATALOG_SCHEMA_VERSION,
  ProviderCatalogIndex,
  ProviderCatalogIndexEntry,
  RELATIVE_ASSET_PATTERN,
  RpcError,
  type OfficialCatalogListParams,
  TEAM_PLUGIN_TYPE,
  type TeamCatalogItem,
  type TeamPluginInfo,
  type TeamPluginInstallAgentPreview,
} from '@cairn/protocol'
import type { OfficialCatalogIndexSession } from '../official-catalog-index.js'
import { OFFICIAL_PROVIDER_CATALOG } from '../official-catalog-index.js'
import type { TeamPluginService } from './team-plugin-service.js'
import { assertCatalogAllowsInstall, teamCatalogVersionSame } from '../catalog-install-guard.js'
import { SafeFetchError, safeFetch } from '../safe-fetch.js'

export const OFFICIAL_TEAM_CATALOG = OFFICIAL_PROVIDER_CATALOG

export const TeamCatalogErrorCode = {
  Unreachable: 'teams.catalog.unreachable',
  Invalid: 'teams.catalog.invalid',
  NotFound: 'teams.catalog.not_found',
  Changed: 'teams.catalog.changed',
  UnsupportedVersion: 'teams.catalog.unsupported_version',
  AlreadyInstalled: 'teams.catalog.already_installed',
} as const

const TIMEOUT_MS = 15_000
const INDEX_TTL_MS = 60_000

export interface TeamCatalogServiceOptions {
  readonly plugins: Pick<TeamPluginService, 'list' | 'previewText' | 'installText'>
  readonly index: OfficialCatalogIndexSession
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

export interface TeamCatalogService {
  list(input?: OfficialCatalogListParams): Promise<{
    source: string
    origin: 'github' | 'gitee'
    fallbackFrom?: 'github' | 'gitee'
    pinned: boolean
    plugins: TeamCatalogItem[]
  }>
  preview(input: { id: string }): Promise<{
    replaces: boolean
    sha256: string
    plugin: TeamPluginInfo
    agents: TeamPluginInstallAgentPreview
  }>
  install(input: { id: string; sha256: string; replaceAgents?: boolean | undefined }): Promise<{
    installed: boolean
    replaces: boolean
    plugin: TeamPluginInfo
    agents: TeamPluginInstallAgentPreview
  }>
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

export function createTeamCatalogService(options: TeamCatalogServiceOptions): TeamCatalogService {
  const now = options.now ?? Date.now
  let index:
    | {
        at: number
        files: string
        indexUrl: string
        entries: (ProviderCatalogIndexEntry & { file: string; teamName?: LocalizedText })[]
      }
    | undefined

  const activeSource = async (input?: OfficialCatalogListParams) => options.index.load(input)

  const indexNameFallback = (name: string): LocalizedText => {
    const parts = name.split(/\s*\/\s*/)
    if (parts.length >= 2) {
      return { 'zh-CN': parts[0]!.trim(), 'en-US': parts[parts.length - 1]!.trim() }
    }
    return { 'zh-CN': name, 'en-US': name }
  }

  const teamNameOf = (raw: unknown): LocalizedText | undefined => {
    const parsed = LocalizedText.safeParse((raw as { teamName?: unknown } | null)?.teamName)
    return parsed.success ? parsed.data : undefined
  }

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
        throw new RpcError(TeamCatalogErrorCode.Invalid)
      }
      const status = error instanceof SafeFetchError ? error.status : undefined
      throw new RpcError(
        TeamCatalogErrorCode.Unreachable,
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
      throw new RpcError(TeamCatalogErrorCode.Invalid)
    }
    const version = (json as { schemaVersion?: unknown } | null)?.schemaVersion
    if (typeof version === 'number' && version > PROVIDER_CATALOG_SCHEMA_VERSION) {
      throw new RpcError(TeamCatalogErrorCode.UnsupportedVersion)
    }
    const parsed = ProviderCatalogIndex.safeParse(json)
    if (!parsed.success) throw new RpcError(TeamCatalogErrorCode.Invalid)
    const seen = new Set<string>()
    const list: (ProviderCatalogIndexEntry & { file: string; teamName?: LocalizedText })[] = []
    for (const raw of parsed.data.plugins) {
      const entry = ProviderCatalogIndexEntry.safeParse(raw)
      if (!entry.success || seen.has(entry.data.id)) continue
      if (entry.data.type !== TEAM_PLUGIN_TYPE) continue
      const file = fileOf(entry.data, source.files)
      if (file === undefined) continue
      seen.add(entry.data.id)
      const teamName = teamNameOf(raw)
      list.push({ ...entry.data, file, ...(teamName ? { teamName } : {}) })
    }
    index = { at: now(), files: source.files, indexUrl: source.indexUrl, entries: list }
    return { source, entries: list }
  }

  const download = async (id: string) => {
    const { source, entries: list } = await entries()
    const entry = list.find((item) => item.id === id)
    if (!entry) throw new RpcError(TeamCatalogErrorCode.NotFound, { id })
    const text = await read(entry.file, TEAM_PLUGIN_MAX_BYTES, source.dualSource)
    const result = { sha256: sha256(text), text, origin: originOf(entry.source, text) }
    downloads.set(id, result)
    return { fetched: result, indexUrl: source.indexUrl }
  }

  return {
    async list(input) {
      const { source, entries: list } = await entries(input)
      const plugins = list.map((entry): TeamCatalogItem => {
        const icon =
          entry.icon === undefined ? undefined : resolveAssetUrl(entry.icon, source.indexUrl)
        const name = entry.teamName ?? indexNameFallback(entry.name)
        return {
          id: entry.id,
          name,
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
      const { replaces, plugin, agents } = options.plugins.previewText(fetched.text, {
        base: indexUrl,
        expectId: id,
        origin: fetched.origin,
      })
      return { replaces, sha256: fetched.sha256, plugin, agents }
    },

    async install({ id, sha256: expected, replaceAgents }) {
      const { entries: list } = await entries()
      const entry = list.find((item) => item.id === id)
      if (!entry) throw new RpcError(TeamCatalogErrorCode.NotFound, { id })
      assertCatalogAllowsInstall({
        list: () => options.plugins.list(),
        id,
        catalogVersion: entry.version,
        sameVersion: teamCatalogVersionSame,
        alreadyInstalledCode: TeamCatalogErrorCode.AlreadyInstalled,
      })
      const { fetched, indexUrl } = await download(id)
      if (fetched.sha256 !== expected) throw new RpcError(TeamCatalogErrorCode.Changed, { id })
      const result = options.plugins.installText(
        fetched.text,
        {
          base: indexUrl ?? `${OFFICIAL_TEAM_CATALOG.files}index.json`,
          expectId: id,
          origin: fetched.origin,
        },
        { replaceAgents },
      )
      downloads.delete(id)
      return result
    },
  }
}
