import { describe, expect, it } from 'vitest'
import { BUILTIN_CODER } from '@cairn/core'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './services/event-service.js'
import { createStartupMemory } from './startup-memory.js'

describe('createStartupMemory', () => {
  it('wires memory service and gateway memory commands', () => {
    const storage = createMemoryStorage({ now: () => 1_000 })
    const events = createSessionEventService({ storage })
    const { memories, gatewayMemories } = createStartupMemory({
      storage,
      events,
      agents: { definition: () => BUILTIN_CODER },
      settings: {
        get: () =>
          ({
            memoryEmbeddingModel: undefined,
            providers: [],
            agentAutoMemory: false,
          }) as never,
      },
      credentials: { resolve: async () => undefined },
    })
    expect(memories.list({ scope: 'global' }).entries).toEqual([])
    expect(gatewayMemories.embeddingStatus().configured).toBe(false)
  })
})