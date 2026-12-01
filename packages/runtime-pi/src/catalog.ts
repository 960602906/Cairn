/**
 * 基于 `@earendil-works/pi-ai` 内置模型目录按模型 id（及可选提供方线索）查询已知上下文与输出上限。
 *
 * 用于远程 `/models` 接口未返回长度字段时的真实规格回退，避免全部退回通用 128k 估算。
 */
import {
  getBuiltinModels,
  getBuiltinProviders,
  type BuiltinProvider,
} from '@earendil-works/pi-ai/providers/all'

export interface CatalogModelSpec {
  readonly contextWindow: number
  readonly maxOutputTokens: number
  readonly displayName?: string
}

const AGGREGATOR_PROVIDERS = new Set<string>([
  'openrouter',
  'vercel-ai-gateway',
  'cloudflare-ai-gateway',
  'github-copilot',
  'opencode',
  'opencode-go',
  'azure',
  'huggingface',
])

const TEMPLATE_TO_PI_PROVIDERS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ['anthropic'],
  openai: ['openai', 'openai-codex'],
  gemini: ['google', 'google-vertex'],
  deepseek: ['deepseek'],
  openrouter: ['openrouter'],
  moonshot: ['moonshotai-cn', 'moonshotai'],
  zai: ['zai-coding-cn', 'zai'],
  qwen: ['qwen-token-plan-cn', 'qwen-token-plan', 'qwen-token-plan-individual'],
  minimax: ['minimax-cn', 'minimax'],
  xai: ['xai'],
  groq: ['groq'],
  mistral: ['mistral'],
  together: ['together'],
  fireworks: ['fireworks'],
  xiaomi: ['xiaomi', 'xiaomi-token-plan-cn'],
}

interface CatalogIndex {
  readonly byProviderAndId: ReadonlyMap<string, CatalogModelSpec>
  readonly byId: ReadonlyMap<string, CatalogModelSpec>
}

let cachedIndex: CatalogIndex | undefined

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function buildIndex(): CatalogIndex {
  const byProviderAndId = new Map<string, CatalogModelSpec>()
  const byId = new Map<string, CatalogModelSpec>()
  const providers = getBuiltinProviders()
  // 先收录一手厂商，再收录聚合平台，确保裸 id 优先命中一手规格。
  const ordered = [
    ...providers.filter((p) => !AGGREGATOR_PROVIDERS.has(p)),
    ...providers.filter((p) => AGGREGATOR_PROVIDERS.has(p)),
  ]
  for (const provider of ordered) {
    for (const entry of getBuiltinModels(provider as BuiltinProvider)) {
      const contextWindow = positiveInt(entry.contextWindow)
      const maxOutputTokens = positiveInt(entry.maxTokens)
      if (!contextWindow || !maxOutputTokens) continue
      const spec: CatalogModelSpec = {
        contextWindow,
        maxOutputTokens,
        ...(typeof entry.name === 'string' && entry.name.trim() !== ''
          ? { displayName: entry.name.trim() }
          : {}),
      }
      const key = `${provider}:${entry.id.toLowerCase()}`
      if (!byProviderAndId.has(key)) byProviderAndId.set(key, spec)
      const bareKey = entry.id.toLowerCase()
      if (!byId.has(bareKey)) byId.set(bareKey, spec)
    }
  }
  return { byProviderAndId, byId }
}

function index(): CatalogIndex {
  cachedIndex ??= buildIndex()
  return cachedIndex
}

function stripVendorPrefix(modelId: string): string | undefined {
  const slash = modelId.indexOf('/')
  if (slash <= 0 || slash === modelId.length - 1) return undefined
  return modelId.slice(slash + 1)
}

/**
 * 按模型 id 查询内置已知规格；先匹配提示提供方，再匹配精确 id 与去厂商前缀后的裸 id。
 */
export function lookupCatalogModel(
  modelId: string,
  hint?: { readonly template?: string | undefined; readonly kind?: string | undefined },
): CatalogModelSpec | undefined {
  const normalized = modelId.trim().toLowerCase()
  if (normalized === '') return undefined
  const { byProviderAndId, byId } = index()

  const preferred = [
    ...(hint?.template ? (TEMPLATE_TO_PI_PROVIDERS[hint.template] ?? []) : []),
    ...(hint?.kind ? (TEMPLATE_TO_PI_PROVIDERS[hint.kind] ?? []) : []),
  ]
  for (const piProvider of preferred) {
    const hit = byProviderAndId.get(`${piProvider}:${normalized}`)
    if (hit) return hit
  }

  const exact = byId.get(normalized)
  if (exact) return exact

  const bare = stripVendorPrefix(normalized)
  if (!bare) return undefined
  for (const piProvider of preferred) {
    const hit = byProviderAndId.get(`${piProvider}:${bare}`)
    if (hit) return hit
  }
  return byId.get(bare)
}
