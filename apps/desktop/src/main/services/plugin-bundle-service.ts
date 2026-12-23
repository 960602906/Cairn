/**
 * 统一声明式插件包（Plugin Bundle）服务（ADR-0072，M16-01）。
 *
 * 严格遵守零复制与只读原位挂载：
 * - 扫描插件根目录（拒绝任何符号链接逃逸，限制 ≤ 200 文件、≤ 20 MB），计算规范化内容树 `contentSha256`；
 * - 提取 6 类资产摘要（skills / rules / commands / agents / hookCommands / mcpServers）；
 * - 含可执行能力（`hooks` / `mcp`）的插件必须针对当前 `contentSha256` 经用户显式信任后才激活其可执行部分；
 * - 磁盘文件任意 1 字节改动即进入 `hash_changed` 并 fail-closed 暂停可执行能力；
 * - 安全模式（ADR-0065）下全局暂停所有插件。
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import type { GitRunner } from '@cairn/checkpoint'
import {
  computePluginTrustState,
  isPluginActive,
  pluginNamespaceAgent,
  pluginNamespaceCommand,
  pluginNamespaceSkill,
  validatePluginManifest,
  validatePluginRelativePath,
} from '@cairn/core'
import {
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_MAX_FILES,
  PLUGIN_MAX_TOTAL_BYTES,
  RpcError,
  type PluginBundleSummary,
  type PluginCapabilitySummary,
  type PluginCatalog,
  type PluginCatalogEntry,
  type PluginManifest,
  type PluginSourceType,
  type PluginTrustState,
  listPluginCatalogSourceUrls,
  resolvePluginCatalogUrl,
} from '@cairn/protocol'
import type { PluginBundleRecord, Storage } from '@cairn/storage'
import { fetchPluginCatalog, mergePluginCatalogs } from './plugin-catalog-fetch.js'
import {
  materializePluginGitCheckout,
  parsePluginGitSourceRef,
  pluginGitSourceRefOf,
  migratePluginCacheDir,
  pluginCacheDirName,
  removePluginCacheDir,
} from './plugin-git-install.js'

export interface PluginBundleServiceOptions {
  readonly storage: Pick<Storage, 'pluginBundles'>
  readonly isSafeMode?: () => boolean
  /** 受管 Git 插件缓存根目录（`<userData>/plugin-bundles`）。 */
  readonly cacheRoot?: string
  readonly git?: GitRunner
  readonly getCatalogUrl?: () => string | undefined
  readonly setCatalogUrl?: (url: string | undefined) => void
  readonly fetchImpl?: typeof fetch
}

export interface PluginBundleService {
  list(params?: { readonly projectId?: string | undefined }): {
    readonly safeMode: boolean
    readonly plugins: PluginBundleSummary[]
  }
  install(params: {
    readonly sourceType: PluginSourceType
    readonly sourceRef: string
    readonly cachePluginId?: string | undefined
  }): Promise<{ readonly plugin: PluginBundleSummary }>
  setEnabled(params: {
    readonly pluginId: string
    readonly enabled: boolean
    readonly projectId?: string | undefined
  }): { readonly ok: true }
  trust(params: { readonly pluginId: string; readonly contentSha256: string }): {
    readonly ok: true
    readonly trustState: PluginTrustState
  }
  revokeTrust(params: { readonly pluginId: string }): {
    readonly ok: true
    readonly trustState: PluginTrustState
  }
  remove(params: { readonly pluginId: string }): { readonly ok: true }
  getCatalogUrl(): {
    readonly catalogUrl: string
    readonly configuredCatalogUrl?: string | undefined
    readonly catalogSourceUrls: readonly string[]
  }
  setCatalogUrl(params: { readonly catalogUrl: string | null }): {
    readonly ok: true
    readonly catalogUrl?: string | undefined
  }
  fetchCatalog(params: {
    readonly catalogUrl?: string | undefined
  }): Promise<{ readonly catalog: PluginCatalog }>
  installCatalogEntry(params: { readonly entry: PluginCatalogEntry }): Promise<{
    readonly plugin: PluginBundleSummary
  }>
  /** 返回在指定项目下处于激活态的只读挂载清单（安全模式下为空；未信任插件不含可执行路径）。 */
  activeBundles(projectId?: string): Array<{
    readonly pluginId: string
    readonly installPath: string
    readonly manifest: PluginManifest
    readonly capabilities: PluginCapabilitySummary
    readonly executableAllowed: boolean
  }>
}

