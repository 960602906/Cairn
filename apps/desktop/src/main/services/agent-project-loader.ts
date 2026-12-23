/**
 * 项目级 Agent 加载器（M13-05，ADR-0068 / ADR-0069 信任模型）。
 *
 * 扫描当前项目工作区（Worktree 会话为 Worktree 路径）的 `.cairn/agents/*.md`：
 * - 仅在项目有效信任（已信任且未处于安全模式）时加载；
 * - 拒绝符号链接与越界路径，跳过超过大小上限或 frontmatter 非法的文件；
 * - 按目录与文件 mtime/size 缓存扫描结果；
 * - 将解析后的定义写入 `agent_versions`（agent_id = `project:<projectId>:<slug>`），
 *   内容哈希变化时生成新版本，源文件删除后历史运行仍可按 `(id, version)` 解析。
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { AgentDefinition, type AgentDraftFields, type AgentSummary } from '@cairn/protocol'
import type { ProjectRecord, Storage } from '@cairn/storage'
import { agentDraftHash, pickAgentDraftFields } from './agent-service-draft.js'
import { parseAgentMarkdown } from './agent-markdown.js'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'

export const PROJECT_AGENT_PREFIX = 'project:'
export const PROJECT_AGENT_MAX_BYTES = 256 * 1024
const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]*$/

export function isProjectAgentId(agentId: string): boolean {
  return agentId.startsWith(PROJECT_AGENT_PREFIX)
}

export function projectAgentId(projectId: string, slug: string): string {
  return `${PROJECT_AGENT_PREFIX}${projectId}:${slug}`
}

export function parseProjectAgentId(
  agentId: string,
): { readonly projectId: string; readonly slug: string } | undefined {
  if (!isProjectAgentId(agentId)) return undefined
  const rest = agentId.slice(PROJECT_AGENT_PREFIX.length)
  const index = rest.lastIndexOf(':')
  if (index <= 0 || index === rest.length - 1) return undefined
  return { projectId: rest.slice(0, index), slug: rest.slice(index + 1) }
}

export interface ProjectAgentEntry {
  readonly agentId: string
  readonly projectId: string
  readonly slug: string
  /** 相对工作区根目录的路径（`/` 分隔）。 */
  readonly filePath: string
  readonly fields: AgentDraftFields
  readonly hash: string
  readonly updatedAt: number
  readonly shadowed: boolean
}

export interface ProjectAgentLoaderOptions {
  readonly storage: Pick<Storage, 'sessions'> & {
    readonly projects?: Pick<Storage, 'projects'>['projects'] | undefined
  }
  readonly workspaceTrust: WorkspaceTrustCommands
}

export interface ProjectAgentLoader {
  listForSession(sessionId: string): ProjectAgentEntry[]
  listForProject(projectId: string): ProjectAgentEntry[]
  findForSession(sessionId: string, agentId: string): ProjectAgentEntry | undefined
  findForProject(projectId: string, agentId: string): ProjectAgentEntry | undefined
}

