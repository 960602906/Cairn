/** Agent Markdown（frontmatter + 指令正文）的解析与导出（M13-05 从 agent-service.ts 拆出）。 */
import { AgentDraftFields, type AgentDraftFields as Fields } from '@cairn/protocol'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

export type AgentMarkdownParse =
  | { readonly ok: true; readonly fields: Fields }
  | { readonly ok: false; readonly path: string; readonly code: string }

/** 解析 `.cairn/agents/*.md` 或导入的 Markdown；只做结构校验，不检查工具/模型是否存在。 */
export function parseAgentMarkdown(markdown: string): AgentMarkdownParse {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown)
  if (!match) return { ok: false, path: 'markdown', code: 'front_matter' }
  let header: unknown
  try {
    header = parseYaml(match[1] as string)
  } catch {
    return { ok: false, path: 'markdown', code: 'yaml' }
  }
  if (Array.isArray(header) || typeof header !== 'object' || header === null) {
    return { ok: false, path: 'markdown', code: 'yaml' }
  }
  const parsed = AgentDraftFields.safeParse({
    ...(header as Record<string, unknown>),
    instructions: (match[2] as string).trim(),
  })
  if (!parsed.success) {
    const first = parsed.error.issues[0]!
    return { ok: false, path: first.path.join('.'), code: 'schema' }
  }
  return { ok: true, fields: parsed.data }
}

/** 导出为可再次导入的 Markdown。 */
export function formatAgentMarkdown(fields: Fields): string {
  const header = {
    name: fields.name,
    description: fields.description,
    ...(fields.icon ? { icon: fields.icon } : {}),
    ...(fields.color ? { color: fields.color } : {}),
    model: fields.model,
    tools: fields.tools,
    skills: fields.skills,
    permissions: fields.permissions,
    ...(fields.pathPolicy ? { pathPolicy: fields.pathPolicy } : {}),
    ...(fields.delegation ? { delegation: fields.delegation } : {}),
    limits: fields.limits,
    context: fields.context,
    memory: fields.memory,
    ...(fields.tags ? { tags: fields.tags } : {}),
    ...(fields.inputSchema ? { inputSchema: fields.inputSchema } : {}),
    ...(fields.outputSchema ? { outputSchema: fields.outputSchema } : {}),
  }
  return `---\n${stringifyYaml(header).trimEnd()}\n---\n\n${fields.instructions.trim()}\n`
}
