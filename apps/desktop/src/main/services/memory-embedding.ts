/**
 * 记忆嵌入检索（ADR-0062 §3 可选路径）：
 * - 向量仅在本地计算与存储，严格遵循 ADR-0019 三层范围隔离；
 * - 与 SQLite FTS5 结果通过 RRF（Reciprocal Rank Fusion）融合排序；
 * - 未配置嵌入器或嵌入请求失败时静默退回 FTS5，不阻塞主流程。
 */
import type {
  MemoryEntry,
  MemoryScope,
  ModelRef,
  ProviderConfig,
  ProviderKind,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { MemoryService } from './memory-service.js'
import type { MemoryCommands } from './renderer-gateway-commands.js'

export interface MemoryVectorRecord {
  readonly memoryId: string
  readonly vector: readonly number[]
}

export interface MemoryVectorStore {
  get(memoryId: string): MemoryVectorRecord | undefined
  set(record: MemoryVectorRecord): void
  delete(memoryId: string): void
}

export interface TextEmbedder {
  embed(text: string): Promise<readonly number[] | undefined>
}

export interface MemoryEmbeddingBridge {
  readonly embedder: TextEmbedder
  readonly store: MemoryVectorStore
  readonly minSimilarity?: number
}

export function createSqliteVectorStore(
  memories: Pick<Storage['memories'], 'getVector' | 'upsertVector' | 'deleteVector'>,
  modelKey: string,
): MemoryVectorStore {
  return {
    get(memoryId) {
      const record = memories.getVector(memoryId)
      if (!record || record.model !== modelKey) return undefined
      return { memoryId: record.memoryId, vector: record.vector }
    },
    set(record) {
      memories.upsertVector({
        memoryId: record.memoryId,
        model: modelKey,
        dims: record.vector.length,
        vector: record.vector,
      })
    },
    delete(memoryId) {
      memories.deleteVector(memoryId)
    },
  }
}
export function createInMemoryVectorStore(): MemoryVectorStore {
  const map = new Map<string, MemoryVectorRecord>()
  return {
    get: (id) => map.get(id),
    set: (record) => {
      map.set(record.memoryId, record)
    },
    delete: (id) => {
      map.delete(id)
    },
  }
}

export function createGeminiEmbedder(options: {
  readonly baseUrl: string
  readonly apiKey: EmbeddingApiKey
  readonly model: string
  readonly timeoutMs?: number
  readonly fetchFn?: typeof fetch
}): TextEmbedder {
  const fetchFn = options.fetchFn ?? fetch
  const modelName = options.model.replace(/^models\//, '')
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(modelName)}:embedContent`
  const timeoutMs = options.timeoutMs ?? 8_000

  return {
    async embed(text: string): Promise<readonly number[] | undefined> {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const key = await resolveApiKey(options.apiKey)
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': key,
          },
          body: JSON.stringify({ content: { parts: [{ text }] } }),
          signal: controller.signal,
        })
        if (!res.ok) return undefined
        const json = (await res.json()) as { embedding?: { values?: unknown } }
        const vec = json.embedding?.values
        if (!Array.isArray(vec) || vec.length === 0 || vec.some((v) => typeof v !== 'number')) {
          return undefined
        }
        return vec as number[]
      } catch {
        return undefined
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export function createEmbedderForProvider(options: {
  readonly kind: ProviderKind
  readonly baseUrl: string
  readonly apiKey: EmbeddingApiKey
  readonly model: string
  readonly timeoutMs?: number
  readonly fetchFn?: typeof fetch
}): TextEmbedder | undefined {
  if (options.kind === 'openai') return createOpenAICompatibleEmbedder(options)
  if (options.kind === 'gemini') return createGeminiEmbedder(options)
  return undefined
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    normA += x * x
    normB += y * y
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom === 0 ? 0 : dot / denom
}

export function matchesMemoryScope(
  entry: MemoryEntry,
  filter: {
    readonly sessionId: string
    readonly projectId?: string | undefined
    readonly scopes: readonly MemoryScope[]
  },
): boolean {
  if (entry.status !== 'active') return false
  if (!filter.scopes.includes(entry.scope)) return false
  if (entry.scope === 'session') return entry.sessionId === filter.sessionId
  if (entry.scope === 'project') {
    return filter.projectId !== undefined && entry.projectId === filter.projectId
  }
  return true
}

/** RRF 融合排序：结合 FTS5 词法命中与本地向量语义相似度，保留 pin 加权。 */
export function fuseMemoryRankings(
  ftsEntries: readonly MemoryEntry[],
  vectorHits: readonly { readonly entry: MemoryEntry; readonly score: number }[],
  limit: number,
): MemoryEntry[] {
  const K = 60
  const scores = new Map<string, { entry: MemoryEntry; rrf: number }>()

  ftsEntries.forEach((entry, rank) => {
    const boost = entry.pinned ? 0.005 : 0
    scores.set(entry.memoryId, { entry, rrf: 1 / (K + rank + 1) + boost })
  })

  vectorHits.forEach(({ entry, score }, rank) => {
    const existing = scores.get(entry.memoryId)
    const vecScore = 1 / (K + rank + 1) + score * 0.01 + (entry.pinned ? 0.005 : 0)
    if (existing) {
      existing.rrf += vecScore
    } else {
      scores.set(entry.memoryId, { entry, rrf: vecScore })
    }
  })

  return [...scores.values()]
    .sort((a, b) => b.rrf - a.rrf || b.entry.importance - a.entry.importance)
    .slice(0, limit)
    .map((item) => item.entry)
}

export type EmbeddingApiKey = string | (() => Promise<string | undefined>)

async function resolveApiKey(apiKey: EmbeddingApiKey): Promise<string> {
  if (typeof apiKey === 'string') return apiKey
  return (await apiKey()) ?? ''
}

export function createOpenAICompatibleEmbedder(options: {
  readonly baseUrl: string
  readonly apiKey: EmbeddingApiKey
  readonly model: string
  readonly timeoutMs?: number
  readonly fetchFn?: typeof fetch
}): TextEmbedder {
  const fetchFn = options.fetchFn ?? fetch
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/embeddings`
  const timeoutMs = options.timeoutMs ?? 8_000

  return {
    async embed(text: string): Promise<readonly number[] | undefined> {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const key = await resolveApiKey(options.apiKey)
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({ model: options.model, input: text }),
          signal: controller.signal,
        })
        if (!res.ok) return undefined
        const json = (await res.json()) as { data?: readonly { embedding?: unknown }[] }
        const vec = json.data?.[0]?.embedding
        if (!Array.isArray(vec) || vec.some((v) => typeof v !== 'number')) return undefined
        return vec as number[]
      } catch {
        return undefined
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export async function searchMemoryEmbeddings(options: {
  readonly bridge: MemoryEmbeddingBridge
  readonly query: string
  readonly candidates: readonly MemoryEntry[]
  readonly sessionId: string
  readonly projectId?: string | undefined
  readonly scopes: readonly MemoryScope[]
  readonly limit: number
}): Promise<{ readonly entry: MemoryEntry; readonly score: number }[]> {
  const queryVec = await options.bridge.embedder.embed(options.query)
  if (!queryVec || queryVec.length === 0) return []
  const minSim = options.bridge.minSimilarity ?? 0.25
  const hits: { entry: MemoryEntry; score: number }[] = []

  for (const entry of options.candidates) {
    if (!matchesMemoryScope(entry, options)) continue
    let record = options.bridge.store.get(entry.memoryId)
    if (!record) {
      const vec = await options.bridge.embedder.embed(entry.content)
      if (!vec) continue
      record = { memoryId: entry.memoryId, vector: vec }
      options.bridge.store.set(record)
    }
    const score = cosineSimilarity(queryVec, record.vector)
    if (score >= minSim) hits.push({ entry, score })
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, options.limit)
}

export async function recallHybridWithEmbedding(options: {
  readonly bridge: MemoryEmbeddingBridge | undefined
  readonly ftsEntries: readonly MemoryEntry[]
  readonly allActive: readonly MemoryEntry[]
  readonly query: string
  readonly sessionId: string
  readonly projectId?: string | undefined
  readonly scopes: readonly MemoryScope[]
  readonly limit: number
}): Promise<MemoryEntry[]> {
  if (!options.bridge) return [...options.ftsEntries]
  const vectorHits = await searchMemoryEmbeddings({
    bridge: options.bridge,
    query: options.query,
    candidates: options.allActive,
    sessionId: options.sessionId,
    projectId: options.projectId,
    scopes: options.scopes,
    limit: options.limit,
  })
  if (vectorHits.length === 0) return [...options.ftsEntries]
  return fuseMemoryRankings(options.ftsEntries, vectorHits, options.limit)
}

export async function executeHybridRecall(deps: {
  readonly bridge: MemoryEmbeddingBridge | undefined
  readonly ftsRecall: () => { readonly entries: MemoryEntry[] }
  readonly allActive: () => readonly MemoryEntry[]
  readonly touchUsage: (ids: readonly string[]) => void
  readonly sessionId: string
  readonly projectId?: string | undefined
  readonly scopes: readonly MemoryScope[]
  readonly query: string
  readonly limit?: number | undefined
}): Promise<{ readonly entries: MemoryEntry[] }> {
  const { entries: ftsEntries } = deps.ftsRecall()
  if (!deps.bridge) return { entries: ftsEntries }
  const capped = Math.min(20, Math.max(1, deps.limit ?? 5))
  const entries = await recallHybridWithEmbedding({
    bridge: deps.bridge,
    ftsEntries,
    allActive: deps.allActive(),
    query: deps.query,
    sessionId: deps.sessionId,
    projectId: deps.projectId,
    scopes: deps.scopes,
    limit: capped,
  })
  deps.touchUsage(entries.map((e) => e.memoryId))
  return { entries }
}

/** 异步向量索引器：负责单条增量索引、批量补齐与状态统计。 */
export function createMemoryIndexer(deps: {
  readonly memories: Pick<
    Storage['memories'],
    'get' | 'listAll' | 'countVectors' | 'listUnindexedMemoryIds'
  >
  readonly resolveBridge: () => MemoryEmbeddingBridge | undefined
  readonly embeddingModelKey?: (() => string | undefined) | undefined
}) {
  const scheduleIndex = (memoryId: string, content: string): void => {
    const bridge = deps.resolveBridge()
    if (!bridge) return
    void bridge.embedder
      .embed(content)
      .then((vec) => {
        if (!vec || vec.length === 0) return
        const current = deps.memories.get(memoryId)
        if (!current || current.status !== 'active' || current.supersededBy !== undefined) return
        bridge.store.set({ memoryId, vector: vec })
      })
      .catch(() => {})
  }

  const backfillEmbeddings = async (limit = 20): Promise<number> => {
    const bridge = deps.resolveBridge()
    const modelKey = deps.embeddingModelKey?.()
    if (!bridge || !modelKey) return 0
    const ids = deps.memories.listUnindexedMemoryIds(modelKey, limit)
    let count = 0
    for (const memoryId of ids) {
      const entry = deps.memories.get(memoryId)
      if (!entry || entry.status !== 'active' || entry.supersededBy !== undefined) continue
      const vec = await bridge.embedder.embed(entry.content).catch(() => undefined)
      if (!vec || vec.length === 0) continue
      bridge.store.set({ memoryId, vector: vec })
      count += 1
    }
    return count
  }

  const embeddingStatus = (): { readonly indexed: number; readonly total: number } => {
    const modelKey = deps.embeddingModelKey?.()
    if (!modelKey) {
      const total = deps.memories.listAll({ status: 'active' }).length
      return { indexed: 0, total }
    }
    return deps.memories.countVectors(modelKey)
  }

  return { scheduleIndex, backfillEmbeddings, embeddingStatus }
}

/** 启动期装配嵌入桥接与连接测试（供 startup.ts 使用）。 */
export function createMemoryEmbeddingRuntime(deps: {
  readonly getModel: () => ModelRef | undefined
  readonly getProviders: () => readonly ProviderConfig[]
  readonly resolveApiKey: (providerId: string) => Promise<string | undefined>
  readonly memories: Pick<Storage['memories'], 'getVector' | 'upsertVector' | 'deleteVector'>
}) {
  const embeddingModelKey = (): string | undefined => {
    const ref = deps.getModel()
    return ref ? `${ref.providerId}:${ref.modelId}` : undefined
  }

  const resolveBridge = (): MemoryEmbeddingBridge | undefined => {
    const ref = deps.getModel()
    if (!ref) return undefined
    const provider = deps.getProviders().find((item) => item.id === ref.providerId)
    if (!provider) return undefined
    const embedder = createEmbedderForProvider({
      kind: provider.kind,
      baseUrl: provider.baseUrl,
      apiKey: () => deps.resolveApiKey(provider.id),
      model: ref.modelId,
    })
    if (!embedder) return undefined
    return {
      embedder,
      store: createSqliteVectorStore(deps.memories, `${ref.providerId}:${ref.modelId}`),
    }
  }

  const testEmbedding = async (
    model: ModelRef,
  ): Promise<{ readonly ok: boolean; readonly dims?: number; readonly error?: string }> => {
    const provider = deps.getProviders().find((item) => item.id === model.providerId)
    if (!provider) return { ok: false, error: 'Provider not found' }
    const apiKey = (await deps.resolveApiKey(provider.id)) ?? ''
    const embedder = createEmbedderForProvider({
      kind: provider.kind,
      baseUrl: provider.baseUrl,
      apiKey,
      model: model.modelId,
    })
    if (!embedder) return { ok: false, error: 'Provider does not support embeddings' }
    const vec = await embedder.embed('cairn memory embedding test')
    if (!vec || vec.length === 0) {
      return { ok: false, error: 'Embedding request failed or returned empty vector' }
    }
    return { ok: true, dims: vec.length }
  }

  return { embeddingModelKey, resolveBridge, testEmbedding }
}

/** 构造渲染进程网关使用的记忆命令映射。 */
export function createGatewayMemoryCommands(deps: {
  readonly memories: MemoryService
  readonly getModel: () => ModelRef | undefined
  readonly resolveBridge: () => MemoryEmbeddingBridge | undefined
  readonly testEmbedding: (
    model: ModelRef,
  ) => Promise<{ readonly ok: boolean; readonly dims?: number; readonly error?: string }>
}): MemoryCommands {
  return {
    respond: (params) => deps.memories.respond(params),
    list: (params) => deps.memories.list(params),
    update: (params) => deps.memories.update(params),
    create: (params) => deps.memories.create(params),
    pin: (params) => deps.memories.pin(params),
    remove: (params) => deps.memories.remove(params),
    embeddingStatus: () => {
      const model = deps.getModel()
      return {
        configured: Boolean(model && deps.resolveBridge()),
        ...(model ? { model } : {}),
        ...deps.memories.embeddingStatus(),
      }
    },
    testEmbedding: ({ model }) => deps.testEmbedding(model),
  }
}
