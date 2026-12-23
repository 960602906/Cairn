import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_CODER } from '@cairn/core'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './services/event-service.js'
import { createStartupMemory } from './startup-memory.js'

describe('createStartupMemory', () => {
  it('wires memory service and gateway memory commands', async () => {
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
      credentials: { kind: 'local-key', resolve: async () => undefined },
    })
    expect(memories.list({ scope: 'global' }).entries).toEqual([])
    expect((await gatewayMemories.embeddingStatus!({})).configured).toBe(false)
  })

  it('reads settings and credentials when building the embedding runtime', async () => {
    const resolve = vi.fn(async () => ({ apiKey: 'secret' }))
    const model = { providerId: 'openai', modelId: 'text-embedding-3-small' }
    const get = vi.fn(
      () =>
        ({
          memoryEmbeddingModel: model,
          providers: [{ id: 'openai', kind: 'openai', baseUrl: 'https://api.openai.com/v1' }],
          agentAutoMemory: true,
        }) as never,
    )
    const storage = createMemoryStorage({ now: () => 1_000 })
    const events = createSessionEventService({ storage })
    const { memories, gatewayMemories } = createStartupMemory({
      storage,
      events,
      agents: { definition: () => BUILTIN_CODER },
      settings: { get },
      credentials: { resolve } as never,
    })
    expect(memories.list({ scope: 'global' }).entries).toEqual([])
    const status = await gatewayMemories.embeddingStatus!({})
    expect(get).toHaveBeenCalled()
    expect(status.configured).toBe(true)
    expect(status.model).toEqual(model)
    await gatewayMemories.testEmbedding!({ model })
    expect(resolve).toHaveBeenCalledWith('openai')
  })
})
