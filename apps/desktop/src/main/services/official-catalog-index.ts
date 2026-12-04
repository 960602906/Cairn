/**
 * 官方插件目录双源加载：GitHub 与 Gitee 是同一份 `index.json` 的两个镜像。
 * 各 `*-catalog-service` 共用此会话，保证列表、预览与安装使用同一文件根地址。
 */
import {
  RpcError,
  type OfficialCatalogListMeta,
  type OfficialCatalogListParams,
  type OfficialCatalogOrigin,
} from '@cairn/protocol'
import { SafeFetchError, safeFetch } from './safe-fetch.js'

export const OFFICIAL_CATALOG_SOURCES = {
  github: {
    page: 'https://github.com/960602906/cairn-provider-plugins',
    files: 'https://raw.githubusercontent.com/960602906/cairn-provider-plugins/main/',
  },
  gitee: {
    page: 'https://gitee.com/qin18502331997/cairn-provider-plugins',
    files: 'https://gitee.com/qin18502331997/cairn-provider-plugins/raw/main/',
  },
} as const satisfies Record<
  OfficialCatalogOrigin,
  { readonly page: string; readonly files: string }
>

/** @deprecated 使用 {@link OFFICIAL_CATALOG_SOURCES.github} */
export const OFFICIAL_PROVIDER_CATALOG = OFFICIAL_CATALOG_SOURCES.github

const ORIGIN_ORDER: readonly OfficialCatalogOrigin[] = ['github', 'gitee']
const INDEX_MAX_BYTES = 512 * 1024
const TIMEOUT_MS = 15_000
const INDEX_TTL_MS = 60_000

const sharedPin: { current?: OfficialCatalogOrigin | undefined } = {}
const sharedIndexCache = new Map<string, IndexCacheEntry>()
let sharedActive: OfficialCatalogActiveSource | undefined

export interface OfficialCatalogIndexErrorCodes {
  readonly unreachable: string
  readonly invalid: string
}

export interface OfficialCatalogIndexSessionOptions {
  readonly fetch?: typeof fetch
  readonly now?: () => number
  /** 测试或 `CAIRN_PROVIDER_CATALOG_URL`：单源模式，不做双源竞速。 */
  readonly filesOverride?: string
  readonly pageOverride?: string
  readonly errors: OfficialCatalogIndexErrorCodes
}

export interface OfficialCatalogActiveSource extends OfficialCatalogListMeta {
  readonly files: string
  readonly indexUrl: string
  readonly dualSource: boolean
  readonly indexText: string
}

export interface OfficialCatalogIndexSession {
  load(input?: OfficialCatalogListParams): Promise<OfficialCatalogActiveSource>
  active(): OfficialCatalogActiveSource | undefined
}

type IndexCacheEntry = { readonly at: number; readonly text: string }

const readIndex = async (
  files: string,
  options: Pick<OfficialCatalogIndexSessionOptions, 'fetch' | 'errors'> & {
    readonly publicOnly: boolean
  },
): Promise<string> => {
  const url = `${files}index.json`
  try {
    const response = await safeFetch(url, {
      ...(options.fetch ? { fetch: options.fetch } : {}),
      accept: 'application/json, text/plain;q=0.5',
      maxBytes: INDEX_MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
      ...(options.publicOnly ? {} : { publicOnly: false, allowHttp: true }),
    })
    return response.body.toString('utf8')
  } catch (error) {
    if (error instanceof SafeFetchError && error.reason === 'too_large') {
      throw new RpcError(options.errors.invalid)
    }
    const status = error instanceof SafeFetchError ? error.status : undefined
    throw new RpcError(options.errors.unreachable, status === undefined ? undefined : { status })
  }
}

const originFailed = (error: unknown, unreachableCode: string) =>
  error instanceof RpcError && error.code === unreachableCode

/** @internal 测试之间重置共享的固定来源与缓存。 */
export function resetOfficialCatalogIndexSessionForTests() {
  sharedPin.current = undefined
  sharedIndexCache.clear()
  sharedActive = undefined
}

