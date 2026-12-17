import { describe, expect, it } from 'vitest'
import {
  AGENT_INSTRUCTIONS_MAX_CHARS,
  type AgentDraftFields,
  type SkillCatalogEntry,
} from '@cairn/protocol'
import {
  BUILTIN_AGENTS,
  BUILTIN_CODER,
  BUILTIN_CODER_ID,
  BUILTIN_DELEGATION_AGENT_IDS,
  BUILTIN_EXPERT_IDS,
  BUILTIN_EXPLORER,
  BUILTIN_EXPLORER_ID,
  BUILTIN_HIDDEN_AGENT_IDS,
  BUILTIN_REVIEWER,
  BUILTIN_REVIEWER_ID,
  BUILTIN_TESTER,
  applyAgentUpdate,
  builtinAgent,
  canonicalAgentId,
  draftFieldsFromCreation,
  selectSkills,
  skillSelected,
  toolSelected,
  validateAgentDefinition,
  CODER_DELEGATION_INSTRUCTION,
  withCoderDelegation,
  type AgentValidationContext,
  type ToolLike,
} from './agents.js'

const readFile: ToolLike = { name: 'read_file', category: 'read' }
const writeFile: ToolLike = { name: 'write_file', category: 'write' }
const runCommand: ToolLike = { name: 'run_command', category: 'execute' }
const mcpEcho: ToolLike = {
  name: 'mcp_demo_echo',
  category: 'network',
  source: { kind: 'mcp', serverId: 'demo' },
}
const mcpOther: ToolLike = {
  name: 'mcp_other_ping',
  category: 'network',
  source: { kind: 'mcp', serverId: 'other' },
}

describe('toolSelected', () => {
  it('selects everything when there is no selection', () => {
    expect(toolSelected(undefined, readFile)).toBe(true)
    expect(toolSelected(undefined, mcpEcho)).toBe(true)
  })

  it('selects nothing when allow is empty', () => {
    expect(toolSelected({ allow: [] }, readFile)).toBe(false)
  })

  it('matches a wildcard, a category, a tool name and mcp:<serverId>', () => {
    expect(toolSelected({ allow: ['*'] }, runCommand)).toBe(true)
    expect(toolSelected({ allow: ['read'] }, readFile)).toBe(true)
    expect(toolSelected({ allow: ['read'] }, writeFile)).toBe(false)
    expect(toolSelected({ allow: ['write_file'] }, writeFile)).toBe(true)
    expect(toolSelected({ allow: ['write_file'] }, readFile)).toBe(false)
    expect(toolSelected({ allow: ['mcp:demo'] }, mcpEcho)).toBe(true)
    expect(toolSelected({ allow: ['mcp:demo'] }, mcpOther)).toBe(false)
  })

  it('lets deny win over allow', () => {
    expect(toolSelected({ allow: ['*'], deny: ['run_command'] }, runCommand)).toBe(false)
    expect(toolSelected({ allow: ['*'], deny: ['execute'] }, runCommand)).toBe(false)
    expect(toolSelected({ allow: ['*'], deny: ['mcp:demo'] }, mcpEcho)).toBe(false)
    expect(toolSelected({ allow: ['*'], deny: ['mcp:demo'] }, readFile)).toBe(true)
  })
})

const skill = (name: string, pinned = false): SkillCatalogEntry => ({
  name,
  description: `${name} skill`,
  sha256: 'a'.repeat(64),
  source: 'user',
  pinned,
  root: `/skills/${name}`,
  body: `# ${name}`,
  hasScripts: false,
  files: [],
})

