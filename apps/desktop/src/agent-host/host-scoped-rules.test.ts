import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import {
  createScopedRulesTracker,
  extractMentionedPaths,
  wrapToolRegistryWithScopedRules,
} from './host-scoped-rules.js'

describe('host-scoped-rules', () => {
  describe('extractMentionedPaths', () => {
    it('extracts plain and quoted file mentions while ignoring artifacts and non-paths', () => {
      expect(extractMentionedPaths('')).toEqual([])
      expect(
        extractMentionedPaths(
          'check @src/a.ts and @"apps/my dir/b.tsx", ignore @artifacts/notes.md, @session1, and @@dup',
        ),
      ).toEqual(['src/a.ts', 'apps/my dir/b.tsx'])
    })
  })

  describe('createScopedRulesTracker', () => {
    it('resolves turn rules from @mentions and deduplicates already-injected rules on tool access', async () => {
      const request = vi.fn(async (_method: string, params: { paths: string[] }) => {
        if (params.paths.includes('packages/core/a.ts')) {
          return {
            text: '## packages/core/AGENTS.md\nCore rule',
            rules: [
              {
                relPath: 'packages/core/AGENTS.md',
                kind: 'directory' as const,
                origin: 'agents-md' as const,
                sha256: 'sha-1',
                body: 'Core rule',
                bytes: 9,
                truncated: false,
              },
            ],
            dropped: 0,
            totalBytes: 30,
            truncated: false,
          }
        }
        return { rules: [], dropped: 0, totalBytes: 0, truncated: false }
      })
      const onError = vi.fn()
      const tracker = createScopedRulesTracker({
        endpoint: { request } as never,
        onError,
        workspacePath: '/work',
      })

      // First turn with @mention resolves and records sha-1
      const turn1 = await tracker.resolveForTurn('edit @packages/core/a.ts')
      expect(turn1.text).toContain('Core rule')
      expect(turn1.snapshot?.files).toHaveLength(1)

      // Subsequent tool access to same rule sha-1 does NOT re-emit inline notice
      expect(await tracker.onPathAccessed('packages/core/a.ts')).toBeUndefined()
      expect(await tracker.onPathAccessed('@artifacts/temp.md')).toBeUndefined()
      expect(await tracker.onPathAccessed('   ')).toBeUndefined()

      // Reset (e.g., on rewind) clears injected state so next access re-emits notice
      tracker.reset()
      const notice = await tracker.onPathAccessed('packages/core/a.ts')
      expect(notice).toContain('<cairn-applicable-rules files="packages/core/AGENTS.md">')
      expect(notice).toContain('Core rule')
      expect(onError).not.toHaveBeenCalled()
    })

    it('silently ignores rpc.method_not_found and reports other errors', async () => {
      const request = vi
        .fn()
        .mockRejectedValueOnce(new RpcError('rpc.method_not_found'))
        .mockRejectedValueOnce(new Error('boom'))
      const onError = vi.fn()
      const tracker = createScopedRulesTracker({
        endpoint: { request } as never,
        onError,
      })

      expect(await tracker.resolveForTurn()).toEqual({})
      expect(onError).not.toHaveBeenCalled()

      expect(await tracker.onPathAccessed('src/x.ts')).toBeUndefined()
      expect(onError).toHaveBeenCalledTimes(1)
    })
  })

  describe('wrapToolRegistryWithScopedRules', () => {
    it('appends inline rules text part on path tools when enabled and delegates non-path tools', async () => {
      const base = createToolRegistry()
      base.register({
        name: 'read_file',
        description: 'read',
        category: 'read',
        source: { kind: 'builtin' },
        trust: 'builtin',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        execute: async (args) => ({
          content: [{ type: 'text', text: `content of ${(args as { path?: string }).path}` }],
        }),
      })
      base.register({
        name: 'list_dir',
        description: 'list',
        category: 'read',
        source: { kind: 'builtin' },
        trust: 'builtin',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ content: [{ type: 'text', text: 'dir' }] }),
      })

      let enabled = true
      const onPathAccessed = vi.fn(async (p: string) =>
        p === 'src/a.ts' ? '<cairn-applicable-rules>rule</cairn-applicable-rules>' : undefined,
      )
      const wrapped = wrapToolRegistryWithScopedRules(
        base,
        { resolveForTurn: vi.fn(), onPathAccessed, reset: vi.fn() },
        () => enabled,
      )
      wrapped.register({
        name: 'extra_tool',
        description: 'extra',
        category: 'read',
        source: { kind: 'builtin' },
        trust: 'builtin',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ content: [] }),
      })

      expect(wrapped.list()).toHaveLength(3)
      expect(wrapped.specs()).toHaveLength(3)
      expect(wrapped.validate('read_file', { path: 'src/a.ts' }).ok).toBe(true)
      expect(wrapped.get('list_dir')).toBe(base.get('list_dir'))
      expect(wrapped.get('missing')).toBeUndefined()

      const tool = wrapped.get('read_file')!
      const ctx = {} as never

      const r1 = await tool.execute({ path: 'src/a.ts' }, ctx)
      expect(r1.content).toEqual([
        { type: 'text', text: 'content of src/a.ts' },
        { type: 'text', text: '<cairn-applicable-rules>rule</cairn-applicable-rules>' },
      ])

      const r2 = await tool.execute({ path: 'src/other.ts' }, ctx)
      expect(r2.content).toEqual([{ type: 'text', text: 'content of src/other.ts' }])

      const r3 = await tool.execute({}, ctx)
      expect(r3.content).toEqual([{ type: 'text', text: 'content of undefined' }])

      enabled = false
      const r4 = await tool.execute({ path: 'src/a.ts' }, ctx)
      expect(r4.content).toEqual([{ type: 'text', text: 'content of src/a.ts' }])
    })
  })
})