export function createOfficialCatalogIndexSession(
  options: OfficialCatalogIndexSessionOptions,
): OfficialCatalogIndexSession {
  const now = options.now ?? Date.now
  const overrideFiles = options.filesOverride
  const overridePage = options.pageOverride
  const dualSource = overrideFiles === undefined

  const cachedText = async (files: string, publicOnly: boolean): Promise<string> => {
    const hit = sharedIndexCache.get(files)
    if (hit && now() - hit.at < INDEX_TTL_MS) return hit.text
    const text = await readIndex(files, { ...options, publicOnly })
    sharedIndexCache.set(files, { at: now(), text })
    return text
  }

  const normalizeFiles = (base: string) => (base.endsWith('/') ? base : `${base}/`)

  const fromOrigin = (
    origin: OfficialCatalogOrigin,
    meta: Pick<OfficialCatalogListMeta, 'fallbackFrom' | 'pinned'>,
    indexText: string,
    filesBase: string,
    page: string,
  ): OfficialCatalogActiveSource => {
    const files = normalizeFiles(filesBase)
    return {
      source: page,
      origin,
      files,
      indexUrl: `${files}index.json`,
      indexText,
      dualSource,
      pinned: meta.pinned,
      ...(meta.fallbackFrom ? { fallbackFrom: meta.fallbackFrom } : {}),
    }
  }

  const loadDual = async (
    input?: OfficialCatalogListParams,
  ): Promise<OfficialCatalogActiveSource> => {
    if (input?.pin !== undefined) {
      sharedPin.current = input.pin
      sharedIndexCache.delete(OFFICIAL_CATALOG_SOURCES[input.pin].files)
    }

    if (sharedPin.current === undefined && sharedActive && !sharedActive.pinned) {
      const hit = sharedIndexCache.get(sharedActive.files)
      if (hit && now() - hit.at < INDEX_TTL_MS) return sharedActive
    }

    if (sharedPin.current !== undefined) {
      const pinned = sharedPin.current
      try {
        const spec = OFFICIAL_CATALOG_SOURCES[pinned]
        const indexText = await cachedText(spec.files, true)
        sharedActive = fromOrigin(pinned, { pinned: true }, indexText, spec.files, spec.page)
        return sharedActive
      } catch (error) {
        if (!originFailed(error, options.errors.unreachable)) throw error
        throw new RpcError(options.errors.unreachable)
      }
    }

    const attempts = await Promise.all(
      ORIGIN_ORDER.map(async (origin) => {
        const spec = OFFICIAL_CATALOG_SOURCES[origin]
        try {
          const indexText = await cachedText(spec.files, true)
          return { origin, ok: true as const, indexText, spec }
        } catch (error) {
          if (!originFailed(error, options.errors.unreachable)) throw error
          return { origin, ok: false as const }
        }
      }),
    )

    const ok = attempts.filter((item) => item.ok)
    if (ok.length === 0) {
      throw new RpcError(options.errors.unreachable, { bothFailed: true })
    }

    const chosen = ok.find((item) => item.origin === 'github') ?? ok[0]!
    const fallbackFrom = ok.length === 1 ? ORIGIN_ORDER.find((o) => o !== chosen.origin) : undefined
    sharedActive = fromOrigin(
      chosen.origin,
      { pinned: false, ...(fallbackFrom ? { fallbackFrom } : {}) },
      chosen.indexText,
      chosen.spec.files,
      chosen.spec.page,
    )
    return sharedActive
  }

  const loadOverride = async (): Promise<OfficialCatalogActiveSource> => {
    const files = normalizeFiles(overrideFiles!)
    const indexText = await cachedText(files, false)
    sharedActive = {
      source: overridePage ?? overrideFiles!,
      origin: 'github',
      files,
      indexUrl: `${files}index.json`,
      indexText,
      dualSource: false,
      pinned: false,
    }
    return sharedActive
  }

  return {
    async load(input) {
      return dualSource ? loadDual(input) : loadOverride()
    },
    active() {
      return sharedActive
    },
  }
}