interface ScannedBundle {
  readonly manifest: PluginManifest
  readonly contentSha256: string
  readonly capabilities: PluginCapabilitySummary
}

/** 递归扫描插件目录并计算规范化内容树 SHA-256（拒绝符号链接与体积/文件数超限）。 */
export function scanPluginDirectory(rootDir: string): ScannedBundle {
  const rootAbs = resolve(rootDir)
  if (!existsSync(rootAbs) || !lstatSync(rootAbs).isDirectory()) {
    throw new RpcError('plugins.invalid_source', { reason: 'directory_not_found' })
  }
  const manifestPath = join(rootAbs, PLUGIN_MANIFEST_FILENAME)
  if (!existsSync(manifestPath) || lstatSync(manifestPath).isSymbolicLink()) {
    throw new RpcError('plugins.invalid_manifest', { reason: 'manifest_missing' })
  }
  let rawJson: unknown
  try {
    rawJson = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    throw new RpcError('plugins.invalid_manifest', { reason: 'invalid_json' })
  }
  const validated = validatePluginManifest(rawJson)
  if (!validated.ok) {
    throw new RpcError('plugins.invalid_manifest', { reason: validated.error })
  }
  const manifest = validated.manifest

  const files: Array<{ rel: string; abs: string }> = []
  let totalBytes = 0

  const walk = (dir: string) => {
    const entries = readdirSync(dir).sort()
    for (const name of entries) {
      if (name === '.git' || name === 'node_modules') continue
      const full = join(dir, name)
      const st = lstatSync(full)
      if (st.isSymbolicLink()) {
        throw new RpcError('plugins.symlink_rejected', { path: name })
      }
      if (st.isDirectory()) {
        walk(full)
      } else if (st.isFile()) {
        if (files.length >= PLUGIN_MAX_FILES) {
          throw new RpcError('plugins.limit_exceeded', { reason: 'too_many_files' })
        }
        totalBytes += st.size
        if (totalBytes > PLUGIN_MAX_TOTAL_BYTES) {
          throw new RpcError('plugins.limit_exceeded', { reason: 'too_large' })
        }
        const rel = relative(rootAbs, full).split(sep).join('/')
        files.push({ rel, abs: full })
      }
    }
  }
  walk(rootAbs)
  files.sort((a, b) => a.rel.localeCompare(b.rel))

  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file.rel, 'utf8')
    hash.update('\0', 'utf8')
    hash.update(readFileSync(file.abs))
    hash.update('\0', 'utf8')
  }
  const contentSha256 = hash.digest('hex')
  const capabilities = inspectCapabilities(rootAbs, manifest)
  return { manifest, contentSha256, capabilities }
}

function listDirFiles(rootAbs: string, relDir: string | undefined): string[] {
  if (!relDir) return []
  const safe = validatePluginRelativePath(relDir)
  if (!safe) return []
  const full = join(rootAbs, safe)
  if (!existsSync(full) || !lstatSync(full).isDirectory()) return []
  return readdirSync(full)
    .filter((name) => !name.startsWith('.'))
    .sort()
}

