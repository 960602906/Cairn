/**
 * 从激活态插件包只读挂载六类贡献资产（ADR-0072，M16-01）。
 */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  assembleScopedRules,
  parseHookConfigs,
  parseRuleFrontmatter,
  pluginNamespaceAgent,
  pluginNamespaceCommand,
  pluginNamespaceSkill,
  validatePluginRelativePath,
  type ScopedRuleEntry,
} from '@cairn/core'
import type { HookConfig, PromptMode } from '@cairn/protocol'
import type { McpServerSpec } from '@cairn/mcp'
import type { SkillPackage } from '@cairn/skills'
import { parseAgentMarkdown } from './agent-markdown.js'
import { agentDraftHash, pickAgentDraftFields } from './agent-service-draft.js'
import { parseSlashCommandMarkdown } from './slash-command-template.js'
import type { PluginBundleService } from './plugin-bundle-service.js'

export type ActivePluginBundle = ReturnType<PluginBundleService['activeBundles']>[number]

const PLUGIN_AGENT_PREFIX = 'plugin:'
const PLUGIN_AGENT_MAX_BYTES = 256 * 1024
const PLUGIN_SKILL_MAX_BYTES = 256 * 1024
const PLUGIN_RULE_MAX_BYTES = 8 * 1024
const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]*$/

export function isPluginAgentId(agentId: string): boolean {
  return agentId.startsWith(PLUGIN_AGENT_PREFIX) && !agentId.startsWith('project:')
}

export function parsePluginAgentId(
  agentId: string,
): { readonly pluginId: string; readonly slug: string } | undefined {
  if (!isPluginAgentId(agentId)) return undefined
  const rest = agentId.slice(PLUGIN_AGENT_PREFIX.length)
  const index = rest.lastIndexOf(':')
  if (index <= 0 || index === rest.length - 1) return undefined
  return { pluginId: rest.slice(0, index), slug: rest.slice(index + 1) }
}

export interface PluginAgentEntry {
  readonly agentId: string
  readonly pluginId: string
  readonly slug: string
  readonly filePath: string
  readonly fields: ReturnType<typeof pickAgentDraftFields>
  readonly hash: string
  readonly updatedAt: number
  readonly shadowed: boolean
}

export interface PluginSkillLocated {
  readonly namespacedName: string
  readonly directory: string
  readonly skill: SkillPackage
}

export interface PluginSlashLocated {
  readonly name: string
  readonly description: string
  readonly argumentHint?: string
  readonly mode?: PromptMode
  readonly body: string
  readonly pluginId: string
}

function listMdFiles(rootAbs: string, relDir: string | undefined): string[] {
  if (!relDir) return []
  const safe = validatePluginRelativePath(relDir)
  if (!safe) return []
  const full = join(rootAbs, safe)
  try {
    if (!lstatSync(full).isDirectory()) return []
  } catch {
    return []
  }
  return readdirSync(full)
    .filter((name) => name.endsWith('.md') && !name.startsWith('.'))
    .sort()
}

/** `skills/foo.md` 与标准目录技能 `skills/foo/SKILL.md`（与 skill-service 一致）。 */
export function listPluginSkillEntries(
  rootAbs: string,
  relDir: string | undefined,
): readonly { readonly slug: string; readonly fileName: string }[] {
  if (!relDir) return []
  const safe = validatePluginRelativePath(relDir)
  if (!safe) return []
  const full = join(rootAbs, safe)
  try {
    if (!lstatSync(full).isDirectory()) return []
  } catch {
    return []
  }
  const out: Array<{ slug: string; fileName: string }> = []
  for (const name of readdirSync(full).sort()) {
    if (name.startsWith('.')) continue
    const child = join(full, name)
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(child)
    } catch {
      continue
    }
    if (stat.isSymbolicLink()) continue
    if (stat.isFile() && name.endsWith('.md')) {
      const slug = name.slice(0, -3).toLowerCase()
      if (SLUG_PATTERN.test(slug)) out.push({ slug, fileName: name })
      continue
    }
    if (stat.isDirectory()) {
      const skillFile = join(child, 'SKILL.md')
      try {
        const skillStat = lstatSync(skillFile)
        if (!skillStat.isSymbolicLink() && skillStat.isFile()) {
          const slug = name.toLowerCase()
          if (SLUG_PATTERN.test(slug)) out.push({ slug, fileName: join(name, 'SKILL.md') })
        }
      } catch {
        // skip
      }
    }
  }
  return out
}

