/** Agent 草稿哈希与权限预设（M11-06 从 agent-service.ts 拆出）。 */
import { createHash } from 'node:crypto'
import { presetRules } from '@cairn/core'
import type { PermissionMode, PermissionRule, LocalizedText } from '@cairn/protocol'
import type { AgentDraftFields } from '@cairn/protocol'

export const option = (value: string | undefined): string | undefined => {
  const text = value?.trim()
  return text ? text : undefined
}

export const generatedId = (
  name: LocalizedText,
  prefix: 'user' | 'imported',
  random: () => string,
) => {
  const slug = (name['en-US'] ?? name['zh-CN'] ?? 'agent')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `${prefix}.${slug || 'agent'}-${random()}`
}

const canonicalJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalJson(item)]),
    )
  }
  return value
}

export const agentDraftHash = (fields: AgentDraftFields): string =>
  createHash('sha256')
    .update(JSON.stringify(canonicalJson(fields)))
    .digest('hex')

export const DRAFT_HASH_FIELDS = [
  'name',
  'description',
  'icon',
  'color',
  'model',
  'tools',
  'skills',
  'permissions',
  'pathPolicy',
  'delegation',
  'limits',
  'context',
  'memory',
  'tags',
  'inputSchema',
  'outputSchema',
] as const

/** 草稿内容哈希只包含可编辑字段（与 `agentDraftHash` 一致）。 */
export const pickAgentDraftFields = (source: AgentDraftFields): AgentDraftFields => {
  const picked: Record<string, unknown> = { instructions: source.instructions }
  for (const key of DRAFT_HASH_FIELDS) {
    const value = source[key]
    if (value !== undefined) picked[key] = value
  }
  return picked as AgentDraftFields
}

/**
 * Agent 的权限预设只能收紧，不能放宽设置里的全局权限模式：只保留“拒绝”这类规则。
 * 否则一个“自动”的 Agent（包括从文件导入的）会在全局为“询问”时直接放行写入、执行和 MCP 调用。
 */
export function agentPresetRules(mode: PermissionMode): PermissionRule[] {
  return presetRules(mode).filter((rule) => rule.effect !== 'allow')
}
