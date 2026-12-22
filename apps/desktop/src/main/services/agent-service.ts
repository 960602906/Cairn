/**
 * Agent 定义（M3-11，Runtime §3，ADR-0016）。
 *
 * - 内置 `builtin.coder` 由代码提供，只读；用户与导入的 Agent 存在 `agents` / `agent_versions` 表。
 * - 草稿与已发布版本分开：编辑只改草稿，发布时版本号加一；会话引用的始终是具体版本。
 * - 校验需要工具、MCP、Skills 与模型清单，由调用方注入（这里不读文件、不连 MCP）。
 * - 运行相关：主进程从这里取指令、最终工具 / Skills、权限预设与固定模型，写入 `host.init`。
 */
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  BUILTIN_AGENTS,
  builtinAgent,
  BUILTIN_TOOL_CATALOG,
  buildSystemPrompt,
  estimateTokens,
  operatingSystemName,
  selectSkills,
  skillSelected,
  toolSelected,
  validateAgentDefinition,
  canonicalAgentId,
  isSupersededOfficialAgentId,
  withCoderDelegation,
  applyAgentUpdate,
  draftFieldsFromCreation,
  type AgentValidationContext,
} from '@cairn/core'
import {
  AgentCreationInput,
  AgentDefinition,
  AgentDraft,
  AgentDraftInput,
  AgentUpdateInput,
  isAgentDraftRef,
  RpcError,
  type AgentDefinitionRef,
  type AgentDetail,
  type AgentDiffEndpoint,
  type AgentDraftFields,
  type AgentSource,
  type AgentSummary,
  type AgentValidationResult,
  type LocalizedText,
  type RunAgentRef,
  EventTypes,
} from '@cairn/protocol'
import type { AgentService, AgentServiceOptions } from './agent-service-types.js'
export type { AgentCommands, AgentService, AgentServiceOptions } from './agent-service-types.js'
import { formatAgentMarkdown, parseAgentMarkdown } from './agent-markdown.js'
import { createAgentProjectBridge } from './agent-project-bridge.js'
import { isProjectAgentId, parseProjectAgentId } from './agent-project-loader.js'
import { isPluginAgentId, parsePluginAgentId } from './plugin-bundle-contributions.js'
import { untrustedWorkspaceTrust } from './workspace-trust-service.js'
import {
  agentDraftHash,
  agentPresetRules,
  DRAFT_HASH_FIELDS,
  generatedId,
  option,
  pickAgentDraftFields,
} from './agent-service-draft.js'

export { agentDraftHash, agentPresetRules, pickAgentDraftFields } from './agent-service-draft.js'

export const AgentServiceErrorCode = {
  NotFound: 'agent.not_found',
  Readonly: 'agent.readonly',
  Invalid: 'agent.invalid',
  InUse: 'agent.in_use',
  NoDraft: 'agent.no_draft',
  VersionConflict: 'agent.version_conflict',
} as const