describe('skillSelected and selectSkills', () => {
  it('selects everything when there is no selection', () => {
    expect(skillSelected(undefined, { name: 'review' })).toBe(true)
  })

  it('matches wildcard, explicit name, and lets deny win', () => {
    expect(skillSelected({ allow: ['*'] }, { name: 'review' })).toBe(true)
    expect(skillSelected({ allow: ['review'] }, { name: 'review' })).toBe(true)
    expect(skillSelected({ allow: ['review'] }, { name: 'other' })).toBe(false)
    expect(skillSelected({ allow: ['*'], deny: ['review'] }, { name: 'review' })).toBe(false)
  })

  it('merges pinned selections into the catalog', () => {
    const catalog = [skill('alpha'), skill('beta', true), skill('gamma')]
    const selected = selectSkills({ allow: ['alpha', 'beta'], pinned: ['alpha'] }, catalog)
    expect(selected.map((entry) => entry.name)).toEqual(['alpha', 'beta'])
    expect(selected.map((entry) => entry.pinned)).toEqual([true, true])
  })

  it('does not add a pinned skill that is not selected', () => {
    const catalog = [skill('alpha'), skill('beta')]
    const selected = selectSkills({ allow: ['alpha'], pinned: ['beta'] }, catalog)
    expect(selected.map((entry) => entry.name)).toEqual(['alpha'])
  })
})

const baseAgentFields = (): AgentDraftFields => ({
  name: { 'zh-CN': '评审员', 'en-US': 'Reviewer' },
  description: { 'zh-CN': '只读代码评审', 'en-US': 'Read-only review' },
  instructions: 'Review the diff.',
  model: { mode: 'inherit' },
  tools: { allow: ['read'] },
  skills: { allow: ['*'] },
  permissions: 'ask',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session'], write: 'never' },
})

const context = (overrides: Partial<AgentValidationContext> = {}): AgentValidationContext => ({
  knownTools: ['read_file', 'write_file', 'run_command'],
  mcpServers: ['demo'],
  mcpTools: ['mcp_demo_echo'],
  skillNames: ['review', 'release'],
  hasModel: (model) => model.providerId === 'openai' && model.modelId === 'gpt',
  ...overrides,
})

