import { describe, expect, it } from 'vitest'
import type { McpToolExposure } from '@cairn/protocol'
import {
  estimateSavedMcpTokens,
  formatMcpSearchResults,
  MCP_CATALOG_MAX_CHARS,
  searchMcpTools,
  shouldLazyLoadMcpTools,
  summarizeDeferredMcpCatalog,
} from './mcp-tool-search.js'
import { buildSystemPrompt } from './system-prompt.js'
import { buildRunSnapshot } from './run-snapshot.js'

function makeTool(
  serverId: string,
  originalName: string,
  extra?: Partial<McpToolExposure>,
): McpToolExposure {
  return {
    name: `${serverId}.${originalName}`,
    originalName,
    serverId,
    description: `Run ${originalName} against ${serverId}`,
    category: 'network',
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['sql'],
    },
    ...extra,
  }
}

describe('mcp-tool-search (M15-02)', () => {
  it('evaluates lazy loading modes and thresholds accurately', () => {
    expect(shouldLazyLoadMcpTools(0)).toBe(false)
    expect(shouldLazyLoadMcpTools(0, { mode: 'lazy' })).toBe(false)
    expect(shouldLazyLoadMcpTools(15)).toBe(false)
    expect(shouldLazyLoadMcpTools(16)).toBe(true)
    expect(shouldLazyLoadMcpTools(5, { threshold: 4 })).toBe(true)
    expect(shouldLazyLoadMcpTools(40, { mode: 'eager' })).toBe(false)
    expect(shouldLazyLoadMcpTools(1, { mode: 'lazy' })).toBe(true)
  })

  it('scores and filters MCP tools by exact name, prefix, serverId, schema properties, description, and category', () => {
    const tools: McpToolExposure[] = [
      makeTool('postgres', 'query', {
        category: 'read',
        description: 'Execute a read-only SQL select query',
        inputSchema: {
          type: 'object',
          properties: { sql_statement: { type: 'string' } },
          required: ['sql_statement'],
        },
      }),
      makeTool('postgres', 'query_explain', {
        category: 'read',
        description: 'Explain SQL execution plan',
      }),
      makeTool('github', 'create_issue', {
        category: 'write',
        description: 'Create a GitHub issue in a repository',
        inputSchema: {
          type: 'object',
          properties: { repo: { type: 'string' }, title: { type: 'string' } },
          required: ['repo', 'title'],
        },
      }),
      makeTool('linear', 'list_tickets', {
        category: 'read',
        description: 'List sprint tickets',
        inputSchema: {},
      }),
    ]

    // Exact originalName beats prefix
    const qExact = searchMcpTools(tools, { query: 'query' })
    expect(qExact[0]?.name).toBe('postgres.query')
    expect(qExact[1]?.name).toBe('postgres.query_explain')

    // Multi-token + property match
    const qProp = searchMcpTools(tools, { query: 'postgres sql_statement' })
    expect(qProp[0]?.name).toBe('postgres.query')

    // Category token match & explicit category/server filter
    expect(searchMcpTools(tools, { query: 'write' }).map((t) => t.name)).toEqual([
      'github.create_issue',
    ])
    expect(searchMcpTools(tools, { serverId: 'github', category: 'read', query: 'issue' })).toEqual(
      [],
    )
    expect(searchMcpTools(tools, { serverId: 'postgres' }).map((t) => t.name)).toEqual([
      'postgres.query',
      'postgres.query_explain',
    ])

    // Empty query lists alphabetically with clamped limit
    expect(searchMcpTools(tools, { limit: 2 }).map((t) => t.name)).toEqual([
      'github.create_issue',
      'linear.list_tickets',
    ])

    // Non-matching query
    expect(searchMcpTools(tools, { query: 'nonexistent_xyz' })).toEqual([])

    // Partial serverId token matches via server id substring
    expect(searchMcpTools(tools, { query: 'post' }).map((t) => t.name)).toContain('postgres.query')
  })

  it('summarizes deferred MCP server catalog stably and truncates huge catalogs', () => {
    expect(summarizeDeferredMcpCatalog([])).toBe('')
    const many = Array.from({ length: 8 }, (_, i) => makeTool('github', `tool_${i}`))
    many.push(makeTool('alpha', 'ping'))
    const summary = summarizeDeferredMcpCatalog(many)
    expect(summary).toContain('- alpha (1 tools): ping')
    expect(summary.indexOf('- alpha')).toBeLessThan(summary.indexOf('- github'))
    expect(summary).toContain('+2 more')

    const huge = Array.from({ length: 80 }, (_, s) =>
      makeTool(`server_with_very_long_identifier_${s}`, `operation_handler_${s}`),
    )
    const truncated = summarizeDeferredMcpCatalog(huge)
    expect(truncated.length).toBeLessThanOrEqual(MCP_CATALOG_MAX_CHARS)
    expect(truncated).toContain('...(truncated)')
  })

  it('formats search results and estimates saved tokens', () => {
    expect(formatMcpSearchResults([], 20)).toContain('No MCP tools matched out of 20')

    const t1 = makeTool('github', 'create_issue', {
      description: '',
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' }, body: { type: 'string' } },
        required: ['title'],
      },
    })
    const t2 = makeTool('alpha', 'ping', { inputSchema: { properties: 'invalid' as unknown } })
    const formatted = formatMcpSearchResults([t1, t2], 25)
    expect(formatted).toContain('Activated 2 MCP tool(s) (out of 25 total)')
    expect(formatted).toContain('Parameters (* = required): title*, body')
    expect(formatted).toContain('Description: MCP tool create_issue')
    expect(formatted).toContain('Parameters (* = required): none')

    const pool = Array.from({ length: 20 }, (_, i) =>
      makeTool('srv', `fn_${i}`, {
        description: 'A detailed description of what this enterprise tool accomplishes '.repeat(3),
      }),
    )
    const savedInitial = estimateSavedMcpTokens(pool, new Set())
    const savedAfterSome = estimateSavedMcpTokens(
      pool,
      new Set(['srv.fn_0', 'srv.fn_1', 'srv.fn_2']),
    )
    expect(savedInitial).toBeGreaterThan(savedAfterSome)
    expect(estimateSavedMcpTokens(pool, new Set(pool.map((t) => t.name)))).toBe(0)
  })

  it('injects # Deferred MCP tools into buildSystemPrompt and mcpTools stats into buildRunSnapshot', () => {
    const prompt = buildSystemPrompt({
      tools: true,
      environment: { os: 'macOS', workspacePath: '/work', date: '2026-12-21' },
      deferredMcpCatalog: '- postgres (10 tools): query, schema',
    })
    expect(prompt).toContain('# Deferred MCP tools')
    expect(prompt).toContain('- postgres (10 tools): query, schema')

    const snap = buildRunSnapshot({
      runId: 'r1',
      agent: { id: 'default', version: 1 },
      model: { providerId: 'openai', modelId: 'gpt-4o' },
      systemPrompt: prompt,
      tools: [],
      mcpTools: { total: 22, activated: 2, lazy: true, savedTokens: 1400 },
      history: [],
    })
    expect(snap.mcpTools).toEqual({ total: 22, activated: 2, lazy: true, savedTokens: 1400 })
  })
})
