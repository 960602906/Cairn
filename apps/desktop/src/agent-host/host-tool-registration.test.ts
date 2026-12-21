import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry } from '@cairn/core'
import { registerRootTools } from './host-tool-registration.js'

describe('registerRootTools', () => {
  it('registers hook admin tools only for interactive runs', () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => ({
      hooks: [],
      skipped: [],
      projectHooksLoaded: false,
    }))
    const endpoint = { request } as never
    registerRootTools({
      registry,
      endpoint,
      getRunId: () => 'r1',
      getAgentDefinition: () => undefined,
      getActivePlan: () => undefined,
      setActivePlan: () => undefined,
      taskLists: {
        all: [],
        create: () => [],
        revise: () => [],
        update: () => undefined,
      } as never,
      createId: () => 'id1',
      hasBuiltinTools: true,
      interactive: true,
      effectiveSandboxPolicy: undefined,
      sandboxExecutionInfo: undefined,
      skillCatalog: [],
    })
    expect(registry.list().map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['list_hooks', 'create_hook', 'update_hook', 'delete_hook']),
    )

    const unattended = createToolRegistry()
    registerRootTools({
      registry: unattended,
      endpoint,
      getRunId: () => 'r1',
      getAgentDefinition: () => undefined,
      getActivePlan: () => undefined,
      setActivePlan: () => undefined,
      taskLists: {
        all: [],
        create: () => [],
        revise: () => [],
        update: () => undefined,
      } as never,
      createId: () => 'id1',
      hasBuiltinTools: true,
      interactive: false,
      effectiveSandboxPolicy: undefined,
      sandboxExecutionInfo: undefined,
      skillCatalog: [],
    })
    expect(unattended.list().map((tool) => tool.name)).not.toContain('list_hooks')
  })
})