describe('validateAgentDefinition', () => {
  it('accepts a valid definition', () => {
    const result = validateAgentDefinition(baseAgentFields(), context())
    expect(result).toEqual({ ok: true, errors: [], warnings: [] })
  })

  it('requires a name and a description in at least one language', () => {
    const result = validateAgentDefinition(
      {
        ...baseAgentFields(),
        name: {},
        description: { 'zh-CN': '   ' },
      },
      context(),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.map((issue) => issue.code)).toEqual([
      'name_required',
      'description_required',
    ])
  })

  it('rejects instructions over the character limit', () => {
    const result = validateAgentDefinition(
      { ...baseAgentFields(), instructions: 'x'.repeat(AGENT_INSTRUCTIONS_MAX_CHARS + 1) },
      context(),
    )
    expect(result.errors).toContainEqual({ path: 'instructions', code: 'instructions_too_long' })
  })

  it('rejects unknown tools and skills in allow lists', () => {
    const result = validateAgentDefinition(
      {
        ...baseAgentFields(),
        tools: { allow: ['read', 'nope_tool'] },
        skills: { allow: ['review', 'nope_skill'] },
      },
      context(),
    )
    expect(result.errors).toContainEqual({
      path: 'tools.allow.1',
      code: 'unknown_tool',
      params: { tool: 'nope_tool' },
    })
    expect(result.errors).toContainEqual({
      path: 'skills.allow.1',
      code: 'unknown_skill',
      params: { skill: 'nope_skill' },
    })
  })

  it('accepts a known mcp selector and a known mcp tool', () => {
    const result = validateAgentDefinition(
      { ...baseAgentFields(), tools: { allow: ['mcp:demo', 'mcp_demo_echo'] } },
      context(),
    )
    expect(result.ok).toBe(true)
  })

  it('requires a primary model when fixed and rejects unknown ones', () => {
    const missing = validateAgentDefinition(
      { ...baseAgentFields(), model: { mode: 'fixed' } },
      context(),
    )
    expect(missing.errors).toContainEqual({ path: 'model.primary', code: 'model_required' })

    const unknown = validateAgentDefinition(
      {
        ...baseAgentFields(),
        model: { mode: 'fixed', primary: { providerId: 'other', modelId: 'x' } },
      },
      context(),
    )
    expect(unknown.errors).toContainEqual({ path: 'model.primary', code: 'unknown_model' })
  })

  it('accepts a fixed primary model that exists', () => {
    const result = validateAgentDefinition(
      {
        ...baseAgentFields(),
        model: { mode: 'fixed', primary: { providerId: 'openai', modelId: 'gpt' } },
      },
      context(),
    )
    expect(result.ok).toBe(true)
  })

  it('only warns about unknown deny selectors, fallbacks, auxiliary models and memory writes', () => {
    const result = validateAgentDefinition(
      {
        ...baseAgentFields(),
        tools: { allow: ['read'], deny: ['nope_tool'] },
        skills: { allow: ['*'], pinned: ['nope_skill'] },
        model: {
          mode: 'fixed',
          primary: { providerId: 'openai', modelId: 'gpt' },
          fallbacks: [{ providerId: 'other', modelId: 'x' }],
          auxiliary: { providerId: 'other', modelId: 'x' },
        },
        memory: { scopes: ['session'], write: 'propose' },
      },
      context(),
    )
    expect(result.ok).toBe(true)
    expect(result.warnings.map((issue) => issue.code)).toEqual([
      'unknown_tool',
      'unknown_skill',
      'unknown_model',
      'unknown_model',
    ])
  })

  it('accepts known deny selectors and known fallback models without warnings', () => {
    const result = validateAgentDefinition(
      {
        ...baseAgentFields(),
        tools: { allow: ['read'], deny: ['write_file', 'mcp:demo'] },
        skills: { allow: ['*'], pinned: ['review'] },
        model: {
          mode: 'fixed',
          primary: { providerId: 'openai', modelId: 'gpt' },
          fallbacks: [{ providerId: 'openai', modelId: 'gpt' }],
        },
      },
      context(),
    )
    expect(result).toEqual({ ok: true, errors: [], warnings: [] })
  })

  it('requires at least one published target when delegation is enabled', () => {
    const required = validateAgentDefinition(
      {
        ...baseAgentFields(),
        delegation: {
          enabled: true,
          allowedAgents: [],
          maxDepth: 1,
          maxChildrenPerTurn: 2,
          maxParallel: 2,
          defaultWorkspace: 'shared',
          mergeReview: 'user',
        },
      },
      context({ publishedAgentIds: [] }),
    )
    expect(required.errors).toContainEqual({
      path: 'delegation.allowedAgents',
      code: 'delegation_agents_required',
    })

    const unpublished = validateAgentDefinition(
      {
        ...baseAgentFields(),
        delegation: {
          enabled: true,
          allowedAgents: ['user.draft-only'],
          maxDepth: 1,
          maxChildrenPerTurn: 2,
          maxParallel: 2,
          defaultWorkspace: 'shared',
          mergeReview: 'user',
        },
      },
      context({ publishedAgentIds: [BUILTIN_REVIEWER_ID] }),
    )
    expect(unpublished.errors).toContainEqual({
      path: 'delegation.allowedAgents.0',
      code: 'delegation_agent_not_published',
      params: { agent: 'user.draft-only' },
    })

    const withoutPublishedContext = validateAgentDefinition(
      {
        ...baseAgentFields(),
        delegation: {
          enabled: true,
          allowedAgents: ['user.unknown'],
          maxDepth: 1,
          maxChildrenPerTurn: 2,
          maxParallel: 2,
          defaultWorkspace: 'shared',
          mergeReview: 'user',
        },
      },
      context(),
    )
    expect(withoutPublishedContext.ok).toBe(true)
  })
})