function inspectCapabilities(rootAbs: string, manifest: PluginManifest): PluginCapabilitySummary {
  const { contributes, id } = manifest
  const skills = listDirFiles(rootAbs, contributes.skills).map((name) =>
    pluginNamespaceSkill(id, name.replace(/\.md$/i, '')),
  )
  const rules = listDirFiles(rootAbs, contributes.rules)
  const commands = listDirFiles(rootAbs, contributes.commands).map((name) =>
    pluginNamespaceCommand(id, name.replace(/\.md$/i, '')),
  )
  const agents = listDirFiles(rootAbs, contributes.agents).map((name) =>
    pluginNamespaceAgent(id, name.replace(/\.md$/i, '')),
  )

  const hookCommands: string[] = []
  if (contributes.hooks) {
    const safe = validatePluginRelativePath(contributes.hooks)
    const full = safe ? join(rootAbs, safe) : undefined
    if (full && existsSync(full) && lstatSync(full).isFile()) {
      try {
        const parsed = JSON.parse(readFileSync(full, 'utf8')) as {
          hooks?: Array<{ command?: unknown }> | Record<string, Array<{ command?: unknown }>>
        }
        const rawHooks = parsed.hooks
        if (Array.isArray(rawHooks)) {
          for (const h of rawHooks) {
            if (typeof h?.command === 'string') hookCommands.push(h.command)
          }
        } else if (rawHooks && typeof rawHooks === 'object') {
          for (const list of Object.values(rawHooks)) {
            if (!Array.isArray(list)) continue
            for (const h of list) {
              if (typeof h?.command === 'string') hookCommands.push(h.command)
            }
          }
        }
      } catch {
        hookCommands.push('(unparseable hooks.json)')
      }
    }
  }

  const mcpServers: string[] = []
  if (contributes.mcp) {
    const safe = validatePluginRelativePath(contributes.mcp)
    const full = safe ? join(rootAbs, safe) : undefined
    if (full && existsSync(full) && lstatSync(full).isFile()) {
      try {
        const parsed = JSON.parse(readFileSync(full, 'utf8')) as {
          mcpServers?: Record<string, unknown>
          servers?: Record<string, unknown>
        }
        const map = parsed.mcpServers ?? parsed.servers
        if (map && typeof map === 'object') {
          mcpServers.push(...Object.keys(map).sort())
        }
      } catch {
        mcpServers.push('(unparseable mcp.json)')
      }
    }
  }

  const hasExecutable = hookCommands.length > 0 || mcpServers.length > 0
  return { skills, rules, commands, agents, hookCommands, mcpServers, hasExecutable }
}

function toSummary(
  record: PluginBundleRecord,
  scanned: ScannedBundle | undefined,
  projectOverride?: boolean,
): PluginBundleSummary {
  const capabilities: PluginCapabilitySummary = scanned?.capabilities ?? {
    skills: [],
    rules: [],
    commands: [],
    agents: [],
    hookCommands: [],
    mcpServers: [],
    hasExecutable: record.trustState !== 'text_only',
  }
  const currentSha256 = scanned?.contentSha256 ?? record.contentSha256
  const trustState = computePluginTrustState({
    hasExecutable: capabilities.hasExecutable,
    currentSha256,
    storedTrustState: record.trustState,
    storedTrustedSha256: record.trustedSha256,
  })
  return {
    id: record.pluginId,
    version: scanned?.manifest.version ?? record.version,
    name: scanned?.manifest.name ?? record.name,
    description: scanned?.manifest.description ?? record.description,
    ...(record.license ? { license: record.license } : {}),
    sourceType: record.sourceType,
    sourceRef: record.sourceRef,
    installPath: record.installPath,
    contentSha256: currentSha256,
    ...(record.trustedSha256 ? { trustedSha256: record.trustedSha256 } : {}),
    trustState,
    enabledGlobal: record.enabledGlobal,
    ...(projectOverride === undefined ? {} : { projectEnabled: projectOverride }),
    capabilities,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
  }
}

