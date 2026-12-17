import { describe, expect, it, vi } from 'vitest'
import type { MemoryEntry, ModelRef, ProviderConfig } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createMemoryService } from './memory-service.js'
import {
  cosineSimilarity,
  createEmbedderForProvider,
  createGatewayMemoryCommands,
  createGeminiEmbedder,
  createInMemoryVectorStore,
  createMemoryEmbeddingRuntime,
  createMemoryIndexer,
  createOpenAICompatibleEmbedder,
  createSqliteVectorStore,
  executeHybridRecall,
  fuseMemoryRankings,
  matchesMemoryScope,
  recallHybridWithEmbedding,
  searchMemoryEmbeddings,
  type MemoryEmbeddingBridge,
  type TextEmbedder,
} from './memory-embedding.js'

function memoryEntry(memoryId: string, overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    memoryId,
    scope: 'global',
    content: memoryId,
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function semanticEmbedder(): TextEmbedder {
  // 模拟语义空间：[API风格, 数据库迁移, 测试规范]
  const encode = (text: string): number[] => {
    const api = /snake_case|API|返回字段|接口/i.test(text) ? 1 : 0
    const db = /SQLite|迁移|schema/i.test(text) ? 1 : 0
    const test = /vitest|覆盖率|单测/i.test(text) ? 1 : 0
    return [api, db, test]
  }
  return {
    embed: async (text) => encode(text),
  }
}

describe('memory-embedding (ADR-0062 optional path)', () => {
  it('computes cosine similarity and handles edge cases', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0)
    expect(cosineSimilarity([], [])).toBe(0)
    expect(cosineSimilarity([1, 2], [1])).toBe(0)
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0)
  })

  it('recalls semantically related memories missed by FTS5 while preserving scope isolation', async () => {
    const storage = createMemoryStorage()
    const p1 = storage.projects.create({ projectId: 'p1', name: 'p1', path: '/work/p1' })
    const p2 = storage.projects.create({ projectId: 'p2', name: 'p2', path: '/work/p2' })
    const s1 = storage.sessions.create({
      sessionId: 's1',
      projectId: p1.projectId,
      workspacePath: p1.path,
      title: 's1',
    })
    const s2 = storage.sessions.create({
      sessionId: 's2',
      projectId: p2.projectId,
      workspacePath: p2.path,
      title: 's2',
    })

    const svc = createMemoryService({
      storage,
      events: { publish: vi.fn() },
      definition: () =>
        ({
          memory: { scopes: ['session', 'project', 'global'], write: 'propose' },
        }) as never,
      autoWriteEnabled: () => true,
      embedding: {
        embedder: semanticEmbedder(),
        store: createInMemoryVectorStore(),
        minSimilarity: 0.5,
      },
    })

    // 同一项目记忆：内容与查询无共享词，仅语义相关
    const target = svc.create({
      scope: 'project',
      projectId: p1.projectId,
      content: '后端接口统一使用 snake_case',
      importance: 0.8,
    })
    // 另一个项目的同类记忆：不得跨项目泄漏
    svc.create({
      scope: 'project',
      projectId: p2.projectId,
      content: 'API 返回字段统一 camelCase',
      importance: 0.9,
    })
    // 会话 s2 的私有记忆：不得跨会话泄漏
    svc.create({
      scope: 'session',
      sessionId: s2.sessionId,
      content: 'API 返回字段临时调试',
      importance: 0.9,
    })

    const query = '返回字段命名风格是什么'
    const ftsOnly = svc.recall({
      sessionId: s1.sessionId,
      agent: { id: 'coder', version: 1 },
      query,
      limit: 5,
    })
    expect(ftsOnly.entries).toHaveLength(0)

    const hybrid = await svc.recallHybrid({
      sessionId: s1.sessionId,
      agent: { id: 'coder', version: 1 },
      query,
      limit: 5,
    })
    expect(hybrid.entries.map((e) => e.memoryId)).toEqual([target.entry.memoryId])
  })

  it('falls back to FTS5 when embedder fails or returns undefined', async () => {
    const storage = createMemoryStorage()
    const p1 = storage.projects.create({ projectId: 'p1', name: 'p1', path: '/work/p1' })
    const s1 = storage.sessions.create({
      sessionId: 's1',
      projectId: p1.projectId,
      workspacePath: p1.path,
      title: 's1',
    })

    const svc = createMemoryService({
      storage,
      events: { publish: vi.fn() },
      definition: () =>
        ({
          memory: { scopes: ['project'], write: 'propose' },
        }) as never,
      autoWriteEnabled: () => true,
      embedding: {
        embedder: { embed: async () => undefined },
        store: createInMemoryVectorStore(),
      },
    })

    const created = svc.create({
      scope: 'project',
      projectId: p1.projectId,
      content: 'vitest coverage threshold is 95 percent',
      importance: 0.8,
    })

    const res = await svc.recallHybrid({
      sessionId: s1.sessionId,
      agent: { id: 'coder', version: 1 },
      query: 'vitest',
      limit: 5,
    })
    expect(res.entries.map((e) => e.memoryId)).toEqual([created.entry.memoryId])
  })

  it('calls OpenAI-compatible /embeddings endpoint and handles errors safely', async () => {
    const fetchOk = vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: [{ embedding: [0.1, 0.2, 0.3] }] }),
    }))
    const embedder = createOpenAICompatibleEmbedder({
      baseUrl: 'https://api.example.com/v1/',
      apiKey: 'sk-test',
      model: 'text-embedding-3-small',
      fetchFn: fetchOk as unknown as typeof fetch,
    })
    expect(await embedder.embed('hello')).toEqual([0.1, 0.2, 0.3])
    expect(fetchOk).toHaveBeenCalledWith(
      'https://api.example.com/v1/embeddings',
      expect.objectContaining({ method: 'POST' }),
    )

    const fetchFail = vi.fn(async () => ({ ok: false }))
    const broken = createOpenAICompatibleEmbedder({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'text-embedding-3-small',
      fetchFn: fetchFail as unknown as typeof fetch,
    })
    expect(await broken.embed('hello')).toBeUndefined()
  })

  it('fuses FTS and vector rankings with pin boost and filters inactive scopes', () => {
    const base = {
      sessionId: undefined,
      projectId: 'p1',
      content: 'a',
      importance: 0.5,
      useCount: 0,
      source: 'user' as const,
      createdAt: 1,
      updatedAt: 1,
    }
    const e1 = {
      ...base,
      memoryId: 'm1',
      scope: 'project' as const,
      status: 'active' as const,
      pinned: false,
    }
    const e2 = {
      ...base,
      memoryId: 'm2',
      scope: 'global' as const,
      status: 'active' as const,
      pinned: true,
    }
    const inactive = {
      ...base,
      memoryId: 'm3',
      scope: 'global' as const,
      status: 'proposed' as const,
      pinned: false,
    }

    expect(matchesMemoryScope(inactive, { sessionId: 's1', scopes: ['global'] })).toBe(false)
    expect(matchesMemoryScope(e2, { sessionId: 's1', scopes: ['global'] })).toBe(true)

    const fused = fuseMemoryRankings(
      [e1],
      [
        { entry: e2, score: 0.9 },
        { entry: e1, score: 0.7 },
      ],
      5,
    )
    expect(fused.map((e) => e.memoryId)).toEqual(['m1', 'm2'])
  })

  it('covers vector store delete, cosine edge cases, embedder timeout/throw, and empty vector fallback', async () => {
    const store = createInMemoryVectorStore()
    store.set({ memoryId: 'x', vector: [1, 0] })
    expect(store.get('x')?.vector).toEqual([1, 0])
    store.delete('x')
    expect(store.get('x')).toBeUndefined()

    expect(cosineSimilarity([], [])).toBe(0)
    expect(cosineSimilarity([1], [1, 2])).toBe(0)
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0)

    const base = {
      sessionId: 's1',
      projectId: 'p1',
      content: 'hello',
      importance: 0.5,
      useCount: 0,
      source: 'user' as const,
      createdAt: 1,
      updatedAt: 1,
      status: 'active' as const,
      pinned: true,
    }
    const sEntry = { ...base, memoryId: 'ms', scope: 'session' as const }
    const pEntry = { ...base, memoryId: 'mp', scope: 'project' as const, importance: 0.9 }
    expect(matchesMemoryScope(sEntry, { sessionId: 's1', scopes: ['global'] })).toBe(false)
    expect(matchesMemoryScope(sEntry, { sessionId: 's1', scopes: ['session'] })).toBe(true)

    const invalidPayload = createOpenAICompatibleEmbedder({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk',
      model: 'm',
      fetchFn: vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: [{ embedding: ['bad'] }] }),
      })) as unknown as typeof fetch,
    })
    expect(await invalidPayload.embed('q')).toBeUndefined()

    const throwing = createOpenAICompatibleEmbedder({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk',
      model: 'm',
      timeoutMs: 5,
      fetchFn: vi.fn(async (_url, init) => {
        await new Promise((r) => setTimeout(r, 15))
        if (init?.signal?.aborted) throw new Error('aborted')
        return { ok: true, json: async () => ({ data: [] }) }
      }) as unknown as typeof fetch,
    })
    expect(await throwing.embed('q')).toBeUndefined()

    const emptyQueryBridge = {
      embedder: { embed: vi.fn(async () => []) },
      store: createInMemoryVectorStore(),
    }
    expect(
      await searchMemoryEmbeddings({
        bridge: emptyQueryBridge,
        query: 'q',
        candidates: [sEntry],
        sessionId: 's1',
        scopes: ['session'],
        limit: 5,
      }),
    ).toEqual([])

    const cachedStore = createInMemoryVectorStore()
    cachedStore.set({ memoryId: 'ms', vector: [1, 0] })
    const partialBridge = {
      embedder: {
        embed: vi.fn(async (text: string) => (text === 'q' ? [1, 0] : undefined)),
      },
      store: cachedStore,
      minSimilarity: 0.5,
    }
    const hits = await searchMemoryEmbeddings({
      bridge: partialBridge,
      query: 'q',
      candidates: [sEntry, pEntry],
      sessionId: 's1',
      projectId: 'p1',
      scopes: ['session', 'project'],
      limit: 5,
    })
    expect(hits.map((h) => h.entry.memoryId)).toEqual(['ms'])

    const fallback = await recallHybridWithEmbedding({
      bridge: emptyQueryBridge,
      ftsEntries: [sEntry],
      allActive: [sEntry],
      query: 'q',
      sessionId: 's1',
      scopes: ['session'],
      limit: 5,
    })
    expect(fallback).toEqual([sEntry])

    const tie = fuseMemoryRankings([sEntry, pEntry], [], 2)
    expect(tie.map((e) => e.memoryId)).toEqual(['ms', 'mp'])

    const lowSimStore = createInMemoryVectorStore()
    lowSimStore.set({ memoryId: 'ms', vector: [0, 1] })
    expect(
      await searchMemoryEmbeddings({
        bridge: {
          embedder: { embed: vi.fn(async () => [1, 0]) },
          store: lowSimStore,
          minSimilarity: 0.8,
        },
        query: 'q',
        candidates: [sEntry],
        sessionId: 's1',
        scopes: ['session'],
        limit: 5,
      }),
    ).toEqual([])

    expect(
      await recallHybridWithEmbedding({
        bridge: undefined,
        ftsEntries: [sEntry],
        allActive: [sEntry],
        query: 'q',
        sessionId: 's1',
        scopes: ['session'],
        limit: 5,
      }),
    ).toEqual([sEntry])

    expect(
      await executeHybridRecall({
        bridge: undefined,
        ftsRecall: () => ({ entries: [sEntry] }),
        allActive: () => [sEntry],
        touchUsage: vi.fn(),
        sessionId: 's1',
        scopes: ['session'],
        query: 'q',
      }),
    ).toEqual({ entries: [sEntry] })

    const touch = vi.fn()
    expect(
      await executeHybridRecall({
        bridge: {
          embedder: { embed: vi.fn(async () => [1, 0]) },
          store: cachedStore,
        },
        ftsRecall: () => ({ entries: [] }),
        allActive: () => [sEntry],
        touchUsage: touch,
        sessionId: 's1',
        scopes: ['session'],
        query: 'q',
      }),
    ).toEqual({ entries: [sEntry] })
    expect(touch).toHaveBeenCalledWith(['ms'])
  })

  it('supports Gemini embedder, provider factory, and SQLite vector persistence with model isolation', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ embedding: { values: [0.4, 0.5, 0.6] } }),
    }))
    const gemini = createGeminiEmbedder({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'g-key',
      model: 'models/text-embedding-004',
      fetchFn: fetchMock as unknown as typeof fetch,
    })
    expect(await gemini.embed('hello')).toEqual([0.4, 0.5, 0.6])
    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'x-goog-api-key': 'g-key' }),
      }),
    )

    expect(
      createEmbedderForProvider({
        kind: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'k',
        model: 'claude',
      }),
    ).toBeUndefined()
    expect(
      createEmbedderForProvider({
        kind: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'k',
        model: 'text-embedding-3-small',
      }),
    ).toBeDefined()
    expect(
      createEmbedderForProvider({
        kind: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'k',
        model: 'text-embedding-004',
      }),
    ).toBeDefined()

    const storage = createMemoryStorage()
    const entry = storage.memories.create({
      memoryId: 'm-vec',
      scope: 'global',
      content: 'Use pnpm test',
      source: 'user',
    })
    const storeA = createSqliteVectorStore(storage.memories, 'p1:model-a')
    const storeB = createSqliteVectorStore(storage.memories, 'p1:model-b')

    storeA.set({ memoryId: entry.memoryId, vector: [1, 0, 0] })
    expect(storeA.get(entry.memoryId)).toEqual({ memoryId: entry.memoryId, vector: [1, 0, 0] })
    // Different modelKey must not read incompatible vectors from model-a.
    expect(storeB.get(entry.memoryId)).toBeUndefined()
    expect(storage.memories.countVectors('p1:model-a')).toEqual({ indexed: 1, total: 1 })
    expect(storage.memories.countVectors('p1:model-b')).toEqual({ indexed: 0, total: 1 })
    expect(storage.memories.listUnindexedMemoryIds('p1:model-b')).toEqual([entry.memoryId])
  })

  it('indexes active memories asynchronously on create/update and backfills missing vectors', async () => {
    const storage = createMemoryStorage()
    const embed = vi.fn(async (text: string) => (text.includes('vitest') ? [1, 0] : [0, 1]))
    const svc = createMemoryService({
      storage,
      events: { publish: vi.fn() },
      definition: () => undefined,
      autoWriteEnabled: () => false,
      embedding: () => ({
        embedder: { embed },
        store: createSqliteVectorStore(storage.memories, 'p1:emb'),
      }),
      embeddingModelKey: () => 'p1:emb',
    })

    const { entry } = svc.create({ scope: 'global', content: 'Prefer vitest for unit tests' })
    await vi.waitFor(() => {
      expect(storage.memories.getVector(entry.memoryId)?.vector).toEqual([1, 0])
    })

    svc.update({ memoryId: entry.memoryId, content: 'Prefer playwright for e2e' })
    await vi.waitFor(() => {
      expect(storage.memories.getVector(entry.memoryId)?.vector).toEqual([0, 1])
    })

    // Seed an unindexed active memory directly in storage and verify backfill.
    const unindexed = storage.memories.create({
      memoryId: 'm-backfill',
      scope: 'global',
      content: 'Run vitest before commit',
      source: 'user',
    })
    expect(svc.embeddingStatus()).toEqual({ indexed: 1, total: 2 })
    expect(await svc.backfillEmbeddings(10)).toBe(1)
    expect(storage.memories.getVector(unindexed.memoryId)?.vector).toEqual([1, 0])
    expect(svc.embeddingStatus()).toEqual({ indexed: 2, total: 2 })
  })

  it('handles embedder HTTP, payload, timeout and on-demand vector branches', async () => {
    const captureAuth = (auth: string, body: () => unknown) =>
      vi.fn(async (_url: string, init?: RequestInit) => {
        expect((init?.headers as Record<string, string>).authorization).toBe(auth)
        return { ok: true, json: async () => body() }
      }) as unknown as typeof fetch

    expect(
      await createOpenAICompatibleEmbedder({
        baseUrl: 'https://api.example.com/v1',
        apiKey: async () => undefined,
        model: 'm',
        fetchFn: captureAuth('Bearer ', () => ({ data: [{ embedding: [1, 2] }] })),
      }).embed('q'),
    ).toEqual([1, 2])

    expect(
      await createOpenAICompatibleEmbedder({
        baseUrl: 'https://api.example.com/v1',
        apiKey: async () => 'sk-fn',
        model: 'm',
        fetchFn: captureAuth('Bearer sk-fn', () => ({})),
      }).embed('q'),
    ).toBeUndefined()

    expect(
      await createOpenAICompatibleEmbedder({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'k',
        model: 'm',
        fetchFn: captureAuth('Bearer k', () => ({ data: [] })),
      }).embed('q'),
    ).toBeUndefined()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: [{ embedding: [3, 4] }] }),
      })),
    )
    try {
      expect(
        await createOpenAICompatibleEmbedder({
          baseUrl: 'https://api.example.com/v1/',
          apiKey: 'k',
          model: 'm',
        }).embed('q'),
      ).toEqual([3, 4])
    } finally {
      vi.unstubAllGlobals()
    }

    const geminiCases = [
      async () => ({ ok: false }),
      async () => ({ ok: true, json: async () => ({}) }),
      async () => ({ ok: true, json: async () => ({ embedding: { values: [] } }) }),
      async () => ({ ok: true, json: async () => ({ embedding: { values: 'bad' } }) }),
      async () => ({ ok: true, json: async () => ({ embedding: { values: ['bad'] } }) }),
      async () => {
        throw new Error('network')
      },
    ]
    for (const fetchCase of geminiCases) {
      expect(
        await createGeminiEmbedder({
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/',
          apiKey: 'k',
          model: 'models/text-embedding-004',
          fetchFn: fetchCase as unknown as typeof fetch,
        }).embed('q'),
      ).toBeUndefined()
    }

    const store = createInMemoryVectorStore()
    const embed = vi.fn(async (text: string) => {
      if (text === 'q' || text === 'a') return [1, 0]
      return [0.6, 0.8]
    })
    const hits = await searchMemoryEmbeddings({
      bridge: { embedder: { embed }, store, minSimilarity: 0.5 },
      query: 'q',
      candidates: [memoryEntry('a'), memoryEntry('b')],
      sessionId: 's1',
      scopes: ['global'],
      limit: 5,
    })
    expect(hits.map((hit) => hit.entry.memoryId)).toEqual(['a', 'b'])
    expect(store.get('a')?.vector).toEqual([1, 0])
    expect(store.get('b')?.vector).toEqual([0.6, 0.8])

    const low = memoryEntry('low', { importance: 0.4 })
    const high = memoryEntry('high', { importance: 0.9 })
    expect(
      fuseMemoryRankings([low], [{ entry: high, score: 0 }], 5).map((entry) => entry.memoryId),
    ).toEqual(['high', 'low'])
  })

  it('assembles runtime bridge, tests embedding connections, and maps gateway commands', async () => {
    const storage = createMemoryStorage()
    const created = storage.memories.create({
      memoryId: 'm-runtime',
      scope: 'global',
      content: 'runtime',
      source: 'user',
    })
    const provider = (
      id: string,
      kind: ProviderConfig['kind'],
      baseUrl: string,
    ): ProviderConfig => ({ id, kind, displayName: id, baseUrl, models: [] })
    const providers = [
      provider('claude', 'anthropic', 'https://api.anthropic.com'),
      provider('openai', 'openai', 'https://api.example.com/v1'),
    ]
    let model: ModelRef | undefined
    let respond: () => Promise<unknown> = async () => ({
      ok: true,
      json: async () => ({ data: [{ embedding: [0.1, 0.2] }] }),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond()),
    )
    try {
      const runtime = createMemoryEmbeddingRuntime({
        getModel: () => model,
        getProviders: () => providers,
        resolveApiKey: async () => undefined,
        memories: storage.memories,
      })
      expect(runtime.embeddingModelKey()).toBeUndefined()
      expect(runtime.resolveBridge()).toBeUndefined()

      model = { providerId: 'openai', modelId: 'emb-a' }
      expect(runtime.embeddingModelKey()).toBe('openai:emb-a')
      model = { providerId: 'missing', modelId: 'emb' }
      expect(runtime.resolveBridge()).toBeUndefined()
      model = { providerId: 'claude', modelId: 'claude' }
      expect(runtime.resolveBridge()).toBeUndefined()
      model = { providerId: 'openai', modelId: 'emb-a' }
      const bridge = runtime.resolveBridge()
      expect(bridge).toBeDefined()
      expect(await bridge!.embedder.embed('hello')).toEqual([0.1, 0.2])
      bridge!.store.set({ memoryId: created.memoryId, vector: [0.1, 0.2] })
      expect(bridge!.store.get(created.memoryId)).toEqual({
        memoryId: created.memoryId,
        vector: [0.1, 0.2],
      })
      bridge!.store.delete(created.memoryId)
      expect(bridge!.store.get(created.memoryId)).toBeUndefined()

      expect(await runtime.testEmbedding({ providerId: 'missing', modelId: 'x' })).toEqual({
        ok: false,
        error: 'Provider not found',
      })
      expect(await runtime.testEmbedding({ providerId: 'claude', modelId: 'x' })).toEqual({
        ok: false,
        error: 'Provider does not support embeddings',
      })
      expect(await runtime.testEmbedding({ providerId: 'openai', modelId: 'emb-a' })).toEqual({
        ok: true,
        dims: 2,
      })
      respond = async () => ({ ok: false })
      expect(await runtime.testEmbedding({ providerId: 'openai', modelId: 'emb-a' })).toEqual({
        ok: false,
        error: 'Embedding request failed or returned empty vector',
      })
      respond = async () => ({ ok: true, json: async () => ({ data: [{ embedding: [] }] }) })
      expect(await runtime.testEmbedding({ providerId: 'openai', modelId: 'emb-a' })).toEqual({
        ok: false,
        error: 'Embedding request failed or returned empty vector',
      })

      const service = {
        respond: vi.fn(async () => ({})),
        list: vi.fn(async () => ({})),
        update: vi.fn(async () => ({})),
        create: vi.fn(async () => ({})),
        pin: vi.fn(async () => ({})),
        remove: vi.fn(async () => ({})),
        embeddingStatus: vi.fn(() => ({ indexed: 3, total: 4 })),
      }
      const testEmbedding = vi.fn(async () => ({ ok: true, dims: 2 }))
      const gateway = createGatewayMemoryCommands({
        memories: service as never,
        getModel: () => model,
        resolveBridge: () => bridge,
        testEmbedding,
      })
      const params = { memoryId: 'm-runtime' } as never
      await gateway.respond(params)
      await gateway.list({} as never)
      await gateway.update(params)
      await gateway.create({} as never)
      await gateway.pin(params)
      await gateway.remove(params)
      expect(service.respond).toHaveBeenCalledWith(params)
      expect(service.list).toHaveBeenCalled()
      expect(service.update).toHaveBeenCalledWith(params)
      expect(service.create).toHaveBeenCalled()
      expect(service.pin).toHaveBeenCalledWith(params)
      expect(service.remove).toHaveBeenCalledWith(params)
      expect(gateway.embeddingStatus!({} as never)).toEqual({
        configured: true,
        model,
        indexed: 3,
        total: 4,
      })
      expect(await gateway.testEmbedding!({ model } as never)).toEqual({ ok: true, dims: 2 })
      expect(testEmbedding).toHaveBeenCalledWith(model)

      const withoutModel = createGatewayMemoryCommands({
        memories: service as never,
        getModel: () => undefined,
        resolveBridge: () => bridge,
        testEmbedding,
      })
      expect(withoutModel.embeddingStatus!({} as never)).toEqual({
        configured: false,
        indexed: 3,
        total: 4,
      })
      const withoutBridge = createGatewayMemoryCommands({
        memories: service as never,
        getModel: () => model,
        resolveBridge: () => undefined,
        testEmbedding,
      })
      expect(withoutBridge.embeddingStatus!({} as never)).toEqual({
        configured: false,
        model,
        indexed: 3,
        total: 4,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('covers indexer bridge/model absence, inactive entries, embed failures, and status without model', async () => {
    const entries: Record<string, MemoryEntry> = {
      active: memoryEntry('active', { content: 'ok' }),
      inactive: memoryEntry('inactive', { status: 'proposed' }),
      superseded: memoryEntry('superseded', { supersededBy: 'active' }),
      throws: memoryEntry('throws', { content: 'throw' }),
      empty: memoryEntry('empty', { content: 'empty' }),
    }
    const listAll = vi.fn(() => [entries.active!, entries.inactive!])
    const embed = vi.fn(async (text: string) => {
      if (text === 'throw') throw new Error('embed failed')
      if (text === 'empty' || text === 'skip') return []
      return [1, 0]
    })
    const store = createInMemoryVectorStore()
    const bridge: MemoryEmbeddingBridge = { embedder: { embed }, store }
    const countVectors = vi.fn(() => ({ indexed: 1, total: 2 }))

    const noBridge = createMemoryIndexer({
      memories: { get: vi.fn(), listAll, countVectors, listUnindexedMemoryIds: vi.fn() } as never,
      resolveBridge: () => undefined,
      embeddingModelKey: () => 'm',
    })
    noBridge.scheduleIndex('active', 'ok')
    expect(await noBridge.backfillEmbeddings()).toBe(0)
    expect(noBridge.embeddingStatus()).toEqual({ indexed: 1, total: 2 })

    const noModelKey = createMemoryIndexer({
      memories: { get: vi.fn(), listAll, countVectors, listUnindexedMemoryIds: vi.fn() } as never,
      resolveBridge: () => bridge,
      embeddingModelKey: () => undefined,
    })
    expect(await noModelKey.backfillEmbeddings()).toBe(0)
    expect(noModelKey.embeddingStatus()).toEqual({ indexed: 0, total: 2 })

    const memories = {
      get: vi.fn((id: string) => entries[id]),
      listAll,
      countVectors,
      listUnindexedMemoryIds: vi.fn(() => [
        'missing',
        'inactive',
        'superseded',
        'throws',
        'empty',
        'active',
      ]),
    }
    const indexer = createMemoryIndexer({
      memories: memories as never,
      resolveBridge: () => bridge,
      embeddingModelKey: () => 'm',
    })
    expect(await indexer.backfillEmbeddings(10)).toBe(1)
    expect(store.get('active')?.vector).toEqual([1, 0])
    expect(indexer.embeddingStatus()).toEqual({ indexed: 1, total: 2 })

    indexer.scheduleIndex('missing', 'ok')
    indexer.scheduleIndex('inactive', 'ok')
    indexer.scheduleIndex('superseded', 'ok')
    indexer.scheduleIndex('throws', 'throw')
    indexer.scheduleIndex('empty', 'empty')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.get('missing')).toBeUndefined()
    expect(store.get('inactive')).toBeUndefined()
    expect(store.get('superseded')).toBeUndefined()
  })
})