describe('builtin agents (M4-11)', () => {
  const context: AgentValidationContext = {
    knownTools: ['read_file', 'list_dir', 'search', 'write_file', 'edit_file', 'run_command'],
    mcpServers: [],
    mcpTools: [],
    skillNames: [],
    hasModel: () => false,
    publishedAgentIds: BUILTIN_AGENTS.map((agent) => agent.id),
  }

  it('lists the builtin agents and resolves them by id', () => {
    expect(BUILTIN_AGENTS.map((agent) => agent.id)).toEqual([
      BUILTIN_CODER_ID,
      BUILTIN_EXPLORER_ID,
      BUILTIN_REVIEWER_ID,
      BUILTIN_TESTER.id,
      ...BUILTIN_EXPERT_IDS,
    ])
    expect(builtinAgent(BUILTIN_CODER_ID)).toBe(BUILTIN_CODER)
    // M10-01：编程助手可以读取并提议写入全局记忆（写入仍需确认）。
    expect(BUILTIN_CODER.memory).toEqual({
      scopes: ['session', 'project', 'global'],
      write: 'propose',
    })
    expect(builtinAgent(BUILTIN_EXPLORER_ID)).toBe(BUILTIN_EXPLORER)
    expect(builtinAgent('user.custom')).toBeUndefined()
  })

  it('maps superseded official agent ids to their builtin replacements', () => {
    expect(canonicalAgentId('agent-explorer')).toBe(BUILTIN_EXPLORER_ID)
    expect(canonicalAgentId('agent-reviewer')).toBe(BUILTIN_REVIEWER_ID)
    expect(canonicalAgentId('agent-tester')).toBe(BUILTIN_TESTER.id)
    expect(canonicalAgentId('user.custom')).toBe('user.custom')
  })

  it('reuses builtin coder delegation defaults when the definition omits delegation', () => {
    const stripped = { ...BUILTIN_CODER, delegation: undefined } as typeof BUILTIN_CODER
    const merged = withCoderDelegation(stripped)
    expect(merged.delegation?.enabled).toBe(true)
    expect(merged.delegation?.allowedAgents).toEqual([
      BUILTIN_EXPLORER_ID,
      BUILTIN_REVIEWER_ID,
      BUILTIN_TESTER.id,
    ])
  })

  it('validates builtin coder with builtin delegation targets', () => {
    const coder = withCoderDelegation(BUILTIN_CODER)
    expect(validateAgentDefinition(coder, context)).toEqual({
      ok: true,
      errors: [],
      warnings: [],
    })
    expect(coder.delegation).toMatchObject({
      enabled: true,
      allowedAgents: [BUILTIN_EXPLORER_ID, BUILTIN_REVIEWER_ID, BUILTIN_TESTER.id],
    })
    expect(coder.instructions).toContain('Use the delegate tool when a listed teammate')
    expect(BUILTIN_CODER.delegation).toEqual({
      enabled: true,
      allowedAgents: [BUILTIN_EXPLORER_ID, BUILTIN_REVIEWER_ID, BUILTIN_TESTER.id],
      maxDepth: 1,
      maxChildrenPerTurn: 6,
      maxParallel: 3,
      defaultWorkspace: 'auto',
      mergeReview: 'user',
    })
  })

  it('appends the coder delegation instruction to non-empty instructions', () => {
    const custom = { ...BUILTIN_CODER, instructions: 'Custom lead instructions' }
    const merged = withCoderDelegation(custom)
    expect(merged.instructions).toContain('Custom lead instructions')
    expect(merged.instructions).toContain(CODER_DELEGATION_INSTRUCTION)
  })

  it('does not duplicate the coder delegation instruction when it is already present', () => {
    const withText = { ...BUILTIN_CODER, instructions: CODER_DELEGATION_INSTRUCTION }
    const merged = withCoderDelegation(withText)
    expect(merged.instructions).toBe(CODER_DELEGATION_INSTRUCTION)
  })

  it('keeps the explorer, reviewer and panel experts strictly read-only', () => {
    const experts = BUILTIN_EXPERT_IDS.map((id) => builtinAgent(id)!)
    for (const agent of [BUILTIN_EXPLORER, BUILTIN_REVIEWER, ...experts]) {
      expect(agent.permissions).toBe('read-only')
      expect(agent.tools.allow).toEqual(['read_file', 'list_dir', 'search'])
      expect(agent.tools.deny).toBeUndefined()
      expect(agent.memory).toEqual({ scopes: ['session', 'project'], write: 'never' })
    }
    expect(BUILTIN_REVIEWER.outputSchema).toMatchObject({
      required: ['issues'],
    })
    for (const agent of experts) {
      expect(agent.instructions).toContain('Work read-only')
      expect(agent.delegation).toBeUndefined()
    }
    // 专家是专家团专用：不进入编程助手的默认委派名单，但在内置列表中隐藏。
    for (const id of BUILTIN_EXPERT_IDS) {
      expect(BUILTIN_DELEGATION_AGENT_IDS).not.toContain(id)
    }
    expect(BUILTIN_HIDDEN_AGENT_IDS).toEqual(
      expect.arrayContaining([...BUILTIN_DELEGATION_AGENT_IDS, ...BUILTIN_EXPERT_IDS]),
    )
  })

  it('constrains the tester to test paths and keeps execution behind approval', () => {
    expect(BUILTIN_TESTER.permissions).toBe('ask')
    expect(BUILTIN_TESTER.tools.allow).toEqual([
      'read_file',
      'list_dir',
      'search',
      'write_file',
      'edit_file',
      'run_command',
    ])
    expect(BUILTIN_TESTER.pathPolicy?.write).toEqual(
      expect.arrayContaining(['**/*.{test,spec}.*', '**/tests/**', '**/e2e/**']),
    )
  })
})