export function createPluginBundleService(
  options: PluginBundleServiceOptions,
): PluginBundleService {
  const safeScan = (installPath: string): ScannedBundle | undefined => {
    try {
      return scanPluginDirectory(installPath)
    } catch {
      return undefined
    }
  }

  const installImpl = async ({
    sourceType,
    sourceRef,
    cachePluginId,
  }: {
    readonly sourceType: PluginSourceType
    readonly sourceRef: string
    readonly cachePluginId?: string | undefined
  }): Promise<{ readonly plugin: PluginBundleSummary }> => {
    let installPath: string
    let normalizedRef = sourceRef
    let checkoutPluginId: string | undefined
    if (sourceType === 'local') {
      installPath = resolve(sourceRef)
    } else if (sourceType === 'git') {
      if (!options.cacheRoot || !options.git) {
        throw new RpcError('plugins.unsupported_source', { sourceType })
      }
      const source = parsePluginGitSourceRef(sourceRef)
      normalizedRef = pluginGitSourceRefOf(source)
      const existingByRef = options.storage.pluginBundles
        .list()
        .find((record) => record.sourceType === 'git' && record.sourceRef === normalizedRef)
      checkoutPluginId =
        cachePluginId ??
        existingByRef?.pluginId ??
        createHash('sha256').update(normalizedRef).digest('hex').slice(0, 16)
      const { pluginRoot } = await materializePluginGitCheckout({
        git: options.git,
        cacheRoot: options.cacheRoot,
        pluginId: checkoutPluginId,
        source,
      })
      installPath = pluginRoot
    } else {
      throw new RpcError('plugins.unsupported_source', { sourceType })
    }
    let scanned = scanPluginDirectory(installPath)
    if (sourceType === 'git' && options.cacheRoot && checkoutPluginId !== undefined) {
      const manifestId = scanned.manifest.id
      if (pluginCacheDirName(checkoutPluginId) !== pluginCacheDirName(manifestId)) {
        migratePluginCacheDir(options.cacheRoot, checkoutPluginId, manifestId)
        const oldBase = join(options.cacheRoot, pluginCacheDirName(checkoutPluginId))
        const newBase = join(options.cacheRoot, pluginCacheDirName(manifestId))
        installPath = installPath.replace(oldBase, newBase)
        scanned = scanPluginDirectory(installPath)
      }
    }
    if (
      cachePluginId !== undefined &&
      cachePluginId !== scanned.manifest.id &&
      sourceType === 'git' &&
      options.cacheRoot
    ) {
      removePluginCacheDir(options.cacheRoot, installPath)
      throw new RpcError('plugins.invalid_manifest', {
        reason: 'catalog_id_mismatch',
        expected: cachePluginId,
        actual: scanned.manifest.id,
      })
    }
    const existing = options.storage.pluginBundles.get(scanned.manifest.id)
    const trustState = computePluginTrustState({
      hasExecutable: scanned.capabilities.hasExecutable,
      currentSha256: scanned.contentSha256,
      storedTrustState: existing?.trustState ?? 'untrusted',
      storedTrustedSha256: existing?.trustedSha256,
    })
    const record = options.storage.pluginBundles.upsert({
      pluginId: scanned.manifest.id,
      version: scanned.manifest.version,
      name: scanned.manifest.name,
      description: scanned.manifest.description,
      ...(scanned.manifest.license ? { license: scanned.manifest.license } : {}),
      sourceType,
      sourceRef: normalizedRef,
      installPath,
      contentSha256: scanned.contentSha256,
      ...(trustState === 'trusted' && existing?.trustedSha256
        ? { trustedSha256: existing.trustedSha256 }
        : {}),
      trustState,
      enabledGlobal: existing?.enabledGlobal ?? true,
    })
    return { plugin: toSummary(record, scanned) }
  }

  return {
    list(params) {
      const safeMode = options.isSafeMode?.() ?? false
      const overrides = params?.projectId
        ? options.storage.pluginBundles.getProjectOverrides(params.projectId)
        : new Map<string, boolean>()
      const plugins = options.storage.pluginBundles
        .list()
        .map((record) =>
          toSummary(record, safeScan(record.installPath), overrides.get(record.pluginId)),
        )
      return { safeMode, plugins }
    },

    install: installImpl,

    setEnabled({ pluginId, enabled, projectId }) {
      if (projectId !== undefined) {
        options.storage.pluginBundles.setProjectOverride(projectId, pluginId, enabled)
      } else {
        options.storage.pluginBundles.setEnabledGlobal(pluginId, enabled)
      }
      return { ok: true }
    },

    trust({ pluginId, contentSha256 }) {
      const record = options.storage.pluginBundles.get(pluginId)
      if (!record) throw new RpcError('plugins.not_found', { pluginId })
      const scanned = scanPluginDirectory(record.installPath)
      if (scanned.contentSha256 !== contentSha256) {
        throw new RpcError('plugins.hash_mismatch', { pluginId })
      }
      const trustState: PluginTrustState = scanned.capabilities.hasExecutable
        ? 'trusted'
        : 'text_only'
      options.storage.pluginBundles.setTrust(
        pluginId,
        trustState,
        trustState === 'trusted' ? contentSha256 : undefined,
      )
      return { ok: true, trustState }
    },

    revokeTrust({ pluginId }) {
      const record = options.storage.pluginBundles.get(pluginId)
      if (!record) throw new RpcError('plugins.not_found', { pluginId })
      const scanned = safeScan(record.installPath)
      const trustState: PluginTrustState =
        scanned && !scanned.capabilities.hasExecutable ? 'text_only' : 'untrusted'
      options.storage.pluginBundles.setTrust(pluginId, trustState, undefined)
      return { ok: true, trustState }
    },

    remove({ pluginId }) {
      const record = options.storage.pluginBundles.get(pluginId)
      if (record && options.cacheRoot) {
        removePluginCacheDir(options.cacheRoot, record.installPath)
      }
      options.storage.pluginBundles.remove(pluginId)
      return { ok: true }
    },

    getCatalogUrl() {
      const configured = options.getCatalogUrl?.()
      const catalogSourceUrls = listPluginCatalogSourceUrls(configured)
      return {
        catalogUrl: resolvePluginCatalogUrl(configured),
        catalogSourceUrls,
        ...(configured?.trim() ? { configuredCatalogUrl: configured.trim() } : {}),
      }
    },

    setCatalogUrl({ catalogUrl }) {
      const next = catalogUrl === null || catalogUrl.trim() === '' ? undefined : catalogUrl.trim()
      options.setCatalogUrl?.(next)
      return {
        ok: true,
        catalogUrl: resolvePluginCatalogUrl(next),
        catalogSourceUrls: listPluginCatalogSourceUrls(next),
        ...(next ? { configuredCatalogUrl: next } : {}),
      }
    },

    async fetchCatalog(params) {
      const urls = params.catalogUrl?.trim()
        ? [params.catalogUrl.trim()]
        : [...listPluginCatalogSourceUrls(options.getCatalogUrl?.())]
      const catalogs = await Promise.all(
        urls.map((url) => fetchPluginCatalog(url, options.fetchImpl)),
      )
      return { catalog: mergePluginCatalogs(catalogs) }
    },

    async installCatalogEntry({ entry }) {
      const sourceRef = pluginGitSourceRefOf({
        repoUrl: entry.repoUrl,
        ref: entry.ref,
        ...(entry.subpath ? { subpath: entry.subpath } : {}),
      })
      return installImpl({ sourceType: 'git', sourceRef, cachePluginId: entry.id })
    },

    activeBundles(projectId) {
      const safeMode = options.isSafeMode?.() ?? false
      if (safeMode) return []
      const overrides = projectId
        ? options.storage.pluginBundles.getProjectOverrides(projectId)
        : new Map<string, boolean>()
      const out: ReturnType<PluginBundleService['activeBundles']> = []
      for (const record of options.storage.pluginBundles.list()) {
        const active = isPluginActive({
          enabledGlobal: record.enabledGlobal,
          projectOverride: overrides.get(record.pluginId),
          safeMode,
        })
        if (!active) continue
        const scanned = safeScan(record.installPath)
        if (!scanned) continue
        const trustState = computePluginTrustState({
          hasExecutable: scanned.capabilities.hasExecutable,
          currentSha256: scanned.contentSha256,
          storedTrustState: record.trustState,
          storedTrustedSha256: record.trustedSha256,
        })
        out.push({
          pluginId: record.pluginId,
          installPath: record.installPath,
          manifest: scanned.manifest,
          capabilities: scanned.capabilities,
          executableAllowed: trustState === 'trusted',
        })
      }
      return out
    },
  }
}