function readBoundedFile(abs: string, maxBytes: number): string | undefined {
  try {
    const stat = lstatSync(abs)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return undefined
    return readFileSync(abs, 'utf8')
  } catch {
    return undefined
  }
}

const firstLineDescription = (body: string): string => {
  for (const line of body.split('\n')) {
    const clean = line
      .trim()
      .replace(/^#{1,6}\s*/, '')
      .replace(/^[-*+]\s*/, '')
      .trim()
    if (clean !== '') return clean.slice(0, 200)
  }
  return 'Plugin skill'
}

/** 解析插件 skills 目录下的 `.md` 为命名空间技能（`plugin:<id>:<slug>`）。 */
export function loadPluginSkills(
  bundles: readonly ActivePluginBundle[],
): readonly PluginSkillLocated[] {
  const out: PluginSkillLocated[] = []
  for (const bundle of bundles) {
    const dirRel = bundle.manifest.contributes.skills
    if (!dirRel) continue
    const safe = validatePluginRelativePath(dirRel)
    if (!safe) continue
    const skillRoot = join(bundle.installPath, safe)
    for (const entry of listPluginSkillEntries(bundle.installPath, dirRel)) {
      const { slug, fileName } = entry
      const abs = join(skillRoot, fileName)
      const markdown = readBoundedFile(abs, PLUGIN_SKILL_MAX_BYTES)
      if (markdown === undefined) continue
      const sha256 = createHash('sha256').update(markdown, 'utf8').digest('hex')
      const parsed = parseRuleFrontmatter(markdown)
      const body = parsed.body.trim() || markdown.trim()
      const description = parsed.description?.trim() || firstLineDescription(body) || 'Plugin skill'
      const namespacedName = pluginNamespaceSkill(bundle.pluginId, slug)
      const skill: SkillPackage = {
        name: namespacedName,
        description,
        frontmatter: { name: namespacedName, description },
        body,
        markdown,
        sha256,
        files: [],
        hasScripts: false,
        filesTruncated: false,
      }
      out.push({ namespacedName, directory: skillRoot, skill })
    }
  }
  return out
}

/** 插件斜杠命令（`shortName:cmd`），优先级由调用方设为最低。 */
export function loadPluginSlashCommands(
  bundles: readonly ActivePluginBundle[],
): readonly PluginSlashLocated[] {
  const out: PluginSlashLocated[] = []
  for (const bundle of bundles) {
    const dirRel = bundle.manifest.contributes.commands
    if (!dirRel) continue
    const cmdRoot = join(bundle.installPath, validatePluginRelativePath(dirRel) ?? '')
    for (const file of listMdFiles(bundle.installPath, dirRel)) {
      const slug = file.slice(0, -3)
      const abs = join(cmdRoot, file)
      const markdown = readBoundedFile(abs, 64 * 1024)
      if (markdown === undefined) continue
      try {
        const rel = `commands/${file}`
        const parsed = parseSlashCommandMarkdown(rel, markdown)
        const name = pluginNamespaceCommand(bundle.pluginId, slug)
        out.push({
          name,
          description: parsed.description,
          ...(parsed.argumentHint === undefined ? {} : { argumentHint: parsed.argumentHint }),
          ...(parsed.mode === undefined ? {} : { mode: parsed.mode }),
          body: parsed.body,
          pluginId: bundle.pluginId,
        })
      } catch {
        // 跳过无法解析的命令模板
      }
    }
  }
  return out
}

function ruleKind(
  parsed: ReturnType<typeof parseRuleFrontmatter>,
): 'always' | 'path' | 'directory' {
  if (parsed.alwaysApply === true) return 'always'
  if (parsed.paths && parsed.paths.length > 0) return 'path'
  return 'always'
}

function truncateRuleBody(body: string): { body: string; truncated: boolean } {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(body)
  if (bytes.byteLength <= PLUGIN_RULE_MAX_BYTES) {
    return { body, truncated: false }
  }
  let end = body.length
  while (end > 0 && encoder.encode(body.slice(0, end)).byteLength > PLUGIN_RULE_MAX_BYTES) {
    end -= 1
  }
  return {
    body: `${body.slice(0, end).trimEnd()}\n\n[Truncated: rule file exceeded 8 KB limit.]`,
    truncated: true,
  }
}

/** 插件分层规则条目；`relPath` 为 `plugin:<id>:rules/<file>`。 */
export function loadPluginScopedRuleEntries(
  bundles: readonly ActivePluginBundle[],
): readonly ScopedRuleEntry[] {
  const out: ScopedRuleEntry[] = []
  for (const bundle of bundles) {
    const dirRel = bundle.manifest.contributes.rules
    if (!dirRel) continue
    const rulesRoot = join(bundle.installPath, validatePluginRelativePath(dirRel) ?? '')
    for (const file of listMdFiles(bundle.installPath, dirRel)) {
      const abs = join(rulesRoot, file)
      const markdown = readBoundedFile(abs, PLUGIN_RULE_MAX_BYTES * 2)
      if (markdown === undefined) continue
      const parsed = parseRuleFrontmatter(markdown)
      const { body, truncated } = truncateRuleBody(parsed.body.trim() || markdown.trim())
      if (body === '') continue
      const sha256 = createHash('sha256').update(body, 'utf8').digest('hex')
      const relPath = `plugin:${bundle.pluginId}:rules/${file}`
      const kind = ruleKind(parsed)
      out.push({
        relPath,
        kind,
        origin: 'cairn',
        sha256,
        body,
        bytes: new TextEncoder().encode(body).byteLength,
        truncated,
        ...(parsed.description ? { description: parsed.description } : {}),
        ...(parsed.paths ? { matchedPaths: [...parsed.paths] } : {}),
      })
    }
  }
  return out
}

/** 拼装插件规则正文，供 `buildSystemPrompt({ scopedRules })` 使用。 */
export function assemblePluginScopedRules(
  bundles: readonly ActivePluginBundle[],
): string | undefined {
  return assembleScopedRules(loadPluginScopedRuleEntries(bundles)).text
}

/** 插件 Agent 条目（只读快照写入 `agent_versions`）。 */
export function loadPluginAgents(bundles: readonly ActivePluginBundle[]): PluginAgentEntry[] {
  const out: PluginAgentEntry[] = []
  for (const bundle of bundles) {
    const dirRel = bundle.manifest.contributes.agents
    if (!dirRel) continue
    const agentsRoot = join(bundle.installPath, validatePluginRelativePath(dirRel) ?? '')
    for (const file of listMdFiles(bundle.installPath, dirRel)) {
      const slug = file.slice(0, -3).toLowerCase()
      if (!SLUG_PATTERN.test(slug)) continue
      const abs = join(agentsRoot, file)
      let stat: ReturnType<typeof lstatSync>
      try {
        stat = lstatSync(abs)
      } catch {
        continue
      }
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > PLUGIN_AGENT_MAX_BYTES) continue
      const text = readBoundedFile(abs, PLUGIN_AGENT_MAX_BYTES)
      if (text === undefined) continue
      const parsed = parseAgentMarkdown(text)
      if (!parsed.ok) continue
      const fields = parsed.fields
      out.push({
        agentId: pluginNamespaceAgent(bundle.pluginId, slug),
        pluginId: bundle.pluginId,
        slug,
        filePath: `plugin:${bundle.pluginId}:agents/${file}`,
        fields,
        hash: agentDraftHash(pickAgentDraftFields(fields)),
        updatedAt: stat.mtimeMs,
        shadowed: false,
      })
    }
  }
  return out
}