const toolBaseFields = (): AgentDraftFields => ({
  name: { 'zh-CN': '审查员' },
  description: { 'zh-CN': '只读审查' },
  instructions: 'Review the change.',
  model: { mode: 'inherit' },
  tools: { allow: ['read_file'] },
  skills: { allow: [] },
  permissions: 'read-only',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session'], write: 'never' },
})

describe('agent tool inputs', () => {
  it('fills creation defaults with the conservative preset', () => {
    const fields = draftFieldsFromCreation({
      name: { 'zh-CN': '审查员' },
      description: { 'zh-CN': '只读审查' },
      instructions: 'Review the change.',
    })
    expect(fields.permissions).toBe('read-only')
    expect(fields.tools).toEqual({ allow: ['read'] })
    expect(fields.skills).toEqual({ allow: ['*'] })
    expect(fields.model).toEqual({ mode: 'inherit' })
    expect(fields.limits).toEqual({})
    expect(fields.context).toEqual({ includeProjectInstructions: true, compaction: 'auto' })
    expect(fields.memory).toEqual({ scopes: ['session', 'project'], write: 'propose' })
    expect(fields.delegation).toBeUndefined()
  })

  it('keeps explicit creation fields and adds conservative delegation limits', () => {
    const fields = draftFieldsFromCreation({
      name: { 'en-US': 'Reviewer' },
      description: { 'en-US': 'Read-only review' },
      instructions: 'Review.',
      tools: { allow: ['read', 'write'], deny: ['run_command'] },
      skills: { allow: ['tdd'], pinned: ['tdd'] },
      permissions: 'ask',
      model: { providerId: 'p', modelId: 'm' },
      delegationAgentIds: ['builtin.explorer'],
      pathPolicy: { write: ['tests/**'] },
      limits: { maxStepsPerTurn: 12 },
      context: { includeProjectInstructions: false, compaction: 'off' },
      memory: { scopes: ['project'], write: 'auto' },
      tags: ['review'],
    })
    expect(fields.tools).toEqual({ allow: ['read', 'write'], deny: ['run_command'] })
    expect(fields.skills).toEqual({ allow: ['tdd'], pinned: ['tdd'] })
    expect(fields.permissions).toBe('ask')
    expect(fields.model).toEqual({ mode: 'fixed', primary: { providerId: 'p', modelId: 'm' } })
    expect(fields.delegation).toMatchObject({
      enabled: true,
      allowedAgents: ['builtin.explorer'],
      maxDepth: 1,
      maxChildrenPerTurn: 6,
      maxParallel: 3,
      defaultWorkspace: 'auto',
      mergeReview: 'user',
    })
    expect(fields.pathPolicy).toEqual({ write: ['tests/**'] })
    expect(fields.limits).toEqual({ maxStepsPerTurn: 12 })
    expect(fields.context).toEqual({ includeProjectInstructions: false, compaction: 'off' })
    expect(fields.memory).toEqual({ scopes: ['project'], write: 'auto' })
    expect(fields.tags).toEqual(['review'])
  })

  it('merges update patches and clears optional fields with null', () => {
    const base: AgentDraftFields = {
      ...toolBaseFields(),
      icon: 'shield',
      color: 'agent-blue',
      tags: ['review'],
      pathPolicy: { write: ['tests/**'] },
      delegation: {
        enabled: true,
        allowedAgents: ['builtin.explorer'],
        maxDepth: 1,
        maxChildrenPerTurn: 6,
        maxParallel: 3,
        defaultWorkspace: 'auto',
        mergeReview: 'user',
      },
    }
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      name: { 'en-US': 'Reviewer' },
      instructions: 'Review carefully.',
      permissions: 'ask',
      tools: { allow: ['read', 'write'] },
      icon: null,
      color: null,
      tags: null,
      pathPolicy: null,
      delegationAgentIds: null,
      model: { providerId: 'p', modelId: 'm' },
    })
    expect(updated.name).toEqual({ 'zh-CN': '审查员', 'en-US': 'Reviewer' })
    expect(updated.description).toEqual(base.description)
    expect(updated.instructions).toBe('Review carefully.')
    expect(updated.permissions).toBe('ask')
    expect(updated.tools).toEqual({ allow: ['read', 'write'] })
    expect(updated.icon).toBeUndefined()
    expect(updated.color).toBeUndefined()
    expect(updated.tags).toBeUndefined()
    expect(updated.pathPolicy).toBeUndefined()
    expect(updated.delegation).toBeUndefined()
    expect(updated.model).toEqual({ mode: 'fixed', primary: { providerId: 'p', modelId: 'm' } })
  })

  it('keeps the rest of an existing delegation policy when only targets change', () => {
    const base: AgentDraftFields = {
      ...toolBaseFields(),
      delegation: {
        enabled: true,
        allowedAgents: ['builtin.explorer'],
        maxDepth: 2,
        maxChildrenPerTurn: 4,
        maxParallel: 2,
        defaultWorkspace: 'isolated',
        mergeReview: 'parent-then-user',
      },
    }
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      delegationAgentIds: ['builtin.reviewer'],
    })
    expect(updated.delegation).toMatchObject({
      enabled: true,
      allowedAgents: ['builtin.reviewer'],
      maxDepth: 2,
      maxChildrenPerTurn: 4,
      maxParallel: 2,
      defaultWorkspace: 'isolated',
      mergeReview: 'parent-then-user',
    })
  })

  it('leaves untouched fields alone when the patch only names the agent', () => {
    const base = toolBaseFields()
    const updated = applyAgentUpdate(base, { agentId: 'user.reviewer' })
    expect(updated).toEqual(base)
  })

  it('copies deny and pinned selections and a write-less path policy from the base', () => {
    const base: AgentDraftFields = {
      ...toolBaseFields(),
      tools: { allow: ['read'], deny: ['run_command'] },
      skills: { allow: ['tdd'], deny: ['legacy'], pinned: ['tdd'] },
      pathPolicy: {},
    }
    const updated = applyAgentUpdate(base, { agentId: 'user.reviewer' })
    expect(updated.tools).toEqual({ allow: ['read'], deny: ['run_command'] })
    expect(updated.skills).toEqual({ allow: ['tdd'], deny: ['legacy'], pinned: ['tdd'] })
    expect(updated.pathPolicy).toEqual({})
  })

  it('applies every optional patch field and resets the model to inherit', () => {
    const base = toolBaseFields()
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      description: { 'en-US': 'Updated' },
      tools: { allow: ['read', 'write'], deny: ['run_command'] },
      skills: { allow: ['tdd'], deny: ['legacy'], pinned: ['tdd'] },
      limits: { maxStepsPerTurn: 5 },
      context: { includeProjectInstructions: false, compaction: 'off' },
      memory: { scopes: ['global'], write: 'never' },
      icon: 'sparkles',
      color: 'agent-blue',
      tags: ['updated'],
      pathPolicy: { write: ['src/**'] },
      model: null,
      delegationAgentIds: ['builtin.explorer'],
    })
    expect(updated.description).toEqual({ 'zh-CN': '只读审查', 'en-US': 'Updated' })
    expect(updated.tools).toEqual({ allow: ['read', 'write'], deny: ['run_command'] })
    expect(updated.skills).toEqual({ allow: ['tdd'], deny: ['legacy'], pinned: ['tdd'] })
    expect(updated.limits).toEqual({ maxStepsPerTurn: 5 })
    expect(updated.context).toEqual({ includeProjectInstructions: false, compaction: 'off' })
    expect(updated.memory).toEqual({ scopes: ['global'], write: 'never' })
    expect(updated.icon).toBe('sparkles')
    expect(updated.color).toBe('agent-blue')
    expect(updated.tags).toEqual(['updated'])
    expect(updated.pathPolicy).toEqual({ write: ['src/**'] })
    expect(updated.model).toEqual({ mode: 'inherit' })
    expect(updated.delegation).toMatchObject({
      enabled: true,
      allowedAgents: ['builtin.explorer'],
      maxDepth: 1,
      maxChildrenPerTurn: 6,
      maxParallel: 3,
    })
  })

  it('clears delegation with an empty target list and accepts a write-less path policy', () => {
    const base: AgentDraftFields = {
      ...toolBaseFields(),
      delegation: {
        enabled: true,
        allowedAgents: ['builtin.explorer'],
        maxDepth: 1,
        maxChildrenPerTurn: 6,
        maxParallel: 3,
        defaultWorkspace: 'auto',
        mergeReview: 'user',
      },
    }
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      delegationAgentIds: [],
      pathPolicy: {},
    })
    expect(updated.delegation).toBeUndefined()
    expect(updated.pathPolicy).toEqual({})
  })

  it('merges optional skill deny and pinned lists from a patch', () => {
    const base = toolBaseFields()
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      skills: { allow: ['tdd'], deny: ['legacy'], pinned: ['tdd'] },
    })
    expect(updated.skills).toEqual({ allow: ['tdd'], deny: ['legacy'], pinned: ['tdd'] })
  })

  it('allows skill patches that only replace the allow list', () => {
    const base = toolBaseFields()
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      skills: { allow: ['review'] },
    })
    expect(updated.skills).toEqual({ allow: ['review'] })
  })

  it('merges tool deny lists from a patch', () => {
    const base = toolBaseFields()
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      tools: { allow: ['read'], deny: ['run_command'] },
    })
    expect(updated.tools).toEqual({ allow: ['read'], deny: ['run_command'] })
  })

  it('allows tool patches that only replace the allow list', () => {
    const base = toolBaseFields()
    const updated = applyAgentUpdate(base, {
      agentId: 'user.reviewer',
      tools: { allow: ['write'] },
    })
    expect(updated.tools).toEqual({ allow: ['write'] })
  })

  it('handles empty delegation targets and optional creation fields without deny lists', () => {
    const fields = draftFieldsFromCreation({
      name: { 'en-US': 'A' },
      description: { 'en-US': 'B' },
      instructions: 'x',
      tools: { allow: ['read'] },
      skills: { allow: ['tdd'], deny: ['legacy'] },
      delegationAgentIds: [],
      icon: 'sparkles',
      color: 'agent-blue',
      pathPolicy: {},
      tags: ['t'],
    })
    expect(fields.delegation).toBeUndefined()
    expect(fields.tools).toEqual({ allow: ['read'] })
    expect(fields.skills).toEqual({ allow: ['tdd'], deny: ['legacy'] })
    expect(fields.icon).toBe('sparkles')
    expect(fields.color).toBe('agent-blue')
    expect(fields.pathPolicy).toEqual({})
    expect(fields.tags).toEqual(['t'])
  })
})
