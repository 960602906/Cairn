/**
 * Agent 模板插件（ADR-0057）：应用数据目录 `agent-plugins/` 下的 JSON 文件。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  parseAgentPlugin,
  resolveAgentPluginIcons,
  AGENT_PLUGIN_MAX_BYTES,
  AgentPluginError,
  AgentPluginErrorCode,
  agentPluginInfo,
  validateAgentPluginForInstall,
  type AgentValidationContext,
} from '@cairn/core'
import {
  RpcError,
  AGENT_PLUGIN_ID_PATTERN,
  type PluginOrigin,
  type AgentPluginInfo,
  type AgentPluginManifest,
  type AgentPluginSkipped,
} from '@cairn/protocol'

export interface AgentPluginServiceOptions {
  readonly dir: string
  readonly pickFile?: () => Promise<string | undefined>
  readonly validationContext?: () => AgentValidationContext
  /** 用户/导入 Agent 是否已占用同 id（storage）；插件不得覆盖。 */
  readonly userAgentOccupied?: (id: string) => boolean
}

export interface AgentPluginService {
  list(): { plugins: AgentPluginInfo[]; skipped: AgentPluginSkipped[] }
  get(agentId: string): AgentPluginManifest | undefined
  pick(): Promise<{ path?: string }>
  install(input: {
    path: string
    confirm?: boolean | undefined
    replaceUserAgent?: boolean | undefined
  }): {
    installed: boolean
    replaces: boolean
    plugin: AgentPluginInfo
  }
  previewText(
    text: string,
    source: TextSource,
  ): {
    replaces: boolean
    plugin: AgentPluginInfo
  }
  installText(
    text: string,
    source: TextSource,
    options?: { readonly replaceUserAgent?: boolean },
  ): {
    installed: true
    replaces: boolean
    plugin: AgentPluginInfo
  }
  remove(input: { id: string }): { wasOfficial: boolean }
  originOf(id: string): PluginOrigin | undefined
}

export interface TextSource {
  readonly base?: string
  readonly expectId?: string
  readonly origin?: Exclude<PluginOrigin, 'local'>
}

export const AGENT_PROVENANCE_FILE = '.provenance.json'

