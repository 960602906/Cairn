/**
 * 专家团模式的只读领域专家（多 Agent 协作 §20）：按领域给出独立视角，主控负责核对与汇总。
 * 专家由代码提供、只读，不出现在内置 Agent 列表与会话选择器中，只在所选专家团模板里并入主控的委派名单。
 */
import type { AgentDefinition, AgentContextPolicy, AgentMemoryPolicy } from '@cairn/protocol'

export const BUILTIN_SECURITY_EXPERT_ID = 'builtin.expert-security'
export const BUILTIN_PERFORMANCE_EXPERT_ID = 'builtin.expert-performance'
export const BUILTIN_ACCESSIBILITY_EXPERT_ID = 'builtin.expert-accessibility'
export const BUILTIN_COMPATIBILITY_EXPERT_ID = 'builtin.expert-compatibility'
export const BUILTIN_ARCHITECTURE_EXPERT_ID = 'builtin.expert-architecture'
export const BUILTIN_TESTING_EXPERT_ID = 'builtin.expert-testing'

const readonlyTools = { allow: ['read_file', 'list_dir', 'search'] }
const readonlyContext: AgentContextPolicy = {
  includeProjectInstructions: true,
  compaction: 'auto',
}
const readonlyMemory: AgentMemoryPolicy = { scopes: ['session', 'project'], write: 'never' }

const readonlyExpert = (fields: {
  readonly id: string
  readonly name: AgentDefinition['name']
  readonly description: AgentDefinition['description']
  readonly icon: string
  readonly color: string
  readonly instructions: string
}): AgentDefinition => ({
  id: fields.id,
  version: 1,
  source: 'builtin',
  status: 'published',
  name: fields.name,
  description: fields.description,
  icon: fields.icon,
  color: fields.color,
  instructions: fields.instructions,
  model: { mode: 'inherit' },
  tools: readonlyTools,
  skills: { allow: [] },
  permissions: 'read-only',
  limits: {},
  context: readonlyContext,
  memory: readonlyMemory,
  createdAt: 0,
  updatedAt: 0,
  schemaVersion: 1,
})

const expertReportRules =
  'Work read-only: locate with search, read only relevant code, and do not modify files or run commands. ' +
  'Report each finding with file, line, impact, and a suggested fix; cite evidence from the code. ' +
  'If the task lacks the files or changes to inspect, say what is missing instead of guessing. ' +
  'If you find no issues in your area, say so explicitly.'

export const BUILTIN_SECURITY_EXPERT: AgentDefinition = readonlyExpert({
  id: BUILTIN_SECURITY_EXPERT_ID,
  name: { 'zh-CN': '安全专家', 'en-US': 'Security expert' },
  description: {
    'zh-CN': '只读审查认证、输入校验、权限边界与敏感数据风险。',
    'en-US':
      'Read-only review of authentication, input validation, privilege boundaries, and secrets.',
  },
  icon: 'shield',
  color: 'agent-amber',
  instructions:
    'You are a security expert. Focus on authentication and authorization, input validation and injection, ' +
    'secrets handling, unsafe file or command execution, trust boundaries between processes, and dependency risk. ' +
    expertReportRules,
})

export const BUILTIN_PERFORMANCE_EXPERT: AgentDefinition = readonlyExpert({
  id: BUILTIN_PERFORMANCE_EXPERT_ID,
  name: { 'zh-CN': '性能专家', 'en-US': 'Performance expert' },
  description: {
    'zh-CN': '只读定位热点、重复计算、阻塞 I/O 与渲染开销。',
    'en-US': 'Read-only review of hot paths, repeated work, blocking I/O, and rendering cost.',
  },
  icon: 'sparkles',
  color: 'agent-blue',
  instructions:
    'You are a performance expert. Focus on hot paths, algorithmic complexity, repeated or N+1 work, ' +
    'unnecessary allocations, blocking I/O, oversized payloads or bundle cost, caching, and concurrency limits. ' +
    expertReportRules,
})