interface CachedScan {
  readonly signature: string
  readonly entries: readonly ProjectAgentEntry[]
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function scanDirectory(
  workspacePath: string,
  projectId: string,
  names: readonly string[],
): ProjectAgentEntry[] {
  let realWorkspace: string
  try {
    realWorkspace = realpathSync(workspacePath)
  } catch {
    return []
  }
  const directory = join(workspacePath, '.cairn', 'agents')
  let dirStat: ReturnType<typeof lstatSync>
  try {
    dirStat = lstatSync(directory)
  } catch {
    return []
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return []
  let realDirectory: string
  try {
    realDirectory = realpathSync(directory)
  } catch {
    return []
  }
  if (!inside(realWorkspace, realDirectory)) return []
  const entries: ProjectAgentEntry[] = []
  for (const name of names) {
    if (!name.endsWith('.md')) continue
    const full = join(directory, name)
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(full)
    } catch {
      continue
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > PROJECT_AGENT_MAX_BYTES) continue
    let realFile: string
    try {
      realFile = realpathSync(full)
    } catch {
      continue
    }
    if (!inside(realDirectory, realFile)) continue
    const slug = name.slice(0, -3).toLowerCase()
    if (!SLUG_PATTERN.test(slug)) continue
    let text: string
    try {
      text = readFileSync(full, 'utf8')
    } catch {
      continue
    }
    const parsed = parseAgentMarkdown(text)
    if (!parsed.ok) continue
    entries.push({
      agentId: projectAgentId(projectId, slug),
      projectId,
      slug,
      filePath: relative(workspacePath, full).split(sep).join('/'),
      fields: parsed.fields,
      hash: agentDraftHash(parsed.fields),
      updatedAt: stat.mtimeMs,
      shadowed: false,
    })
  }
  return entries
}

export function createProjectAgentLoader(options: ProjectAgentLoaderOptions): ProjectAgentLoader {
  const { storage, workspaceTrust } = options
  const cache = new Map<string, CachedScan>()

  const list = (projectId: string, workspacePath: string): ProjectAgentEntry[] => {
    let dirStat: ReturnType<typeof statSync>
    try {
      dirStat = statSync(join(workspacePath, '.cairn', 'agents'))
    } catch {
      cache.delete(workspacePath)
      return []
    }
    const directory = join(workspacePath, '.cairn', 'agents')
    let names: string[]
    try {
      names = readdirSync(directory).sort()
    } catch {
      return []
    }
    const fileParts: string[] = []
    for (const name of names) {
      try {
        const stat = lstatSync(join(directory, name))
        fileParts.push(`${name}:${stat.mtimeMs}:${stat.size}:${stat.ctimeMs}`)
      } catch {
        fileParts.push(`${name}:missing`)
      }
    }
    const signature = `${dirStat.mtimeMs}|${fileParts.join(',')}`
    const cached = cache.get(workspacePath)
    if (cached?.signature === signature) return [...cached.entries]
    const entries = scanDirectory(workspacePath, projectId, names)
    cache.set(workspacePath, { signature, entries })
    return [...entries]
  }

  const projectPath = (projectId: string): ProjectRecord | undefined => {
    const project = storage.projects?.get(projectId)
    return project && project.removedAt === undefined ? project : undefined
  }

  const listForSession = (sessionId: string): ProjectAgentEntry[] => {
    const session = storage.sessions.get(sessionId)
    if (!session) return []
    if (!workspaceTrust.isTrusted({ projectId: session.projectId, sessionId })) return []
    return list(session.projectId, session.workspacePath)
  }
  const listForProject = (projectId: string): ProjectAgentEntry[] => {
    const project = projectPath(projectId)
    if (!project) return []
    if (!workspaceTrust.isTrusted({ projectId })) return []
    return list(projectId, project.path)
  }

  return {
    listForSession,
    listForProject,
    findForSession: (sessionId, agentId) =>
      listForSession(sessionId).find((entry) => entry.agentId === agentId),
    findForProject: (projectId, agentId) =>
      listForProject(projectId).find((entry) => entry.agentId === agentId),
  }
}

/** 将项目 Agent 当前内容写入不可变版本快照；内容未变化时复用最新版本。 */
export function syncProjectAgentSnapshot(
  storage: Pick<Storage, 'agents'>,
  entry: ProjectAgentEntry,
  now: number,
): AgentDefinition {
  const versions = storage.agents.versions(entry.agentId)
  const latest = versions.at(-1)
  if (latest) {
    const definition = AgentDefinition.parse(latest.definition)
    if (agentDraftHash(pickAgentDraftFields(definition)) === entry.hash) return definition
  }
  if (!storage.agents.get(entry.agentId)) {
    storage.agents.create({ agentId: entry.agentId, source: 'project' })
  }
  const createdAt = latest ? AgentDefinition.parse(latest.definition).createdAt : now
  const version = (latest?.version ?? 0) + 1
  const definition = AgentDefinition.parse({
    id: entry.agentId,
    version,
    source: 'project',
    status: 'published',
    ...entry.fields,
    createdAt,
    updatedAt: now,
    schemaVersion: 1,
  })
  storage.agents.addVersion({ agentId: entry.agentId, version, definition })
  return definition
}

/** 插件包 Agent 快照（只读，`source: imported`）。 */
export function syncPluginAgentSnapshot(
  storage: Pick<Storage, 'agents'>,
  entry: Pick<ProjectAgentEntry, 'agentId' | 'fields' | 'hash' | 'updatedAt'>,
  now: number,
): AgentDefinition {
  const versions = storage.agents.versions(entry.agentId)
  const latest = versions.at(-1)
  if (latest) {
    const definition = AgentDefinition.parse(latest.definition)
    if (agentDraftHash(pickAgentDraftFields(definition)) === entry.hash) return definition
  }
  if (!storage.agents.get(entry.agentId)) {
    storage.agents.create({ agentId: entry.agentId, source: 'imported' })
  }
  const createdAt = latest ? AgentDefinition.parse(latest.definition).createdAt : now
  const version = (latest?.version ?? 0) + 1
  const definition = AgentDefinition.parse({
    id: entry.agentId,
    version,
    source: 'imported',
    status: 'published',
    ...entry.fields,
    createdAt,
    updatedAt: now,
    schemaVersion: 1,
  })
  storage.agents.addVersion({ agentId: entry.agentId, version, definition })
  return definition
}

/** 项目 Agent 的列表摘要（含作用域与来源路径）。 */
export function projectAgentSummary(
  entry: ProjectAgentEntry,
  definition: AgentDefinition,
): AgentSummary {
  const fields = entry.fields
  return {
    agentId: entry.agentId,
    name: fields.name,
    description: fields.description,
    ...(fields.icon ? { icon: fields.icon } : {}),
    ...(fields.color ? { color: fields.color } : {}),
    source: 'project',
    archived: false,
    status: 'published',
    version: definition.version,
    hasDraft: false,
    modelMode: fields.model.mode,
    ...(fields.model.mode === 'fixed' && fields.model.primary
      ? { model: fields.model.primary }
      : {}),
    updatedAt: entry.updatedAt,
    projectId: entry.projectId,
    filePath: entry.filePath,
    shadowed: entry.shadowed,
  }
}
