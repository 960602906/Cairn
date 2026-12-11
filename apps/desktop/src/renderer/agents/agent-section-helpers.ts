/** Agent 分区共享的设置助手（M11-06 从 AgentSections.tsx 拆出）。 */
import type { AgentDraftFields, LocalizedText } from '@cairn/protocol'
import type { AgentSection } from './model.js'

export const CATEGORIES = ['read', 'write', 'execute', 'network'] as const
export const MODES = ['read-only', 'ask', 'auto', 'full-access'] as const
export const PRIMARY_SECTIONS: readonly AgentSection[] = [
  'basic',
  'instructions',
  'model',
  'permissions',
]
export const ADVANCED_SECTIONS: readonly AgentSection[] = [
  'capabilities',
  'limits',
  'context',
  'memory',
  'delegation',
]

export const updateAgentField = <K extends keyof AgentDraftFields>(
  fields: AgentDraftFields,
  key: K,
  value: AgentDraftFields[K],
): AgentDraftFields => ({ ...fields, [key]: value })

export const withLocalized = (
  value: LocalizedText,
  language: 'zh-CN' | 'en-US',
  text: string,
): LocalizedText =>
  language === 'zh-CN' ? { ...value, 'zh-CN': text } : { ...value, 'en-US': text }

export const toggleInList = (list: readonly string[], value: string): string[] =>
  list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