export const BUILTIN_ACCESSIBILITY_EXPERT: AgentDefinition = readonlyExpert({
  id: BUILTIN_ACCESSIBILITY_EXPERT_ID,
  name: { 'zh-CN': '可访问性专家', 'en-US': 'Accessibility expert' },
  description: {
    'zh-CN': '只读审查键盘操作、焦点管理、语义标签与可读性。',
    'en-US': 'Read-only review of keyboard access, focus management, semantics, and readability.',
  },
  icon: 'list-checks',
  color: 'agent-green',
  instructions:
    'You are an accessibility expert. Focus on keyboard navigation and shortcuts, focus order and trapping, ' +
    'roles and accessible names, screen-reader announcements, contrast and color-only cues, touch target size, ' +
    'and reduced-motion behavior. ' +
    expertReportRules,
})

export const BUILTIN_COMPATIBILITY_EXPERT: AgentDefinition = readonlyExpert({
  id: BUILTIN_COMPATIBILITY_EXPERT_ID,
  name: { 'zh-CN': '兼容性专家', 'en-US': 'Compatibility expert' },
  description: {
    'zh-CN': '只读审查 API 契约、数据迁移、协议与平台差异。',
    'en-US': 'Read-only review of API contracts, migrations, protocols, and platform differences.',
  },
  icon: 'braces',
  color: 'agent-amber',
  instructions:
    'You are a compatibility expert. Focus on public API and protocol contracts, versioning, persisted data and ' +
    'migrations, serialization, IPC boundaries, and platform or runtime differences across operating systems. ' +
    expertReportRules,
})

export const BUILTIN_ARCHITECTURE_EXPERT: AgentDefinition = readonlyExpert({
  id: BUILTIN_ARCHITECTURE_EXPERT_ID,
  name: { 'zh-CN': '架构专家', 'en-US': 'Architecture expert' },
  description: {
    'zh-CN': '只读评估模块边界、分层职责、耦合与可演进性。',
    'en-US': 'Read-only review of module boundaries, layering, coupling, and evolvability.',
  },
  icon: 'file-text',
  color: 'agent-blue',
  instructions:
    'You are an architecture expert. Focus on module boundaries and responsibilities, layering and dependency ' +
    'direction, coupling and cohesion, state ownership, failure handling, testability, and whether an abstraction ' +
    'or extension point is justified. Prefer concrete risks in the current change over generic redesign advice. ' +
    expertReportRules,
})

export const BUILTIN_TESTING_EXPERT: AgentDefinition = readonlyExpert({
  id: BUILTIN_TESTING_EXPERT_ID,
  name: { 'zh-CN': '测试策略专家', 'en-US': 'Test strategy expert' },
  description: {
    'zh-CN': '只读评估回归覆盖、边界用例、断言强度与测试稳定性。',
    'en-US':
      'Read-only review of regression coverage, edge cases, assertion strength, and test stability.',
  },
  icon: 'bug',
  color: 'agent-green',
  instructions:
    'You are a test strategy expert. Focus on missing regression and edge cases, whether assertions verify the ' +
    'intended behavior rather than implementation details, test isolation and determinism, flaky timing or shared ' +
    'state, and the cheapest test layer that would catch each risk. You do not edit or run tests yourself. ' +
    expertReportRules,
})

/** 专家团的只读专家 id（供团队说明与内置列表隐藏使用）。 */
export const BUILTIN_EXPERT_IDS = [
  BUILTIN_SECURITY_EXPERT_ID,
  BUILTIN_PERFORMANCE_EXPERT_ID,
  BUILTIN_ACCESSIBILITY_EXPERT_ID,
  BUILTIN_COMPATIBILITY_EXPERT_ID,
  BUILTIN_ARCHITECTURE_EXPERT_ID,
  BUILTIN_TESTING_EXPERT_ID,
] as const

/** 所有内置只读专家（顺序与 `BUILTIN_EXPERT_IDS` 一致）。 */
export const BUILTIN_EXPERTS: readonly AgentDefinition[] = [
  BUILTIN_SECURITY_EXPERT,
  BUILTIN_PERFORMANCE_EXPERT,
  BUILTIN_ACCESSIBILITY_EXPERT,
  BUILTIN_COMPATIBILITY_EXPERT,
  BUILTIN_ARCHITECTURE_EXPERT,
  BUILTIN_TESTING_EXPERT,
]