interface Provenance {
  readonly origin: Exclude<PluginOrigin, 'local'>
  readonly sha256: string
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

interface Loaded {
  readonly file: string
  readonly manifest: AgentPluginManifest
  readonly info: AgentPluginInfo
  readonly sha256: string
}

const missing = (error: unknown) => {
  const code = (error as { code?: unknown }).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function rethrow(error: unknown): never {
  if (error instanceof AgentPluginError) {
    throw new RpcError(error.code, error.path ? { path: error.path } : undefined)
  }
  throw error
}

function load(file: string): {
  manifest: AgentPluginManifest
  info: AgentPluginInfo
  sha256: string
} {
  const stat = fs.lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AgentPluginError(AgentPluginErrorCode.Invalid, 'Not a regular file.')
  }
  if (stat.size > AGENT_PLUGIN_MAX_BYTES) {
    throw new AgentPluginError(AgentPluginErrorCode.TooLarge, 'The plugin file is too large.')
  }
  const text = fs.readFileSync(file, 'utf8')
  return { ...parse(text), sha256: sha256(text) }
}

function parse(
  text: string,
  base?: string,
  origin: PluginOrigin = 'local',
): { manifest: AgentPluginManifest; info: AgentPluginInfo } {
  const parsed = parseAgentPlugin(text)
  const manifest = base === undefined ? parsed : resolveAgentPluginIcons(parsed, base)
  return { manifest, info: agentPluginInfo(manifest, origin) }
}

const serialize = (manifest: AgentPluginManifest) => `${JSON.stringify(manifest, null, 2)}\n`

const codeOf = (error: unknown): string =>
  error instanceof AgentPluginError ? error.code : AgentPluginErrorCode.Invalid

export function createAgentPluginService(options: AgentPluginServiceOptions): AgentPluginService {
  const provenanceFile = path.join(options.dir, AGENT_PROVENANCE_FILE)
  const validationContext =
    options.validationContext ??
    (() => ({ knownTools: [], mcpServers: [], mcpTools: [], skillNames: [], hasModel: () => true }))

  const readProvenance = (): Record<string, Provenance> => {
    try {
      const raw = JSON.parse(fs.readFileSync(provenanceFile, 'utf8')) as { plugins?: unknown }
      const out: Record<string, Provenance> = {}
      for (const [id, value] of Object.entries((raw.plugins ?? {}) as Record<string, unknown>)) {
        const record = value as Partial<Provenance> | null
        if (
          (record?.origin === 'official' || record?.origin === 'third-party') &&
          typeof record.sha256 === 'string'
        ) {
          out[id] = { origin: record.origin, sha256: record.sha256 }
        }
      }
      return out
    } catch {
      return {}
    }
  }

  const writeProvenance = (id: string, record: Provenance | undefined) => {
    const all = readProvenance()
    if (record) all[id] = record
    else if (id in all) delete all[id]
    else return
    fs.mkdirSync(options.dir, { recursive: true })
    const temp = `${provenanceFile}.${process.pid}.tmp`
    fs.writeFileSync(temp, `${JSON.stringify({ version: 1, plugins: all }, null, 2)}\n`)
    fs.renameSync(temp, provenanceFile)
  }

  const scan = (): { loaded: Loaded[]; all: Loaded[]; skipped: AgentPluginSkipped[] } => {
    let names: string[]
    try {
      names = fs.readdirSync(options.dir)
    } catch (error) {
      if (missing(error)) return { loaded: [], all: [], skipped: [] }
      throw error
    }
    const loaded: Loaded[] = []
    const all: Loaded[] = []
    const skipped: AgentPluginSkipped[] = []
    const seen = new Set<string>()
    const provenance = readProvenance()
    for (const name of names
      .filter((n) => !n.startsWith('.') && n.toLowerCase().endsWith('.json'))
      .sort()) {
      const file = path.join(options.dir, name)
      try {
        const loadedFile = load(file)
        const { manifest } = loadedFile
        const record = provenance[manifest.id]
        const origin: PluginOrigin =
          record !== undefined &&
          record.sha256 === loadedFile.sha256 &&
          path.basename(file) === `${manifest.id}.json`
            ? record.origin
            : 'local'
        const info = { ...loadedFile.info, origin }
        all.push({ file, manifest, info, sha256: loadedFile.sha256 })
        if (seen.has(manifest.id)) {
          skipped.push({ file: name, code: AgentPluginErrorCode.Duplicate })
          continue
        }
        seen.add(manifest.id)
        loaded.push({ file, manifest, info, sha256: loadedFile.sha256 })
      } catch (error) {
        if (missing(error)) continue
        skipped.push({ file: name, code: codeOf(error) })
      }
    }
    return { loaded, all, skipped }
  }

  const existingOf = (id: string) => scan().all.filter((item) => item.manifest.id === id)

  const userOccupied = (id: string) => options.userAgentOccupied?.(id) ?? false

  const wouldReplace = (id: string) => existingOf(id).length > 0 || userOccupied(id)

  const assertCanInstall = (id: string, replaceUserAgent: boolean | undefined) => {
    if (!userOccupied(id)) return
    if (replaceUserAgent === true) return
    throw new RpcError(AgentPluginErrorCode.UserAgentOccupied, { id })
  }

  const parseText = (text: string, source: TextSource) => {
    let parsed: { manifest: AgentPluginManifest; info: AgentPluginInfo }
    try {
      parsed = parse(text, source.base, source.origin)
    } catch (error) {
      rethrow(error)
    }
    if (source.expectId !== undefined && parsed.manifest.id !== source.expectId) {
      throw new RpcError('agents.catalog.invalid', { id: source.expectId })
    }
    validateAgentPluginForInstall(parsed.manifest, validationContext())
    return parsed
  }

  return {
    list() {
      const { loaded, skipped } = scan()
      return { plugins: loaded.map((item) => item.info), skipped }
    },

    get(agentId) {
      const item = scan().loaded.find((entry) => entry.manifest.id === agentId)
      return item?.manifest
    },

    originOf(id) {
      return scan().loaded.find((entry) => entry.manifest.id === id)?.info.origin
    },

    async pick() {
      const picked = await options.pickFile?.()
      return picked === undefined ? {} : { path: picked }
    },

    install({ path: source, confirm, replaceUserAgent }) {
      let parsed: { manifest: AgentPluginManifest; info: AgentPluginInfo }
      try {
        parsed = load(source)
      } catch (error) {
        if (missing(error)) throw new RpcError(AgentPluginErrorCode.NotFound)
        rethrow(error)
      }
      try {
        validateAgentPluginForInstall(parsed.manifest, validationContext())
      } catch (error) {
        rethrow(error)
      }
      if (confirm !== true) {
        return {
          installed: false,
          replaces: wouldReplace(parsed.manifest.id),
          plugin: parsed.info,
        }
      }
      assertCanInstall(parsed.manifest.id, replaceUserAgent)
      const text = serialize(parsed.manifest)
      const existing = existingOf(parsed.manifest.id)
      fs.mkdirSync(options.dir, { recursive: true })
      const dest = path.join(options.dir, `${parsed.manifest.id}.json`)
      const temp = `${dest}.${process.pid}.tmp`
      fs.writeFileSync(temp, text)
      fs.renameSync(temp, dest)
      writeProvenance(parsed.manifest.id, undefined)
      for (const item of existing) {
        if (path.resolve(item.file) !== path.resolve(dest)) fs.rmSync(item.file, { force: true })
      }
      return {
        installed: true,
        replaces: existing.length > 0,
        plugin: parsed.info,
      }
    },

    previewText(text, source) {
      const parsed = parseText(text, source)
      return {
        replaces: wouldReplace(parsed.manifest.id),
        plugin: parsed.info,
      }
    },

    installText(text, source, installOptions) {
      const parsed = parseText(text, source)
      assertCanInstall(parsed.manifest.id, installOptions?.replaceUserAgent)
      const existing = existingOf(parsed.manifest.id)
      fs.mkdirSync(options.dir, { recursive: true })
      const dest = path.join(options.dir, `${parsed.manifest.id}.json`)
      const temp = `${dest}.${process.pid}.tmp`
      const serialized = serialize(parsed.manifest)
      fs.writeFileSync(temp, serialized)
      fs.renameSync(temp, dest)
      writeProvenance(
        parsed.manifest.id,
        source.origin ? { origin: source.origin, sha256: sha256(serialized) } : undefined,
      )
      for (const item of existing) {
        if (path.resolve(item.file) !== path.resolve(dest)) fs.rmSync(item.file, { force: true })
      }
      return {
        installed: true,
        replaces: existing.length > 0,
        plugin: parsed.info,
      }
    },

    remove({ id }) {
      if (!AGENT_PLUGIN_ID_PATTERN.test(id)) {
        throw new RpcError(AgentPluginErrorCode.NotFound, { id })
      }
      const matches = scan().all.filter((item) => item.manifest.id === id)
      if (matches.length === 0) throw new RpcError(AgentPluginErrorCode.NotFound, { id })
      const wasOfficial = matches.some((item) => item.info.origin === 'official')
      for (const item of matches) fs.rmSync(item.file, { force: true })
      writeProvenance(id, undefined)
      return { wasOfficial }
    },
  }
}
