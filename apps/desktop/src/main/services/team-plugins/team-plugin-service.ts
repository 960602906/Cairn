/**
 * 团队模板插件（ADR-0055）：应用数据目录 `team-plugins/` 下的 JSON 文件。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  agentForTeamValidation,
  builtinAgent,
  isBuiltinAgentId,
  OFFICIAL_DELEGATION_AGENT_IDS,
  parseTeamPlugin,
  resolveTeamPluginIcons,
  TEAM_PLUGIN_MAX_BYTES,
  TeamPluginError,
  TeamPluginErrorCode,
  teamPluginInfo,
  validateTeamPluginForInstall,
  type TeamValidationContext,
} from '@cairn/core'
import {
  RpcError,
  TEAM_PLUGIN_ID_PATTERN,
  type AgentDraftFields,
  type PluginOrigin,
  type TeamPluginInfo,
  type TeamPluginInstallAgentPreview,
  type TeamPluginManifest,
  type TeamPluginSkipped,
} from '@cairn/protocol'
import type { AgentService } from '../agent-service.js'

export interface TeamPluginServiceOptions {
  readonly dir: string
  readonly pickFile?: () => Promise<string | undefined>
  readonly agents: Pick<AgentService, 'importPublishedFromPlugin' | 'get' | 'agentExists'>
}

export interface TeamPluginService {
  list(): { plugins: TeamPluginInfo[]; skipped: TeamPluginSkipped[] }
  get(teamId: string): TeamPluginManifest | undefined
  pick(): Promise<{ path?: string }>
  install(input: {
    path: string
    confirm?: boolean | undefined
    replaceAgents?: boolean | undefined
  }): {
    installed: boolean
    replaces: boolean
    plugin: TeamPluginInfo
    agents: TeamPluginInstallAgentPreview
  }
  previewText(
    text: string,
    source: TextSource,
  ): {
    replaces: boolean
    plugin: TeamPluginInfo
    agents: TeamPluginInstallAgentPreview
  }
  installText(
    text: string,
    source: TextSource,
    options?: { replaceAgents?: boolean | undefined },
  ): {
    installed: true
    replaces: boolean
    plugin: TeamPluginInfo
    agents: TeamPluginInstallAgentPreview
  }
  remove(input: { id: string }): { wasOfficial: boolean }
  originOf(id: string): PluginOrigin | undefined
}

export interface TextSource {
  readonly base?: string
  readonly expectId?: string
  readonly origin?: Exclude<PluginOrigin, 'local'>
}

export const TEAM_PROVENANCE_FILE = '.provenance.json'

interface Provenance {
  readonly origin: Exclude<PluginOrigin, 'local'>
  readonly sha256: string
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

interface Loaded {
  readonly file: string
  readonly manifest: TeamPluginManifest
  readonly info: TeamPluginInfo
  readonly sha256: string
}

const missing = (error: unknown) => {
  const code = (error as { code?: unknown }).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function rethrow(error: unknown): never {
  if (error instanceof TeamPluginError) {
    throw new RpcError(error.code, error.path ? { path: error.path } : undefined)
  }
  throw error
}

function load(file: string): {
  manifest: TeamPluginManifest
  info: TeamPluginInfo
  sha256: string
} {
  const stat = fs.lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new TeamPluginError(TeamPluginErrorCode.Invalid, 'Not a regular file.')
  }
  if (stat.size > TEAM_PLUGIN_MAX_BYTES) {
    throw new TeamPluginError(TeamPluginErrorCode.TooLarge, 'The plugin file is too large.')
  }
  const text = fs.readFileSync(file, 'utf8')
  return { ...parse(text), sha256: sha256(text) }
}

function parse(
  text: string,
  base?: string,
  origin: PluginOrigin = 'local',
): { manifest: TeamPluginManifest; info: TeamPluginInfo } {
  const parsed = parseTeamPlugin(text)
  const manifest = base === undefined ? parsed : resolveTeamPluginIcons(parsed, base)
  return { manifest, info: teamPluginInfo(manifest, origin) }
}

const serialize = (manifest: TeamPluginManifest) => `${JSON.stringify(manifest, null, 2)}\n`

const codeOf = (error: unknown): string =>
  error instanceof TeamPluginError ? error.code : TeamPluginErrorCode.Invalid

export function createTeamPluginService(options: TeamPluginServiceOptions): TeamPluginService {
  const provenanceFile = path.join(options.dir, TEAM_PROVENANCE_FILE)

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

  const scan = (): { loaded: Loaded[]; all: Loaded[]; skipped: TeamPluginSkipped[] } => {
    let names: string[]
    try {
      names = fs.readdirSync(options.dir)
    } catch (error) {
      if (missing(error)) return { loaded: [], all: [], skipped: [] }
      throw error
    }
    const loaded: Loaded[] = []
    const all: Loaded[] = []
    const skipped: TeamPluginSkipped[] = []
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
          skipped.push({ file: name, code: TeamPluginErrorCode.Duplicate })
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

  const validationContext = (manifest: TeamPluginManifest): TeamValidationContext => {
    const bundledIds = (manifest.agents ?? []).map((agent) => agent.id)
    const installedDelegationIds = OFFICIAL_DELEGATION_AGENT_IDS.filter((id) =>
      options.agents.agentExists(id),
    )
    const delegationContextAgentIds = [...new Set([...bundledIds, ...installedDelegationIds])]

    const resolve = (
      agentId: string,
    ): ReturnType<typeof options.agents.get>['published'] | undefined => {
      for (const bundled of manifest.agents ?? []) {
        if (bundled.id === agentId) {
          const { id: _id, ...fields } = bundled
          return {
            id: agentId,
            version: 1,
            source: 'imported' as const,
            status: 'published' as const,
            ...fields,
            createdAt: 0,
            updatedAt: 0,
            schemaVersion: 1 as const,
          }
        }
      }
      if (builtinAgent(agentId)) return builtinAgent(agentId)
      try {
        return options.agents.get({ agentId }).published
      } catch {
        return undefined
      }
    }

    return {
      agent: (agentId) => agentForTeamValidation(agentId, resolve, delegationContextAgentIds),
    }
  }

  const agentPreview = (manifest: TeamPluginManifest): TeamPluginInstallAgentPreview => {
    const toImport: TeamPluginInstallAgentPreview['toImport'] = []
    const existing: string[] = []
    for (const agent of manifest.agents ?? []) {
      if (isBuiltinAgentId(agent.id)) continue
      const { id, name } = agent
      if (options.agents.agentExists(agent.id)) existing.push(id)
      else toImport.push({ id, name })
    }
    return { toImport, existing }
  }

  const importBundledAgents = (
    manifest: TeamPluginManifest,
    replaceAgents: boolean | undefined,
  ) => {
    for (const agent of manifest.agents ?? []) {
      if (isBuiltinAgentId(agent.id)) continue
      const { id, ...fields } = agent
      options.agents.importPublishedFromPlugin({
        agentId: id,
        fields: fields as AgentDraftFields,
        replace: replaceAgents === true,
      })
    }
  }

  const write = (
    manifest: TeamPluginManifest,
    origin: Exclude<PluginOrigin, 'local'> | undefined,
  ): boolean => {
    const existing = existingOf(manifest.id)
    fs.mkdirSync(options.dir, { recursive: true })
    const dest = path.join(options.dir, `${manifest.id}.json`)
    const temp = `${dest}.${process.pid}.tmp`
    const text = serialize(manifest)
    fs.writeFileSync(temp, text)
    fs.renameSync(temp, dest)
    writeProvenance(manifest.id, origin ? { origin, sha256: sha256(text) } : undefined)
    for (const item of existing) {
      if (path.resolve(item.file) !== path.resolve(dest)) fs.rmSync(item.file, { force: true })
    }
    return existing.length > 0
  }

  const parseText = (text: string, source: TextSource) => {
    let parsed: { manifest: TeamPluginManifest; info: TeamPluginInfo }
    try {
      parsed = parse(text, source.base, source.origin)
    } catch (error) {
      rethrow(error)
    }
    if (source.expectId !== undefined && parsed.manifest.id !== source.expectId) {
      throw new RpcError('teams.catalog.invalid', { id: source.expectId })
    }
    return parsed
  }

  return {
    list() {
      const { loaded, skipped } = scan()
      return { plugins: loaded.map((item) => item.info), skipped }
    },

    get(teamId) {
      const item = scan().loaded.find((entry) => entry.manifest.id === teamId)
      return item?.manifest
    },

    originOf(id) {
      return scan().loaded.find((entry) => entry.manifest.id === id)?.info.origin
    },

    async pick() {
      const picked = await options.pickFile?.()
      return picked === undefined ? {} : { path: picked }
    },

    install({ path: source, confirm, replaceAgents }) {
      let parsed: { manifest: TeamPluginManifest; info: TeamPluginInfo }
      try {
        parsed = load(source)
      } catch (error) {
        if (missing(error)) throw new RpcError(TeamPluginErrorCode.NotFound)
        rethrow(error)
      }
      const agents = agentPreview(parsed.manifest)
      try {
        validateTeamPluginForInstall(parsed.manifest, validationContext(parsed.manifest))
      } catch (error) {
        rethrow(error)
      }
      if (confirm !== true) {
        return {
          installed: false,
          replaces: existingOf(parsed.manifest.id).length > 0,
          plugin: parsed.info,
          agents,
        }
      }
      importBundledAgents(parsed.manifest, replaceAgents)
      validateTeamPluginForInstall(parsed.manifest, validationContext(parsed.manifest))
      return {
        installed: true,
        replaces: write(parsed.manifest, undefined),
        plugin: parsed.info,
        agents,
      }
    },

    previewText(text, source) {
      const parsed = parseText(text, source)
      const agents = agentPreview(parsed.manifest)
      validateTeamPluginForInstall(parsed.manifest, validationContext(parsed.manifest))
      return {
        replaces: existingOf(parsed.manifest.id).length > 0,
        plugin: parsed.info,
        agents,
      }
    },

    installText(text, source, opts) {
      const parsed = parseText(text, source)
      const agents = agentPreview(parsed.manifest)
      importBundledAgents(parsed.manifest, opts?.replaceAgents)
      validateTeamPluginForInstall(parsed.manifest, validationContext(parsed.manifest))
      return {
        installed: true,
        replaces: write(parsed.manifest, source.origin),
        plugin: parsed.info,
        agents,
      }
    },

    remove({ id }) {
      if (!TEAM_PLUGIN_ID_PATTERN.test(id)) {
        throw new RpcError(TeamPluginErrorCode.NotFound, { id })
      }
      const matches = scan().all.filter((item) => item.manifest.id === id)
      if (matches.length === 0) throw new RpcError(TeamPluginErrorCode.NotFound, { id })
      const wasOfficial = matches.some((item) => item.info.origin === 'official')
      for (const item of matches) fs.rmSync(item.file, { force: true })
      writeProvenance(id, undefined)
      return { wasOfficial }
    },
  }
}