export function createAgentService(options: AgentServiceOptions): AgentService {
  const { storage, events } = options
  const now = options.now ?? Date.now
  const createId = options.createId ?? (() => randomBytes(3).toString('hex'))
  const project = createAgentProjectBridge({
    storage,
    workspaceTrust: options.workspaceTrust ?? untrustedWorkspaceTrust,
    now,
    isBuiltin: (agentId) => builtinAgent(agentId) !== undefined,
    pluginBundles: options.pluginBundles,
  })

  const finalizeDefinition = (definition: AgentDefinition): AgentDefinition =>
    withCoderDelegation(definition)

  function projectIdOf(sessionId: string | undefined): string | undefined {
    if (sessionId === undefined) return undefined
    return storage.sessions.get(sessionId)?.projectId
  }

  /** 校验上下文：内置工具、已配置的 MCP 服务、当前连接的工具与已安装技能。 */
  function validationContext(): AgentValidationContext {
    const skills = options.skills.list({}).skills
    const records = storage.agents.list()
    return {
      knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
      mcpServers: storage.mcpServers.list().map((server) => server.serverId),
      mcpTools: options.mcp.exposures().map((tool) => tool.name),
      skillNames: skills.map((skill) => skill.name),
      hasModel: (model) => options.models.has(model),
      publishedAgentIds: [
        ...BUILTIN_AGENTS.map((agent) => agent.id),
        ...records
          .filter((record) => storage.agents.versions(record.agentId).length > 0)
          .map((record) => record.agentId),
      ],
    }
  }

  function validate(fields: AgentDraftFields): AgentValidationResult {
    return validateAgentDefinition(fields, validationContext())
  }

  function recordOf(agentId: string) {
    project.ensure(agentId)
    const record = storage.agents.get(agentId)
    if (!record) throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
    return record
  }

  function publishedFromStorage(agentId: string, version?: number): AgentDefinition | undefined {
    const versions = storage.agents.versions(agentId)
    const wanted =
      version === undefined ? versions.at(-1) : versions.find((item) => item.version === version)
    if (!wanted) return undefined
    return AgentDefinition.parse(wanted.definition)
  }

  function publishedOf(agentId: string, version?: number): AgentDefinition | undefined {
    const builtin = builtinAgent(agentId)
    if (builtin) {
      if (version !== undefined && version !== builtin.version) return undefined
      return finalizeDefinition(builtin)
    }
    project.ensure(agentId)
    const record = storage.agents.get(agentId)
    if (record) return publishedFromStorage(agentId, version)
    return undefined
  }

  function draftOf(agentId: string): AgentDraft | undefined {
    if (builtinAgent(agentId)) return undefined
    const record = storage.agents.get(agentId)
    if (record) {
      if (record.draft === undefined) return undefined
      return AgentDraft.parse(record.draft)
    }
    return undefined
  }

  type AgentRecord = NonNullable<ReturnType<typeof storage.agents.get>>

  function detailFromStorage(agentId: string, record: AgentRecord, version?: number): AgentDetail {
    const draft = draftOf(agentId)
    const published = publishedOf(agentId, version)
    if (version !== undefined && !published) {
      throw new RpcError(AgentServiceErrorCode.NotFound, { agentId, version })
    }
    const fields = draft ?? published
    if (!fields) throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
    return {
      agentId,
      source: record.source,
      archived: record.archived,
      ...(draft ? { draft } : {}),
      ...(published ? { published } : {}),
      validation: validate(fields),
      ...(record.source === 'project' ? project.meta(agentId) : {}),
      ...(isPluginAgentId(agentId) ? project.pluginMeta(agentId) : {}),
    }
  }

  function detailOf(agentId: string, version?: number): AgentDetail {
    const builtin = builtinAgent(agentId)
    if (builtin) {
      if (version !== undefined && version !== builtin.version) {
        throw new RpcError(AgentServiceErrorCode.NotFound, { agentId, version })
      }
      const published = finalizeDefinition(builtin)
      return {
        agentId,
        source: 'builtin',
        archived: false,
        published,
        validation: validate(published),
      }
    }
    project.ensure(agentId)
    const record = storage.agents.get(agentId)
    if (record) return detailFromStorage(agentId, record, version)
    throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
  }

  function saveFields(
    fields: AgentDraftFields,
    source: AgentSource,
    requestedId: string | undefined,
  ): string {
    const agentId =
      requestedId ?? generatedId(fields.name, source === 'imported' ? 'imported' : 'user', createId)
    if (project.readonlyAgent(agentId)) {
      throw new RpcError(AgentServiceErrorCode.Readonly)
    }
    if (!storage.agents.get(agentId)) {
      storage.agents.create({ agentId, source, draft: { id: agentId, ...fields } })
    } else {
      storage.agents.saveDraft(agentId, { id: agentId, ...fields })
    }
    return agentId
  }

  function summaryFromStorage(agentId: string, record: AgentRecord): AgentSummary {
    const draft = draftOf(agentId)
    const published = publishedOf(agentId)
    const fields = draft ?? published
    if (!fields) throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
    return {
      agentId,
      name: fields.name,
      description: fields.description,
      ...(fields.icon ? { icon: fields.icon } : {}),
      ...(fields.color ? { color: fields.color } : {}),
      source: record.source,
      archived: record.archived,
      status: published ? 'published' : 'draft',
      version: published?.version ?? 0,
      hasDraft: draft !== undefined,
      modelMode: fields.model.mode,
      ...(fields.model.mode === 'fixed' && fields.model.primary
        ? { model: fields.model.primary }
        : {}),
      updatedAt: record.updatedAt,
      ...(record.source === 'project' ? project.meta(agentId) : {}),
      ...(isPluginAgentId(agentId) ? project.pluginMeta(agentId) : {}),
    }
  }

  function summaryOf(agentId: string): AgentSummary {
    const builtin = builtinAgent(agentId)
    if (builtin) {
      return {
        agentId,
        name: builtin.name,
        description: builtin.description,
        icon: builtin.icon,
        color: builtin.color,
        source: 'builtin',
        archived: false,
        status: 'published',
        version: builtin.version,
        hasDraft: false,
        modelMode: builtin.model.mode,
        updatedAt: 0,
      }
    }
    const record = storage.agents.get(agentId)
    if (record) return summaryFromStorage(agentId, record)
    throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
  }

  /** 引用某个 Agent 的会话数与具体版本的会话数。 */
  function usageOf(agentId: string): Map<number, number> {
    const usage = new Map<number, number>()
    for (const session of storage.sessions.list({ includeArchived: true })) {
      const seen = new Set<number>()
      for (const event of events.readAfter(session.sessionId, 0)) {
        if (event.type !== EventTypes.RUN_CREATED || event.payload.agent.id !== agentId) continue
        if (!('version' in event.payload.agent)) continue
        const version = event.payload.agent.version
        if (seen.has(version)) continue
        seen.add(version)
        usage.set(version, (usage.get(version) ?? 0) + 1)
      }
    }
    return usage
  }

  /**
   * 运行用的定义：找不到（旧会话引用了已不存在的版本，或应用升级前的 `default`）时返回 undefined，
   * 调用方按“不过滤”处理，不能因此让宿主启动失败。
   */
  function runDefinition(ref: AgentDefinitionRef): AgentDefinition | undefined {
    // 旧会话可能引用已内置的官方插件 Agent（agent-explorer 等）：按内置定义继续运行。
    // 用户自己在同一 id 上建的 Agent 仍优先。
    const canonicalId = canonicalAgentId(ref.id)
    if (canonicalId !== ref.id && storage.agents.get(ref.id)?.source !== 'user') {
      const canonical = builtinAgent(canonicalId)
      if (canonical && ref.version === canonical.version) return finalizeDefinition(canonical)
    }
    const definition = publishedOf(ref.id, ref.version)
    return definition && definition.status === 'published' ? definition : undefined
  }

  /** 按内容哈希解析草稿引用（历史事件与旧 `kind: trial` 会话）。 */
  function draftDefinition(agentId: string): {
    definition: AgentDefinition
    draftHash: string
  } {
    const builtin = builtinAgent(agentId)
    if (builtin) {
      const definition = finalizeDefinition(builtin)
      return {
        definition,
        draftHash: agentDraftHash(pickAgentDraftFields(definition)),
      }
    }
    const record = recordOf(agentId)
    const draft = draftOf(agentId)
    const published = publishedOf(agentId)
    const fields = draft ?? published
    if (!fields) throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
    return {
      definition: {
        id: agentId,
        version: published?.version ?? 1,
        source: record.source,
        status: draft ? 'draft' : 'published',
        ...pickAgentDraftFields(fields),
        createdAt: record.createdAt,
        updatedAt: now(),
        schemaVersion: 1,
      },
      draftHash: agentDraftHash(pickAgentDraftFields(fields)),
    }
  }

  function definitionForRun(ref: RunAgentRef): AgentDefinition | undefined {
    if (!isAgentDraftRef(ref)) return runDefinition(ref)
    try {
      const current = draftDefinition(ref.id)
      return current.draftHash === ref.draftHash ? current.definition : undefined
    } catch {
      return undefined
    }
  }

  function fieldsOfEndpoint(agentId: string, endpoint: AgentDiffEndpoint): AgentDraftFields {
    if (endpoint === 'draft') {
      const fields = effectiveFields(agentId)
      return fields.fields
    }
    const definition = publishedOf(agentId, endpoint)
    if (!definition)
      throw new RpcError(AgentServiceErrorCode.NotFound, { agentId, version: endpoint })
    return definition
  }

  function exportFields(agentId: string, version?: number): AgentDraftFields {
    const builtin = builtinAgent(agentId)
    if (builtin) {
      if (version !== undefined && version !== builtin.version) {
        throw new RpcError(AgentServiceErrorCode.NotFound, { agentId, version })
      }
      return pickAgentDraftFields(builtin)
    }
    if (version !== undefined) {
      const definition = publishedOf(agentId, version)
      if (!definition) throw new RpcError(AgentServiceErrorCode.NotFound, { agentId, version })
      return definition
    }
    const fields = draftOf(agentId) ?? publishedOf(agentId)
    if (!fields) throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
    return fields
  }

  function effectiveFields(agentId: string): {
    fields: AgentDraftFields
    source: 'draft' | 'published'
    version: number
  } {
    const draft = draftOf(agentId)
    if (draft)
      return { fields: draft, source: 'draft', version: publishedOf(agentId)?.version ?? 0 }
    const published = publishedOf(agentId)
    if (published) return { fields: published, source: 'published', version: published.version }
    throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
  }

  /** 校验失败时抛 `agent.invalid`，附带模型能读懂的字段路径。 */
  function throwInvalid(validation: AgentValidationResult): never {
    const first = validation.errors[0]!
    throw new RpcError(AgentServiceErrorCode.Invalid, {
      path: first.path,
      code: first.code,
      detail: `${first.path || 'definition'}: ${first.code}`,
    })
  }

  /** 把当前草稿发布成下一个版本；调用方负责确认存在草稿。 */
  function publishAgent(agentId: string): AgentDetail {
    if (project.readonlyAgent(agentId)) {
      throw new RpcError(AgentServiceErrorCode.Readonly)
    }
    const record = recordOf(agentId)
    const draft = draftOf(agentId)
    if (!draft) throw new RpcError(AgentServiceErrorCode.NoDraft, { agentId })
    const validation = validate(draft)
    if (!validation.ok) throwInvalid(validation)
    const { id: _id, ...fields } = draft
    const version = (storage.agents.versions(agentId).at(-1)?.version ?? 0) + 1
    const at = now()
    storage.agents.addVersion({
      agentId,
      version,
      definition: {
        id: agentId,
        version,
        source: record.source,
        status: 'published',
        ...fields,
        createdAt: record.createdAt,
        updatedAt: at,
        schemaVersion: 1,
      },
    })
    storage.agents.clearDraft(agentId)
    return detailOf(agentId)
  }

  return {
    agentExists(agentId: string) {
      project.ensure(agentId)
      return builtinAgent(agentId) !== undefined || storage.agents.get(agentId) !== undefined
    },

    list(input) {
      // 旧版官方 Agent 的导入副本不再显示；用户自建的 Agent 不受影响。项目 Agent 由加载器按信任解析。
      const storageIds = storage.agents
        .list()
        .filter(
          (record) =>
            record.source !== 'project' &&
            (record.source === 'user' || !isSupersededOfficialAgentId(record.agentId)),
        )
        .map((record) => record.agentId)
      const projectIds = project.entriesFor(input).map((entry) => {
        project.sync(entry)
        return entry.agentId
      })
      const pluginIds = project.pluginEntriesFor(input).map((entry) => {
        project.syncPlugin(entry)
        return entry.agentId
      })
      const all = [
        ...new Set([
          ...BUILTIN_AGENTS.map((agent) => agent.id),
          ...storageIds,
          ...projectIds,
          ...pluginIds,
        ]),
      ]
      const query = input.query?.trim().toLowerCase()
      const agents = all
        .map(summaryOf)
        .filter((agent) => (input.includeArchived ? true : !agent.archived))
        .filter((agent) => (input.source === undefined ? true : agent.source === input.source))
        .filter((agent) => (input.status === undefined ? true : agent.status === input.status))
        .filter((agent) => {
          if (!query) return true
          const haystack = [
            agent.name['zh-CN'],
            agent.name['en-US'],
            agent.description['zh-CN'],
            agent.description['en-US'],
          ]
            .filter((value): value is string => value !== undefined)
            .join('\n')
            .toLowerCase()
          return haystack.includes(query)
        })
      return { agents }
    },

    get({ agentId, version }) {
      return detailOf(agentId, version)
    },

    createFromInput(input) {
      const parsed = AgentCreationInput.safeParse(input)
      if (!parsed.success) {
        const first = parsed.error.issues[0]!
        throw new RpcError(AgentServiceErrorCode.Invalid, {
          path: first.path.join('.') || 'definition',
          code: 'schema',
          detail: `${first.path.join('.') || 'definition'}: schema`,
        })
      }
      const fields = draftFieldsFromCreation(parsed.data)
      const validation = validate(fields)
      if (!validation.ok) throwInvalid(validation)
      const agentId = saveFields(fields, 'user', undefined)
      try {
        return publishAgent(agentId)
      } catch (error) {
        // 校验已经通过；发布仍失败时不留半成品草稿。
        try {
          storage.agents.remove(agentId)
        } catch {
          // 删除草稿失败不覆盖原始错误。
        }
        throw error
      }
    },

    updateFromInput(input) {
      const parsed = AgentUpdateInput.safeParse(input)
      if (!parsed.success) {
        const first = parsed.error.issues[0]!
        throw new RpcError(AgentServiceErrorCode.Invalid, {
          path: first.path.join('.') || 'definition',
          code: 'schema',
          detail: `${first.path.join('.') || 'definition'}: schema`,
        })
      }
      const { agentId, expectedVersion } = parsed.data
      if (project.readonlyAgent(agentId)) {
        throw new RpcError(AgentServiceErrorCode.Readonly)
      }
      const record = recordOf(agentId)
      const published = publishedOf(agentId)
      const currentVersion = published?.version ?? 0
      if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
        throw new RpcError(AgentServiceErrorCode.VersionConflict, {
          agentId,
          expected: expectedVersion,
          current: currentVersion,
        })
      }
      const base = draftOf(agentId) ?? published
      if (!base) throw new RpcError(AgentServiceErrorCode.NotFound, { agentId })
      const baseFields = pickAgentDraftFields(base)
      const fields = applyAgentUpdate(baseFields, parsed.data)
      const validation = validate(fields)
      if (!validation.ok) throwInvalid(validation)
      if (
        agentDraftHash(pickAgentDraftFields(fields)) ===
        agentDraftHash(pickAgentDraftFields(baseFields))
      ) {
        return detailOf(agentId)
      }
      saveFields(fields, record.source, agentId)
      return publishAgent(agentId)
    },

    saveDraft({ definition }) {
      const parsed = AgentDraftInput.safeParse(definition)
      if (!parsed.success) {
        const first = parsed.error.issues[0]!
        throw new RpcError(AgentServiceErrorCode.Invalid, {
          path: first.path.join('.') || 'definition',
          code: 'schema',
        })
      }
      const { id, ...fields } = parsed.data
      const agentId = saveFields(fields, 'user', option(id))
      return detailOf(agentId)
    },

    publish({ agentId }) {
      return publishAgent(agentId)
    },

    duplicate({ agentId, name }) {
      const fields = pickAgentDraftFields(exportFields(agentId))
      const duplicateName: LocalizedText = name ?? {
        'zh-CN': `${fields.name['zh-CN'] ?? fields.name['en-US'] ?? 'Agent'} 副本`,
        'en-US': `${fields.name['en-US'] ?? fields.name['zh-CN'] ?? 'Agent'} copy`,
      }
      const created = saveFields({ ...fields, name: duplicateName }, 'user', undefined)
      return detailOf(created)
    },

    archive({ agentId }) {
      if (project.readonlyAgent(agentId)) {
        throw new RpcError(AgentServiceErrorCode.Readonly)
      }
      recordOf(agentId)
      storage.agents.setArchived(agentId, true)
      return detailOf(agentId)
    },

    unarchive({ agentId }) {
      if (project.readonlyAgent(agentId)) {
        throw new RpcError(AgentServiceErrorCode.Readonly)
      }
      recordOf(agentId)
      storage.agents.setArchived(agentId, false)
      return detailOf(agentId)
    },

    delete({ agentId }) {
      if (project.readonlyAgent(agentId)) {
        throw new RpcError(AgentServiceErrorCode.Readonly)
      }
      recordOf(agentId)
      if (usageOf(agentId).size > 0) throw new RpcError(AgentServiceErrorCode.InUse, { agentId })
      storage.agents.remove(agentId)
      return {}
    },

    versions({ agentId }) {
      const builtin = builtinAgent(agentId)
      if (builtin) {
        return {
          versions: [
            {
              version: builtin.version,
              publishedAt: 0,
              name: builtin.name,
              description: builtin.description,
              instructionsBytes: Buffer.byteLength(builtin.instructions, 'utf8'),
              usedBySessions: usageOf(agentId).get(1) ?? 0,
            },
          ],
        }
      }
      const usage = usageOf(agentId)
      recordOf(agentId)
      return {
        versions: storage.agents.versions(agentId).map((record) => {
          const definition = AgentDefinition.parse(record.definition)
          return {
            version: record.version,
            publishedAt: record.publishedAt,
            name: definition.name,
            description: definition.description,
            instructionsBytes: Buffer.byteLength(definition.instructions, 'utf8'),
            usedBySessions: usage.get(record.version) ?? 0,
          }
        }),
      }
    },

    diff({ agentId, from, to }) {
      const before = fieldsOfEndpoint(agentId, from)
      const after = fieldsOfEndpoint(agentId, to)
      const fields = DRAFT_HASH_FIELDS.filter(
        (key) => !isDeepStrictEqual(before[key], after[key]),
      ).map((key) => ({ path: key, from: before[key], to: after[key] }))
      return {
        fields,
        instructions: { from: before.instructions, to: after.instructions },
      }
    },

    export({ agentId, version }) {
      const fields = exportFields(agentId, version)
      return { markdown: formatAgentMarkdown(fields) }
    },

    import({ markdown }) {
      const parsed = parseAgentMarkdown(markdown)
      if (!parsed.ok) {
        throw new RpcError(AgentServiceErrorCode.Invalid, { path: parsed.path, code: parsed.code })
      }
      const validation = validate(parsed.fields)
      if (!validation.ok) {
        const first = validation.errors[0]!
        throw new RpcError(AgentServiceErrorCode.Invalid, {
          path: first.path,
          code: first.code,
        })
      }
      const agentId = saveFields(parsed.fields, 'imported', undefined)
      return detailOf(agentId)
    },

    effectiveConfig({ agentId, sessionId }) {
      const { fields, source, version } = effectiveFields(agentId)
      const session = sessionId === undefined ? undefined : storage.sessions.get(sessionId)
      const workspacePath = session?.workspacePath ?? ''
      const projectId = projectIdOf(sessionId)
      const skills = options.skills
        .list(projectId === undefined ? {} : { projectId })
        .skills.filter((skill) => skill.enabled && !skill.shadowed)
      const tools = [
        ...BUILTIN_TOOL_CATALOG.map((tool) => ({
          ...tool,
          source: { kind: 'builtin' as const },
        })),
        ...options.mcp.exposures().map((tool) => ({
          name: tool.name,
          description: tool.description,
          category: tool.category,
          source: { kind: 'mcp' as const, serverId: tool.serverId },
        })),
      ].filter((tool) => toolSelected(fields.tools, tool))
      const selectedSkills = skills
        .filter((skill) => skillSelected(fields.skills, skill))
        .map((skill) => ({
          name: skill.name,
          description: skill.description,
          pinned: skill.pinned || fields.skills.pinned?.includes(skill.name) === true,
          tokens: skill.tokens,
        }))
      const systemPrompt = buildSystemPrompt({
        tools: tools.length > 0,
        environment: {
          os: operatingSystemName(process.platform),
          workspacePath,
          date: new Date(now()).toISOString().slice(0, 10),
        },
        ...(fields.instructions.trim() ? { agentInstructions: fields.instructions } : {}),
        ...(selectedSkills.length > 0
          ? {
              skills: selectedSkills.map((skill) => ({
                name: skill.name,
                description: skill.description,
              })),
            }
          : {}),
      })
      return {
        agentId,
        source,
        version,
        systemPrompt,
        tools,
        skills: selectedSkills,
        permissionRules: agentPresetRules(fields.permissions),
        budget: {
          contextWindow: 128_000,
          reserveOutputTokens: fields.context.reserveOutputTokens ?? 4_096,
          systemPromptTokens: estimateTokens(systemPrompt),
          toolsTokens: estimateTokens(
            tools.map((tool) => `${tool.name}: ${tool.description}`).join('\n'),
          ),
          skillsTokens: estimateTokens(
            selectedSkills.map((skill) => `${skill.name}: ${skill.description}`).join('\n'),
          ),
          historyTokens: 0,
        },
      }
    },

    definition: definitionForRun,

    definitionForSession(agentId, sessionId) {
      if (isProjectAgentId(agentId)) {
        const parsed = parseProjectAgentId(agentId)
        const session = storage.sessions.get(sessionId)
        if (!parsed || !session || session.projectId !== parsed.projectId) return undefined
        const entry = project.loader.findForSession(sessionId, agentId)
        return entry ? project.sync(entry) : undefined
      }
      if (isPluginAgentId(agentId)) {
        const session = storage.sessions.get(sessionId)
        if (!session) return undefined
        const entry = project
          .pluginEntriesFor({ sessionId })
          .find((item) => item.agentId === agentId)
        return entry ? project.syncPlugin(entry) : undefined
      }
      return publishedOf(agentId)
    },

    projectAgentIdsForSession(sessionId) {
      const projectIds = project.loader.listForSession(sessionId).map((entry) => {
        project.sync(entry)
        return entry.agentId
      })
      const pluginIds = project.pluginEntriesFor({ sessionId }).map((entry) => {
        project.syncPlugin(entry)
        return entry.agentId
      })
      return [...projectIds, ...pluginIds]
    },

    skillsFor(ref, sessionId) {
      const catalog = options.skills.catalog(sessionId)
      const definition = definitionForRun(ref)
      return definition ? selectSkills(definition.skills, catalog) : catalog
    },

    mcpToolsFor(ref) {
      const exposures = options.mcp.exposures()
      const definition = definitionForRun(ref)
      if (!definition) return exposures
      return exposures.filter((tool) =>
        toolSelected(definition.tools, {
          name: tool.name,
          category: tool.category,
          source: { kind: 'mcp', serverId: tool.serverId },
        }),
      )
    },

    permissionRulesFor(ref, rules) {
      const definition = definitionForRun(ref)
      if (!definition) return [...rules]
      return [...agentPresetRules(definition.permissions), ...rules]
    },
  }
}
