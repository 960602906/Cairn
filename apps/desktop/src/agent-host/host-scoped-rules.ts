/**
 * Agent 宿主侧的分层与按路径按需规则跟踪与注入（M14 R-04）。
 *
 * - 维护本会话已触达的相对路径与已注入的 `(relPath, sha256)` 集合；
 * - 每轮 `prepareTurn` 根据用户 `@文件` 引用与已触达路径请求 `host.rules.resolve` 注入易变层；
 * - 工具（`read_file` / `edit_file` / `write_file` / `lsp`）首次触达新路径时，若命中未注入或已变更
 *   的规则，将 `<cairn-applicable-rules>` 隔离块附在工具结果末尾，同轮即刻生效且不重复灌入。
 */
import { formatInlineScopedRulesNotice, type ToolRegistry } from '@cairn/core'
import {
  RpcError,
  type HostForMain,
  type MainForHost,
  type RpcEndpoint,
  type RunSnapshotRules,
} from '@cairn/protocol'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>

const PATH_TOOLS = new Set(['read_file', 'edit_file', 'write_file', 'lsp'])

/** 从用户消息文本中提取 `@path` 与 `@"path with space"` 文件提及候选。 */
export function extractMentionedPaths(query: string): string[] {
  if (!query) return []
  const out = new Set<string>()
  const pattern = /@"([^"]+)"|@([^\s,;()[\]{}'"`]+)/g
  for (const match of query.matchAll(pattern)) {
    const candidate = (match[1] ?? match[2] ?? '').trim()
    if (!candidate || candidate.startsWith('@') || candidate.startsWith('artifacts/')) continue
    if (candidate.includes('/') || candidate.includes('\\') || candidate.includes('.')) {
      out.add(candidate)
    }
  }
  return [...out]
}

export interface ScopedRulesTracker {
  readonly resolveForTurn: (
    query?: string,
  ) => Promise<{ readonly text?: string; readonly snapshot?: RunSnapshotRules }>
  readonly onPathAccessed: (rawPath: string) => Promise<string | undefined>
  readonly reset: () => void
}

export function createScopedRulesTracker(options: {
  readonly endpoint: HostEndpoint
  readonly onError: (error: unknown) => void
  readonly workspacePath?: string
}): ScopedRulesTracker {
  const { endpoint, onError, workspacePath } = options
  const accessedPaths = new Set<string>()
  const injectedSha = new Map<string, string>()

  const resolveRpc = async (paths: readonly string[]) => {
    try {
      return await endpoint.request('host.rules.resolve', {
        paths: [...paths],
        ...(workspacePath ? { workspacePath } : {}),
      })
    } catch (error) {
      if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') {
        onError(error)
      }
      return undefined
    }
  }

  return {
    async resolveForTurn(query) {
      if (query) {
        for (const p of extractMentionedPaths(query)) accessedPaths.add(p)
      }
      const loaded = await resolveRpc([...accessedPaths])
      if (!loaded || loaded.rules.length === 0) return {}
      for (const rule of loaded.rules) {
        injectedSha.set(rule.relPath, rule.sha256)
      }
      const snapshot: RunSnapshotRules = {
        files: loaded.rules.map((r) => ({
          relPath: r.relPath,
          kind: r.kind,
          origin: r.origin,
          sha256: r.sha256,
          bytes: r.bytes,
          truncated: r.truncated,
        })),
        dropped: loaded.dropped,
        totalBytes: loaded.totalBytes,
        truncated: loaded.truncated,
      }
      return {
        ...(loaded.text ? { text: loaded.text } : {}),
        snapshot,
      }
    },

    async onPathAccessed(rawPath) {
      const trimmed = rawPath.trim()
      if (!trimmed || trimmed.startsWith('@artifacts')) return undefined
      accessedPaths.add(trimmed)
      const loaded = await resolveRpc([trimmed])
      if (!loaded || loaded.rules.length === 0) return undefined

      const fresh = loaded.rules.filter((rule) => injectedSha.get(rule.relPath) !== rule.sha256)
      if (fresh.length === 0) return undefined
      for (const rule of fresh) {
        injectedSha.set(rule.relPath, rule.sha256)
      }
      return formatInlineScopedRulesNotice(fresh)
    },

    reset() {
      accessedPaths.clear()
      injectedSha.clear()
    },
  }
}

/**
 * 代理工具注册表：对路径类工具（`read_file` / `edit_file` / `write_file` / `lsp`）的 `execute`
 * 进行非侵入包装；成功执行后若首次触达命中未加载的按需规则，追加 `<cairn-applicable-rules>` 文本块。
 */
export function wrapToolRegistryWithScopedRules(
  registry: ToolRegistry,
  tracker: ScopedRulesTracker,
  isEnabled: () => boolean,
): ToolRegistry {
  return {
    register: (def) => registry.register(def),
    list: () => registry.list(),
    specs: (include) => registry.specs(include),
    validate: (name, input) => registry.validate(name, input),
    get(name) {
      const existing = registry.get(name)
      if (!existing || !PATH_TOOLS.has(name)) return existing
      return {
        ...existing,
        async execute(args, ctx) {
          const result = await existing.execute(args, ctx)
          if (!isEnabled()) return result
          const pathArg =
            typeof args === 'object' && args !== null && 'path' in args
              ? (args as { path?: unknown }).path
              : undefined
          if (typeof pathArg !== 'string' || pathArg.trim() === '') return result
          const notice = await tracker.onPathAccessed(pathArg)
          if (!notice) return result
          return {
            ...result,
            content: [...result.content, { type: 'text', text: notice }],
          }
        },
      }
    },
  }
}