/** 受信任插件的 Hooks（scope 标注为 global）。 */
export function loadPluginHooks(bundles: readonly ActivePluginBundle[]): HookConfig[] {
  const hooks: HookConfig[] = []
  for (const bundle of bundles) {
    if (!bundle.executableAllowed) continue
    const rel = bundle.manifest.contributes.hooks
    if (!rel) continue
    const safe = validatePluginRelativePath(rel)
    if (!safe) continue
    const abs = join(bundle.installPath, safe)
    const text = readBoundedFile(abs, 256 * 1024)
    if (text === undefined) continue
    hooks.push(
      ...parseHookConfigs(text).map((item) =>
        item.scope === undefined ? { ...item, scope: 'global' as const } : item,
      ),
    )
  }
  return hooks
}

export interface PluginMcpServerSpec {
  readonly serverId: string
  readonly pluginId: string
  readonly serverKey: string
  readonly name: string
  readonly spec: McpServerSpec
}

function parseEnvRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') env[key] = value
  }
  return Object.keys(env).length > 0 ? env : undefined
}

/** 从 `mcp.json` 解析可连接的 MCP 服务规格（仅 executableAllowed 时）。 */
export function loadPluginMcpSpecs(
  bundles: readonly ActivePluginBundle[],
): readonly PluginMcpServerSpec[] {
  const out: PluginMcpServerSpec[] = []
  for (const bundle of bundles) {
    if (!bundle.executableAllowed) continue
    const rel = bundle.manifest.contributes.mcp
    if (!rel) continue
    const safe = validatePluginRelativePath(rel)
    if (!safe) continue
    const abs = join(bundle.installPath, safe)
    const text = readBoundedFile(abs, 256 * 1024)
    if (text === undefined) continue
    let parsed: { mcpServers?: Record<string, unknown>; servers?: Record<string, unknown> }
    try {
      parsed = JSON.parse(text) as typeof parsed
    } catch {
      continue
    }
    const map = parsed.mcpServers ?? parsed.servers
    if (!map || typeof map !== 'object') continue
    const pluginRoot = bundle.installPath
    for (const [key, raw] of Object.entries(map).sort(([a], [b]) => a.localeCompare(b))) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const entry = raw as Record<string, unknown>
      const command = typeof entry.command === 'string' ? entry.command : undefined
      if (!command) continue
      const args = Array.isArray(entry.args)
        ? entry.args.filter((item): item is string => typeof item === 'string')
        : []
      const cwdRaw = typeof entry.cwd === 'string' ? entry.cwd : undefined
      const cwd =
        cwdRaw === undefined
          ? pluginRoot
          : join(pluginRoot, cwdRaw.replace(/\\/g, '/').replace(/^\.\//, ''))
      const env = parseEnvRecord(entry.env)
      const serverId =
        Object.keys(map).length === 1
          ? `plugin:${bundle.pluginId}`
          : `plugin:${bundle.pluginId}:${key}`
      out.push({
        serverId,
        pluginId: bundle.pluginId,
        serverKey: key,
        name: `${bundle.manifest.name} (${key})`,
        spec: {
          serverId,
          name: `${bundle.manifest.name} / ${key}`,
          transport: {
            kind: 'stdio',
            command,
            ...(args.length > 0 ? { args } : {}),
            cwd,
            ...(env ? { env } : {}),
          },
        },
      })
    }
  }
  return out
}

export function activeBundlesOf(
  pluginBundles: Pick<PluginBundleService, 'activeBundles'> | undefined,
  projectId: string | undefined,
): readonly ActivePluginBundle[] {
  return pluginBundles?.activeBundles(projectId) ?? []
}
