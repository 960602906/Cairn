/**
 * 主进程 LSP 进程池与查询服务：
 * - 按 `(workspacePath, languageGroup)` 懒启动并复用 stdio LSP 进程（Worktree 天然隔离）；
 * - 空闲超时自动回收，连续崩溃熔断，安全模式下禁用；
 * - 找不到对应语言服务端时返回明确降级提示，不阻塞主流程。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  detectLanguageServerForQuery,
  diffErrorDiagnostics,
  diffRelatedDiagnostics,
  formatLocationsWithSnippets,
  isWorkspaceRelativePath,
  languageForFile,
  languageForQueryPath,
  LspClient,
  LspJsonRpcTransport,
  readFileLine,
  areOnlyImportStubLocations,
  resolveDefinitionLocations,
  resolveHoverText,
  resolveLspAnchorPath,
  resolvePositionBySymbolName,
  retryUntilNonEmpty,
  waitForDiagnosticPublish,
  type LanguageGroupHint,
  type LspDiagnostic,
  type LspLocation,
} from '@cairn/lsp'

import {
  formatDiagnostics,
  formatEmptyLocations,
  formatNotifyDiagnostics,
  formatRelative,
  formatSymbols,
} from './lsp-format.js'

export type LspOperation = 'definition' | 'references' | 'hover' | 'diagnostics' | 'symbols'

export interface LspQueryParams {
  readonly workspacePath: string
  readonly operation: LspOperation
  readonly filePath: string
  readonly line?: number | undefined
  readonly character?: number | undefined
  readonly symbol?: string | undefined
  readonly query?: string | undefined
  readonly limit?: number | undefined
  readonly language?: LanguageGroupHint | undefined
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

export interface LspNotifyRelatedDiagnostic {
  readonly filePath: string
  readonly line: number
  readonly character: number
  readonly message: string
  readonly source?: string | undefined
}

export interface LspNotifyResult {
  readonly diagnosticsText?: string
  readonly diagnosticsPending?: boolean
  readonly introduced?: number
  readonly resolvedCount?: number
  readonly preExistingCount?: number
  readonly related?: LspNotifyRelatedDiagnostic[]
}

export interface LspService {
  query(params: LspQueryParams): Promise<LspQueryResult>
  notifyFileChanged(params: LspNotifyParams): Promise<LspNotifyResult>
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

type PositionQueryOperation = 'definition' | 'references' | 'hover'

function needsPosition(
  params: LspQueryParams,
): params is LspQueryParams & { operation: PositionQueryOperation } {
  return (
    params.operation === 'definition' ||
    params.operation === 'references' ||
    params.operation === 'hover'
  )
}

async function formatLocationResults(
  workspacePath: string,
  locations: readonly LspLocation[],
  limit: number,
  pending: boolean,
): Promise<string> {
  if (locations.length === 0) return formatEmptyLocations(pending)
  return formatLocationsWithSnippets(workspacePath, locations, formatRelative, limit)
}

export function createLspService(options?: {
  readonly safeMode?: () => boolean
  readonly idleTtlMs?: number
  readonly initTimeoutMs?: number
  readonly queryTimeoutMs?: number
  readonly diagnosticWaitMs?: number
  readonly diagnosticSettleMs?: number
  readonly notifyWaitMs?: number
  readonly diagnosticQuerySettleMs?: number
  readonly indexWaitMs?: number
  /** 设置开关（M13-06）：编辑时若没有活跃实例，是否按需冷启动已检测到的语言服务端。默认关闭。 */
  readonly autoStartOnEdit?: () => boolean
  /** 写后按需冷启动的并发上限（所有工作区合计）。 */
  readonly maxConcurrentStarts?: number
  readonly detect?: typeof detectLanguageServerForQuery
  readonly now?: () => number
}): LspService {
  const now = options?.now ?? Date.now
  const idleTtlMs = options?.idleTtlMs ?? 10 * 60_000
  const initTimeoutMs = options?.initTimeoutMs ?? 15_000
  const queryTimeoutMs = options?.queryTimeoutMs ?? 5_000
  const diagnosticWaitMs = options?.diagnosticWaitMs ?? 250
  const diagnosticSettleMs = options?.diagnosticSettleMs ?? 1_200
  const notifyWaitMs = options?.notifyWaitMs ?? Math.min(diagnosticSettleMs, 600)
  const diagnosticQuerySettleMs = options?.diagnosticQuerySettleMs ?? 6_000
  const indexWaitMs = options?.indexWaitMs ?? 4_000
  const maxConcurrentStarts = options?.maxConcurrentStarts ?? 2
  const detect = options?.detect ?? detectLanguageServerForQuery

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
    languageGroup?: LanguageGroupHint,
  ): Promise<{ entry?: LspEntry; unavailableReason?: string }> => {
    if (disposed) return { unavailableReason: 'LSP service is shut down.' }
    if (options?.safeMode?.()) {
      return { unavailableReason: 'LSP is disabled in safe mode; fall back to search/read_file.' }
    }
    const spec = detect(workspacePath, filePath, languageGroup)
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
        const client = new LspClient(transport, { now })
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

  const resolveQueryPosition = async (
    entry: LspEntry,
    resolvedFile: string,
    params: LspQueryParams,
  ): Promise<
    { ok: true; filePath: string; line: number; character: number } | { ok: false; text: string }
  > => {
    if (!needsPosition(params)) {
      return { ok: false, text: 'Internal error: not a position query.' }
    }
    const symbol = params.symbol?.trim()
    if (symbol) {
      const resolved = await resolvePositionBySymbolName(
        entry.client,
        resolvedFile,
        symbol,
        queryTimeoutMs,
        { indexWaitMs },
      )
      if (resolved) {
        return {
          ok: true,
          filePath: resolved.filePath ? path.resolve(resolved.filePath) : resolvedFile,
          line: resolved.line,
          character: resolved.character,
        }
      }
      if (params.line !== undefined) {
        return {
          ok: true,
          filePath: resolvedFile,
          line: params.line,
          character: params.character ?? 1,
        }
      }
      return {
        ok: false,
        text: `No symbol "${symbol}" found in ${params.filePath}; use symbols with a query or pass line/character.`,
      }
    }
    if (params.line === undefined) {
      return {
        ok: false,
        text: 'Pass symbol (name) or both line and character (1-based) for definition, references, and hover.',
      }
    }
    return {
      ok: true,
      filePath: resolvedFile,
      line: params.line,
      character: params.character ?? 1,
    }
  }

  const maybeStillIndexing = (client: LspClient): boolean => {
    return now() - client.initializedSinceMs < indexWaitMs
  }

  const ensureDocumentSynced = async (entry: LspEntry, filePath: string): Promise<void> => {
    const lang = languageForFile(filePath)
    if (!lang) return
    try {
      const content = await readFile(filePath, 'utf8')
      entry.client.syncDocument(filePath, lang.languageId, content)
    } catch {
      // optional
    }
  }

  return {
    async query(params) {
      const root = path.resolve(params.workspacePath)
      const anchorRelative = resolveLspAnchorPath(root, params.filePath)
      const targetRelative = isWorkspaceRelativePath(params.filePath)
        ? anchorRelative
        : params.filePath
      const resolvedFile = path.resolve(root, targetRelative)

      if (!isInsideWorkspace(root, resolvedFile)) {
        return {
          available: false,
          isError: true,
          text: `Path is outside workspace: ${params.filePath}`,
        }
      }

      const { entry, unavailableReason } = await getOrStart(root, anchorRelative, params.language)
      if (!entry) {
        return {
          available: false,
          text: unavailableReason ?? 'LSP unavailable; fall back to search/read_file.',
        }
      }

      const lang =
        languageForFile(resolvedFile) ?? languageForQueryPath(root, params.filePath) ?? undefined
      if (lang) {
        try {
          const content = await readFile(resolvedFile, 'utf8')
          entry.client.syncDocument(resolvedFile, lang.languageId, content)
        } catch {
          // 文件不可读时仍尝试走已有缓存或工作区符号查询
        }
      }

      const limit = Math.min(100, Math.max(1, params.limit ?? 30))

      try {
        switch (params.operation) {
          case 'definition': {
            const pos = await resolveQueryPosition(entry, resolvedFile, params)
            if (!pos.ok) {
              return {
                available: true,
                serverName: entry.serverName,
                isError: true,
                text: pos.text,
              }
            }
            await ensureDocumentSynced(entry, pos.filePath)
            const queryDefs = async () => {
              const locs = await resolveDefinitionLocations(
                entry.client,
                pos.filePath,
                pos.line,
                pos.character,
                params.symbol,
                readFileLine,
                queryTimeoutMs,
              )
              if (await areOnlyImportStubLocations(locs, readFileLine)) return []
              return locs
            }
            const { values: locs, settled } = await retryUntilNonEmpty(queryDefs, {
              timeoutMs: indexWaitMs,
              intervalMs: 250,
            })
            const pending = locs.length === 0 && !settled && maybeStillIndexing(entry.client)
            return {
              available: true,
              serverName: entry.serverName,
              text: await formatLocationResults(root, locs, limit, pending),
            }
          }
          case 'references': {
            const pos = await resolveQueryPosition(entry, resolvedFile, params)
            if (!pos.ok) {
              return {
                available: true,
                serverName: entry.serverName,
                isError: true,
                text: pos.text,
              }
            }
            await ensureDocumentSynced(entry, pos.filePath)
            const queryRefs = () =>
              entry.client.references(pos.filePath, pos.line, pos.character, queryTimeoutMs)
            const { values: locs, settled } = await retryUntilNonEmpty(queryRefs, {
              timeoutMs: indexWaitMs,
              intervalMs: 250,
            })
            const pending = locs.length === 0 && !settled && maybeStillIndexing(entry.client)
            return {
              available: true,
              serverName: entry.serverName,
              text: await formatLocationResults(root, locs, limit, pending),
            }
          }
          case 'hover': {
            const pos = await resolveQueryPosition(entry, resolvedFile, params)
            if (!pos.ok) {
              return {
                available: true,
                serverName: entry.serverName,
                isError: true,
                text: pos.text,
              }
            }
            await ensureDocumentSynced(entry, pos.filePath)
            const queryHover = async () => {
              const text = await resolveHoverText(
                entry.client,
                pos.filePath,
                pos.line,
                pos.character,
                params.symbol,
                readFileLine,
                queryTimeoutMs,
                (targetPath) => ensureDocumentSynced(entry, targetPath),
              )
              return text ? [text] : []
            }
            const { values, settled } = await retryUntilNonEmpty(queryHover, {
              timeoutMs: indexWaitMs,
              intervalMs: 250,
            })
            if (values.length > 0) {
              return { available: true, serverName: entry.serverName, text: values[0]! }
            }
            const pending = !settled && maybeStillIndexing(entry.client)
            return {
              available: true,
              serverName: entry.serverName,
              text: pending
                ? 'Hover not ready yet; the language server may still be indexing. Retry shortly.'
                : 'No hover information available.',
            }
          }
          case 'diagnostics': {
            const versionBefore = entry.client.getDiagnosticVersion(resolvedFile)
            const publishWaitMs = Math.max(diagnosticSettleMs, diagnosticQuerySettleMs)
            await waitForDiagnosticPublish(entry.client, resolvedFile, {
              timeoutMs: publishWaitMs,
              intervalMs: Math.max(40, Math.floor(diagnosticWaitMs / 4)),
              afterVersion: versionBefore,
            })
            if (!entry.client.hasPublishedDiagnostics(resolvedFile)) {
              await waitForDiagnosticPublish(entry.client, resolvedFile, {
                timeoutMs: publishWaitMs,
                intervalMs: Math.max(60, Math.floor(diagnosticWaitMs / 3)),
              })
            }
            const diags = entry.client.getDiagnostics(resolvedFile)
            const pending = !entry.client.hasPublishedDiagnostics(resolvedFile)
            return {
              available: true,
              serverName: entry.serverName,
              text: formatDiagnostics(root, resolvedFile, diags, limit, { pending }),
            }
          }
          case 'symbols': {
            const fetchSymbols = async () => {
              const symbols = params.query
                ? await entry.client.workspaceSymbols(params.query, queryTimeoutMs)
                : await entry.client.documentSymbols(resolvedFile, queryTimeoutMs)
              return symbols
            }
            const { values: symbols, settled } = await retryUntilNonEmpty(fetchSymbols, {
              timeoutMs: indexWaitMs,
              intervalMs: 250,
            })
            const pending = symbols.length === 0 && !settled && maybeStillIndexing(entry.client)
            return {
              available: true,
              serverName: entry.serverName,
              text: formatSymbols(root, symbols, limit, { pending }),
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
      let entry = instances.get(key)
      if (!entry || entry.client.isClosed) {
        instances.delete(key)
        if (options?.autoStartOnEdit?.() !== true) return {}
        if (starting.size >= maxConcurrentStarts) return {}
        const relativeFile = path.relative(root, resolvedFile).split(path.sep).join('/')
        const started = await getOrStart(
          root,
          relativeFile,
          lang.languageGroup as LanguageGroupHint,
        )
        if (!started.entry) return {}
        entry = started.entry
      }

      entry.lastUsedAt = now()
      const beforeFiles = new Set(entry.client.openDocumentPaths())
      beforeFiles.add(resolvedFile)
      const beforeByFile = new Map<string, readonly LspDiagnostic[]>()
      for (const file of beforeFiles) beforeByFile.set(file, entry.client.getDiagnostics(file))
      const versionBefore = entry.client.getDiagnosticVersion(resolvedFile)
      entry.client.syncDocument(resolvedFile, lang.languageId, params.content)
      entry.client.notifySave(resolvedFile)

      await waitForDiagnosticPublish(entry.client, resolvedFile, {
        timeoutMs: notifyWaitMs,
        intervalMs: Math.max(40, Math.floor(diagnosticWaitMs / 4)),
        afterVersion: versionBefore,
      })

      if (entry.client.getDiagnosticVersion(resolvedFile) <= versionBefore) {
        return { diagnosticsPending: true }
      }

      const afterFiles = new Set([
        ...beforeFiles,
        ...entry.client.openDocumentPaths(),
        resolvedFile,
      ])
      const afterByFile = new Map<string, readonly LspDiagnostic[]>()
      for (const file of afterFiles) afterByFile.set(file, entry.client.getDiagnostics(file))

      const diff = diffErrorDiagnostics(
        beforeByFile.get(resolvedFile) ?? [],
        afterByFile.get(resolvedFile) ?? [],
      )
      const related = diffRelatedDiagnostics(beforeByFile, afterByFile, resolvedFile, 5)
      const diagnosticsText = formatNotifyDiagnostics(root, resolvedFile, {
        introduced: diff.introduced,
        resolvedCount: diff.resolvedCount,
        preExistingCount: diff.preExistingCount,
        related,
      })
      if (
        diff.introduced.length === 0 &&
        diff.resolvedCount === 0 &&
        diff.preExistingCount === 0 &&
        related.length === 0
      ) {
        return {}
      }
      return {
        ...(diagnosticsText === undefined ? {} : { diagnosticsText }),
        introduced: diff.introduced.length,
        resolvedCount: diff.resolvedCount,
        preExistingCount: diff.preExistingCount,
        ...(related.length === 0
          ? {}
          : {
              related: related.map((diagnostic) => ({
                filePath: diagnostic.filePath,
                line: diagnostic.line,
                character: diagnostic.character,
                message: diagnostic.message,
                ...(diagnostic.source === undefined ? {} : { source: diagnostic.source }),
              })),
            }),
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
