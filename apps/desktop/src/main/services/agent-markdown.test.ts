import { describe, expect, it } from 'vitest'
import type { AgentDraftFields } from '@cairn/protocol'
import { formatAgentMarkdown, parseAgentMarkdown } from './agent-markdown.js'

const fields: AgentDraftFields = {
  name: { 'zh-CN': '评审员', 'en-US': 'Reviewer' },
  description: { 'zh-CN': '审查代码', 'en-US': 'Reviews code' },
  instructions: 'Review the diff carefully.',
  model: { mode: 'inherit' },
  tools: { allow: ['read'] },
  skills: { allow: ['*'] },
  permissions: 'read-only',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session'], write: 'never' },
}

describe('agent-markdown（M13-05）', () => {
  it('round-trips valid Markdown', () => {
    const markdown = formatAgentMarkdown(fields)
    expect(markdown).toContain('Review the diff carefully.')
    expect(parseAgentMarkdown(markdown)).toEqual({ ok: true, fields })
  })

  it('round-trips optional fields', () => {
    const full: AgentDraftFields = {
      ...fields,
      icon: 'bot',
      color: 'agent-blue',
      pathPolicy: { write: ['src/**'] },
      delegation: {
        enabled: true,
        allowedAgents: ['builtin.explorer'],
        maxDepth: 1,
        maxChildrenPerTurn: 2,
        maxParallel: 2,
        defaultWorkspace: 'shared',
        mergeReview: 'user',
      },
      tags: ['review'],
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
    }
    expect(parseAgentMarkdown(formatAgentMarkdown(full))).toEqual({ ok: true, fields: full })
  })

  it('reports front matter, YAML and schema errors', () => {
    expect(parseAgentMarkdown('no front matter')).toEqual({
      ok: false,
      path: 'markdown',
      code: 'front_matter',
    })
    expect(parseAgentMarkdown('---\nname: [unclosed\n---\nbody')).toEqual({
      ok: false,
      path: 'markdown',
      code: 'yaml',
    })
    expect(parseAgentMarkdown('---\n- item\n- item2\n---\nbody')).toEqual({
      ok: false,
      path: 'markdown',
      code: 'yaml',
    })
    const badSchema = formatAgentMarkdown(fields).replace(
      'permissions: read-only',
      'permissions: bogus',
    )
    expect(parseAgentMarkdown(badSchema)).toMatchObject({
      ok: false,
      path: 'permissions',
      code: 'schema',
    })
  })
})
