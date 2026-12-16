/**
 * 主进程 LSP 进程池与查询服务：
 * - 按 `(workspacePath, languageGroup)` 懒启动并复用 stdio LSP 进程（Worktree 天然隔离）；
 * - 空闲超时自动回收，连续崩溃熔断，安全模式下禁用；
 * - 找不到对应语言服务端时返回明确降级提示，不阻塞主流程。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  detectLanguageServer,
  languageForFile,
  LspClient,
  LspJsonRpcTransport,
  type LspDiagnostic,
  type LspLocation,
  type LspSymbol,
} from '@cairn/lsp'

export type LspOperation = 'definition' | 'references' | 'hover' | 'diagnostics' | 'symbols'

export interface LspQueryParams {
  readonly workspacePath: string
  readonly operation: LspOperation
  readonly filePath: string
  readonly line?: number | undefined
  readonly character?: number | undefined
  readonly query?: string | undefined
  readonly limit?: number | undefined
}

export interface LspQueryResult {
  readonly available: boolean
  readonly serverName?: string | undefined
  readonly text: string
  readonly isError?: boolean | undefined
}

export interface LspNotifyParams {
  readonly workspacePath: string
  readonly filePath: string
  readonly content: string
}

export interface LspService {
  query(params: LspQueryParams): Promise<LspQueryResult>
  notifyFileChanged(params: LspNotifyParams): Promise<{ readonly diagnosticsText?: string }>
  activeCount(): number
  disposeAll(): Promise<void>
}

interface LspEntry {
  readonly key: string
  readonly serverName: string
  readonly client: LspClient
  lastUsedAt: number
}

function isInsideWorkspace(workspacePath: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(workspacePath), path.resolve(targetPath))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function formatRelative(workspacePath: string, filePath: string): string {
  const rel = path.relative(path.resolve(workspacePath), path.resolve(filePath))
  return rel && !rel.startsWith('..') ? rel : filePath
}

function formatLocations(
  workspacePath: string,
  locations: readonly LspLocation[],
  limit: number,
): string {
  if (locations.length === 0) return 'No locations found.'
  const slice = locations.slice(0, limit)
  const lines = slice.map(
    (loc) => `${formatRelative(workspacePath, loc.filePath)}:${loc.line}:${loc.character}`,
  )
  if (locations.length > limit) {
    lines.push(`... (${locations.length - limit} more omitted)`)
  }
  return lines.join('\n')
}

function formatDiagnostics(
  workspacePath: string,
  filePath: string,
  diagnostics: readonly LspDiagnostic[],
  limit: number,
): string {
  if (diagnostics.length === 0) {
    return `No diagnostics for ${formatRelative(workspacePath, filePath)}.`
  }
  const slice = diagnostics.slice(0, limit)
  const lines = slice.map((d) => {
    const src = d.source ? `[${d.source}] ` : ''
    return `${d.severity.toUpperCase()} ${formatRelative(workspacePath, d.filePath)}:${d.line}:${d.character} ${src}${d.message}`
  })
  if (diagnostics.length > limit) {
    lines.push(`... (${diagnostics.length - limit} more omitted)`)
  }
  return lines.join('\n')
}

function formatSymbols(
  workspacePath: string,
  symbols: readonly LspSymbol[],
  limit: number,
): string {
  if (symbols.length === 0) return 'No symbols found.'
  const slice = symbols.slice(0, limit)
  const lines = slice.map((s) => {
    const scope = s.containerName ? ` (${s.containerName})` : ''
    const loc = s.filePath ? `${formatRelative(workspacePath, s.filePath)}:` : ''
    return `${s.name}${scope} — ${loc}${s.line}:${s.character}`
  })
  if (symbols.length > limit) {
    lines.push(`... (${symbols.length - limit} more omitted)`)
  }
  return lines.join('\n')
}

export function createLspService(options?: {
  readonly safeMode?: () => boolean
  readonly idleTtlMs?: number
  readonly initTimeoutMs?: number
  readonly queryTimeoutMs?: number
  readonly diagnosticWaitMs?: number
  readonly detect?: typeof detectLanguageServer
  readonly now?: () => number
}): LspService {
  const now = options?.now ?? Date.now
  const idleTtlMs = options?.idleTtlMs ?? 10 * 60_000
  const initTimeoutMs = options?.initTimeoutMs ?? 15_000
  const queryTimeoutMs = options?.queryTimeoutMs ?? 5_000
  const diagnosticWaitMs = options?.diagnosticWaitMs ?? 250
  const detect = options?.detect ?? detectLanguageServer

  const instances = new Map<string, LspEntry>()
  const starting = new Map<string, Promise<LspEntry | undefined>>()
  const crashHistory = new Map<string, number[]>()
  let disposed = false

  const reaper = setInterval(
    () => {
      const cutoff = now() - idleTtlMs
      for (const [key, entry] of instances) {
        if (entry.lastUsedAt < cutoff) {
          instances.delete(key)
          void entry.client.shutdown()
        }
      }
    },
    Math.min(60_000, Math.max(1_000, Math.floor(idleTtlMs / 2))),
  )
  reaper.unref()

  const isCircuitOpen = (key: string): boolean => {
    const cutoff = now() - 60_000
    const recent = (crashHistory.get(key) ?? []).filter((ts) => ts >= cutoff)
    crashHistory.set(key, recent)
    return recent.length >= 3
  }

  const recordCrash = (key: string): void => {
    const cutoff = now() - 60_000
    const recent = (crashHistory.get(key) ?? []).filter((ts) => ts >= cutoff)
    recent.push(now())
    crashHistory.set(key, recent)
  }

  const getOrStart = async (
    workspacePath: string,
    filePath: string,
  ): Promise<{ entry?: LspEntry; unavailableReason?: string }> => {
    if (disposed) return { unavailableReason: 'LSP service is shut down.' }
    if (options?.safeMode?.()) {
      return { unavailableReason: 'LSP is disabled in safe mode; fall back to search/read_file.' }
    }
    const spec = detect(workspacePath, filePath)
    if (!spec) {
      return {
        unavailableReason: 'No LSP server found for this file type; fall back to search/read_file.',
      }
    }
    const root = path.resolve(workspacePath)
    const key = `${root}\0${spec.languageGroup}`
    const existing = instances.get(key)
    if (existing && !existing.client.isClosed) {
      existing.lastUsedAt = now()
      return { entry: existing }
    }
    instances.delete(key)

    if (isCircuitOpen(key)) {
      return {
        unavailableReason: `LSP server (${spec.displayName}) crashed repeatedly; temporarily disabled.`,
      }
    }

    let pending = starting.get(key)
    if (!pending) {
      pending = (async () => {
        const transport = new LspJsonRpcTransport({
          command: spec.command,
          args: spec.args,
          cwd: root,
          onExit: (code) => {
            if (instances.get(key)?.client === client) {
              instances.delete(key)
            }
            if (code !== 0 && !disposed) {
              recordCrash(key)
            }
          },
        })
        const client = new LspClient(transport)
        try {
          await client.initialize(root, initTimeoutMs)
          const created: LspEntry = {
            key,
            serverName: spec.displayName,
            client,
            lastUsedAt: now(),
          }
          instances.set(key, created)
          return created
        } catch {
          await client.shutdown()
          recordCrash(key)
          return undefined
        } finally {
          starting.delete(key)
        }
      })()
      starting.set(key, pending)
    }

    const entry = await pending
    if (!entry) {
      return {
        unavailableReason: `Failed to initialize LSP server (${spec.displayName}); fall back to search/read_file.`,
      }
    }
    entry.lastUsedAt = now()
    return { entry }
  }

  return {
    async query(params) {
      const root = path.resolve(params.workspacePath)
      const resolvedFile = path.resolve(root, params.filePath)
      if (!isInsideWorkspace(root, resolvedFile)) {
        return {
          available: false,
          isError: true,
          text: `Path is outside workspace: ${params.filePath}`,
        }
      }

      const { entry, unavailableReason } = await getOrStart(root, resolvedFile)
      if (!entry) {
        return {
          available: false,
          text: unavailableReason ?? 'LSP unavailable; fall back to search/read_file.',
        }
      }

      const lang = languageForFile(resolvedFile)
      if (lang) {
        try {
          const content = await readFile(resolvedFile, 'utf8')
          entry.client.syncDocument(resolvedFile, lang.languageId, content)
        } catch {
          // 文件不可读时仍尝试走已有缓存或工作区符号查询
        }
      }

      const limit = Math.min(100, Math.max(1, params.limit ?? 30))
      const line = params.line ?? 1
      const character = params.character ?? 1

      try {
        switch (params.operation) {
          case 'definition': {
            const locs = await entry.client.definition(
              resolvedFile,
              line,
              character,
              queryTimeoutMs,
            )
            return {
              available: true,
              serverName: entry.serverName,
              text: formatLocations(root, locs, limit),
            }
          }
          case 'references': {
            const locs = await entry.client.references(
              resolvedFile,
              line,
              character,
              queryTimeoutMs,
            )
            return {
              available: true,
              serverName: entry.serverName,
              text: formatLocations(root, locs, limit),
            }
          }
          case 'hover': {
            const text = await entry.client.hover(resolvedFile, line, character, queryTimeoutMs)
            return {
              available: true,
              serverName: entry.serverName,
              text: text ?? 'No hover information available.',
            }
          }
          case 'diagnostics': {
            await new Promise((r) => setTimeout(r, Math.min(diagnosticWaitMs, 150)))
            const diags = entry.client.getDiagnostics(resolvedFile)
            return {
              available: true,
              serverName: entry.serverName,
              text: formatDiagnostics(root, resolvedFile, diags, limit),
            }
          }
          case 'symbols': {
            const symbols = params.query
              ? await entry.client.workspaceSymbols(params.query, queryTimeoutMs)
              : await entry.client.documentSymbols(resolvedFile, queryTimeoutMs)
            return {
              available: true,
              serverName: entry.serverName,
              text: formatSymbols(root, symbols, limit),
            }
          }
        }
      } catch (error) {
        return {
          available: true,
          serverName: entry.serverName,
          isError: true,
          text: error instanceof Error ? error.message : String(error),
        }
      }
    },

    async notifyFileChanged(params) {
      if (disposed || options?.safeMode?.()) return {}
      const root = path.resolve(params.workspacePath)
      const resolvedFile = path.resolve(root, params.filePath)
      if (!isInsideWorkspace(root, resolvedFile)) return {}
      const lang = languageForFile(resolvedFile)
      if (!lang) return {}
      const key = `${root}\0${lang.languageGroup}`
      const entry = instances.get(key)
      if (!entry || entry.client.isClosed) return {}

      entry.lastUsedAt = now()
      entry.client.syncDocument(resolvedFile, lang.languageId, params.content)
      entry.client.notifySave(resolvedFile)
      await new Promise((r) => setTimeout(r, diagnosticWaitMs))
      const errors = entry.client.getDiagnostics(resolvedFile).filter((d) => d.severity === 'error')
      if (errors.length === 0) return {}
      return {
        diagnosticsText: formatDiagnostics(root, resolvedFile, errors, 10),
      }
    },

    activeCount() {
      return instances.size
    },

    async disposeAll() {
      disposed = true
      clearInterval(reaper)
      const active = [...instances.values()]
      instances.clear()
      await Promise.all(active.map((entry) => entry.client.shutdown()))
    },
  }
}
