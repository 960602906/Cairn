/**
 * 主进程记忆子系统装配（记忆服务 + 嵌入向量运行时 + 网关命令）。
 */
import type { CredentialProvider } from '@cairn/core'
import type { Storage } from '@cairn/storage'
import type { AgentService } from './services/agent-service.js'
import type { SessionEventService } from './services/event-service.js'
import {
  createGatewayMemoryCommands,
  createMemoryEmbeddingRuntime,
} from './services/memory-embedding.js'
import { createMemoryService } from './services/memory-service.js'
import type { SettingsService } from './services/settings-service.js'

export function createStartupMemory(deps: {
  readonly storage: Storage
  readonly events: SessionEventService
  readonly agents: Pick<AgentService, 'definition'>
  readonly settings: Pick<SettingsService, 'get'>
  readonly credentials: CredentialProvider
}) {
  const embeddingRuntime = createMemoryEmbeddingRuntime({
    getModel: () => deps.settings.get().memoryEmbeddingModel,
    getProviders: () => deps.settings.get().providers,
    resolveApiKey: (providerId) =>
      deps.credentials.resolve(providerId).then((item) => item?.apiKey),
    memories: deps.storage.memories,
  })
  const memories = createMemoryService({
    storage: deps.storage,
    events: deps.events,
    definition: (agent) => deps.agents.definition(agent),
    autoWriteEnabled: () => deps.settings.get().agentAutoMemory === true,
    embedding: embeddingRuntime.resolveBridge,
    embeddingModelKey: embeddingRuntime.embeddingModelKey,
  })
  const gatewayMemories = createGatewayMemoryCommands({
    memories,
    getModel: () => deps.settings.get().memoryEmbeddingModel,
    resolveBridge: embeddingRuntime.resolveBridge,
    testEmbedding: embeddingRuntime.testEmbedding,
  })
  return { memories, gatewayMemories }
}
