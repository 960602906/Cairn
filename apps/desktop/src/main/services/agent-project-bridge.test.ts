import { describe, expect, it } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { createAgentProjectBridge } from './agent-project-bridge.js'

const trust = (trusted: boolean) =>
  ({
    isTrusted: () => trusted,
    configStatus: () => ({}),
  }) as never

describe('agent-project-bridge（M13-05）', () => {
  it('handles non-project ids and empty entry queries', () => {
    const storage = createMemoryStorage({ now: () => 1_000 })
    const bridge = createAgentProjectBridge({
      storage,
      workspaceTrust: trust(true),
      now: () => 1_000,
      isBuiltin: (agentId) => agentId === 'builtin.coder',
    })
    expect(bridge.meta('user.custom')).toEqual({})
    expect(bridge.meta('project:p1:missing')).toEqual({
      projectId: 'p1',
      filePath: '.cairn/agents/missing.md',
      shadowed: false,
    })
    expect(bridge.entriesFor({})).toEqual([])
    expect(bridge.readonlyAgent('builtin.coder')).toBe(true)
    expect(bridge.readonlyAgent('user.custom')).toBe(false)
    bridge.ensure('user.custom')
    bridge.ensure('project:p1')
    expect(storage.agents.get('project:p1')).toBeUndefined()
    storage.agents.create({ agentId: 'project:p1:existing', source: 'project' })
    bridge.ensure('project:p1:existing')
    expect(storage.agents.versions('project:p1:existing')).toEqual([])
  })
})
