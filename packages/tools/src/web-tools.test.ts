import { describe, expect, it, vi } from 'vitest'
import {
  PermissionReasonCode,
  ToolError,
  decidePermission,
  planModeGuard,
  presetRules,
  type ToolContext,
} from '@cairn/core'
import {
  WEB_FETCH_TOOL,
  WEB_SEARCH_TOOL,
  createWebFetchTool,
  createWebSearchTool,
} from './web-tools.js'
import type { ToolDefinition } from '@cairn/core'

const ctx = (maxOutputTokens = 8000) => ({ maxOutputTokens }) as ToolContext

const textOf = (result: { content: readonly { type: string; text?: string }[] }) =>
  result.content.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('')

describe('web_fetch 工具（M13-01）', () => {
  it('is a parallel network tool with a strict schema', () => {
    const tool = createWebFetchTool({ fetch: vi.fn() })
    expect(tool.name).toBe(WEB_FETCH_TOOL)
    expect(tool.category).toBe('network')
    expect(tool.trust).toBe('builtin')
    expect(tool.parallel).toBe(true)
    expect(tool.inputSchema).toMatchObject({
      required: ['url'],
      additionalProperties: false,
    })
    expect(tool.description).toContain('untrusted')
  })

  it('forwards the trimmed URL and output budget to the reader', async () => {
    const fetch = vi.fn(async () => ({
      finalUrl: 'https://example.com/',
      status: 200,
      truncated: false,
      text: '[External web content]\nhello\n[End of external web content]',
    }))
    const tool = createWebFetchTool({ fetch })
    const output = textOf(await tool.execute({ url: '  https://example.com/  ' }, ctx(1234)))
    expect(fetch).toHaveBeenCalledWith('https://example.com/', 1234)
    expect(output).toContain('hello')
  })

  it('rejects missing, blank and overly long URLs before fetching', async () => {
    const fetch = vi.fn()
    const tool = createWebFetchTool({ fetch })
    for (const input of [
      null,
      [],
      {},
      { url: '   ' },
      { url: 42 },
      { url: `https://x/${'a'.repeat(5000)}` },
    ]) {
      await expect(tool.execute(input, ctx())).rejects.toMatchObject({ code: 'tool.invalid_input' })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('propagates ToolError and wraps unexpected failures', async () => {
    const toolError = createWebFetchTool({
      fetch: async () => {
        throw new ToolError('tool.execution_failed', 'blocked')
      },
    })
    await expect(toolError.execute({ url: 'https://example.com' }, ctx())).rejects.toBeInstanceOf(
      ToolError,
    )
    const generic = createWebFetchTool({
      fetch: async () => {
        throw new Error('network down')
      },
    })
    await expect(generic.execute({ url: 'https://example.com' }, ctx())).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'network down',
    })
    const empty = createWebFetchTool({
      fetch: async () => {
        throw 'nope'
      },
    })
    await expect(empty.execute({ url: 'https://example.com' }, ctx())).rejects.toMatchObject({
      message: 'web_fetch failed unexpectedly.',
    })
    const blank = createWebFetchTool({
      fetch: async () => {
        throw new Error('   ')
      },
    })
    await expect(blank.execute({ url: 'https://example.com' }, ctx())).rejects.toMatchObject({
      message: 'web_fetch failed unexpectedly.',
    })
  })
})

describe('web_search 工具（M13-01）', () => {
  it('formats results as an untrusted markdown list', async () => {
    const search = vi.fn(async () => ({
      provider: 'brave',
      results: [
        { title: 'Cairn', url: 'https://example.com/cairn', snippet: 'A   coding\nagent' },
        { title: 'Other', url: 'https://example.com/other', snippet: '' },
      ],
    }))
    const tool = createWebSearchTool({ search })
    expect(tool.name).toBe(WEB_SEARCH_TOOL)
    expect(tool.category).toBe('network')
    const output = textOf(await tool.execute({ query: '  cairn agent  ' }, ctx()))
    expect(search).toHaveBeenCalledWith('cairn agent')
    expect(output).toContain('External web search results')
    expect(output).toContain('1. [Cairn](https://example.com/cairn)\n   A coding agent')
    expect(output).toContain('2. [Other](https://example.com/other)')
    expect(output).toContain('[End of external web content]')
  })

  it('forwards optional maxResults and reports empty results', async () => {
    const search = vi.fn(async () => ({ provider: 'tavily', results: [] }))
    const tool = createWebSearchTool({ search })
    const output = textOf(await tool.execute({ query: 'cairn', maxResults: 3 }, ctx()))
    expect(search).toHaveBeenCalledWith('cairn', 3)
    expect(output).toContain('No results found.')
  })

  it('validates query and maxResults', async () => {
    const search = vi.fn()
    const tool = createWebSearchTool({ search })
    for (const input of [
      null,
      {},
      { query: '' },
      { query: 'x'.repeat(1001) },
      { query: 'ok', maxResults: 0 },
      { query: 'ok', maxResults: 11 },
      { query: 'ok', maxResults: 1.5 },
      { query: 'ok', maxResults: '3' },
    ]) {
      await expect(tool.execute(input, ctx())).rejects.toMatchObject({ code: 'tool.invalid_input' })
    }
    expect(search).not.toHaveBeenCalled()
  })

  it('wraps search failures', async () => {
    const tool = createWebSearchTool({
      search: async () => {
        throw new Error('no key configured')
      },
    })
    await expect(tool.execute({ query: 'cairn' }, ctx())).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'no key configured',
    })
  })
})

describe('web tools permissions and approval summaries（M13-01）', () => {
  const fetchTool = createWebFetchTool({ fetch: vi.fn() })
  const searchTool = createWebSearchTool({ search: vi.fn() })
  const requestOf = (definition: ToolDefinition, input: unknown) => ({
    toolCallId: 'c1',
    definition,
    input,
    targets: {},
  })

  it('is denied in read-only and plan modes, asks by default and allows in auto mode', () => {
    const cases = [
      ['web_fetch', fetchTool, { url: 'https://example.com' }],
      ['web_search', searchTool, { query: 'cairn' }],
    ] as const
    for (const [name, definition, input] of cases) {
      expect(
        decidePermission(requestOf(definition, input), presetRules('read-only')),
        name,
      ).toMatchObject({ decision: 'deny' })
      expect(
        decidePermission(requestOf(definition, input), presetRules('auto'), {
          guards: [planModeGuard(() => true)],
        }),
        name,
      ).toMatchObject({ decision: 'deny' })
      expect(decidePermission(requestOf(definition, input), []), name).toMatchObject({
        decision: 'ask',
        reasonCode: PermissionReasonCode.CategoryDefault,
      })
      expect(
        decidePermission(requestOf(definition, input), presetRules('auto')).decision,
        name,
      ).toBe('allow')
    }
  })

  it('summarizes the URL and query for approval cards', async () => {
    expect(
      await fetchTool.describeForApproval?.({ url: ' https://example.com/a ' }, ctx()),
    ).toEqual({ summary: 'Fetch https://example.com/a' })
    expect(await fetchTool.describeForApproval?.({}, ctx())).toEqual({
      summary: 'Fetch a web page',
    })
    expect(await fetchTool.describeForApproval?.(null, ctx())).toEqual({
      summary: 'Fetch a web page',
    })
    expect(await searchTool.describeForApproval?.({ query: ' cairn agent ' }, ctx())).toEqual({
      summary: 'Search cairn agent',
    })
    expect(await searchTool.describeForApproval?.({ query: 42 }, ctx())).toEqual({
      summary: 'Search the web',
    })
  })
})
