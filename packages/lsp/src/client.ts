/**
 * 通用 LSP 客户端：封装 initialize、文档同步、definition / references / hover / symbols
 * 以及诊断推送缓存。对外位置统一使用 1-based 行列号。
 */
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { LspJsonRpcTransport } from './transport.js'

export type LspSeverity = 'error' | 'warning' | 'info' | 'hint'

export interface LspLocation {
  readonly filePath: string
  readonly line: number
  readonly character: number
  readonly endLine: number
  readonly endCharacter: number
}

export interface LspDiagnostic {
  readonly filePath: string
  readonly line: number
  readonly character: number
  readonly endLine: number
  readonly endCharacter: number
  readonly severity: LspSeverity
  readonly message: string
  readonly source?: string | undefined
}

export interface LspSymbol {
  readonly name: string
  readonly kind: number
  readonly filePath: string
  readonly line: number
  readonly character: number
  readonly containerName?: string | undefined
}

interface RawPosition {
  readonly line: number
  readonly character: number
}

interface RawRange {
  readonly start: RawPosition
  readonly end: RawPosition
}

interface RawLocation {
  readonly uri: string
  readonly range: RawRange
}

interface RawLocationLink {
  readonly targetUri: string
  readonly targetSelectionRange?: RawRange
  readonly targetRange: RawRange
}

interface RawDiagnostic {
  readonly range: RawRange
  readonly severity?: number
  readonly message: string
  readonly source?: string
}

interface RawDocumentSymbol {
  readonly name: string
  readonly kind: number
  readonly selectionRange?: RawRange
  readonly range: RawRange
  readonly children?: readonly RawDocumentSymbol[]
}

interface RawSymbolInfo {
  readonly name: string
  readonly kind: number
  readonly location: RawLocation
  readonly containerName?: string
}

const MAX_DIAGNOSTICS_PER_FILE = 200

function uriToPath(uri: string): string {
  try {
    return uri.startsWith('file://') ? fileURLToPath(uri) : uri
  } catch {
    return uri
  }
}

function toSeverity(code: number | undefined): LspSeverity {
  if (code === 1) return 'error'
  if (code === 2) return 'warning'
  if (code === 4) return 'hint'
  return 'info'
}

function normalizeLocations(raw: unknown): LspLocation[] {
  if (!raw) return []
  const items = Array.isArray(raw) ? raw : [raw]
  const out: LspLocation[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if ('uri' in item && 'range' in item) {
      const loc = item as RawLocation
      out.push({
        filePath: uriToPath(loc.uri),
        line: loc.range.start.line + 1,
        character: loc.range.start.character + 1,
        endLine: loc.range.end.line + 1,
        endCharacter: loc.range.end.character + 1,
      })
    } else if ('targetUri' in item && 'targetRange' in item) {
      const link = item as RawLocationLink
      const range = link.targetSelectionRange ?? link.targetRange
      out.push({
        filePath: uriToPath(link.targetUri),
        line: range.start.line + 1,
        character: range.start.character + 1,
        endLine: range.end.line + 1,
        endCharacter: range.end.character + 1,
      })
    }
  }
  return out
}

function extractHoverText(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const contents = (raw as { contents?: unknown }).contents
  if (!contents) return undefined
  if (typeof contents === 'string') return contents.trim() || undefined
  if (Array.isArray(contents)) {
    const parts = contents
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object' && 'value' in item) {
          return String((item as { value: unknown }).value)
        }
        return ''
      })
      .filter(Boolean)
    return parts.join('\n\n').trim() || undefined
  }
  if (typeof contents === 'object' && 'value' in contents) {
    return String((contents as { value: unknown }).value).trim() || undefined
  }
  return undefined
}

function flattenDocumentSymbols(
  items: readonly (RawDocumentSymbol | RawSymbolInfo)[],
  filePath: string,
  containerName?: string,
): LspSymbol[] {
  const out: LspSymbol[] = []
  for (const item of items) {
    if ('location' in item) {
      out.push({
        name: item.name,
        kind: item.kind,
        filePath: uriToPath(item.location.uri),
        line: item.location.range.start.line + 1,
        character: item.location.range.start.character + 1,
        ...(item.containerName ? { containerName: item.containerName } : {}),
      })
      continue
    }
    const range = item.selectionRange ?? item.range
    out.push({
      name: item.name,
      kind: item.kind,
      filePath,
      line: range.start.line + 1,
      character: range.start.character + 1,
      ...(containerName ? { containerName } : {}),
    })
    if (item.children?.length) {
      out.push(...flattenDocumentSymbols(item.children, filePath, item.name))
    }
  }
  return out
}

export class LspClient {
  private readonly docVersions = new Map<string, number>()
  private readonly diagnosticsByFile = new Map<string, LspDiagnostic[]>()
  private readonly diagnosticVersions = new Map<string, number>()
  private readonly unsubscribe: () => void
  private initialized = false
  private initializedAtMs = 0

  private readonly now: () => number

  constructor(
    private readonly transport: LspJsonRpcTransport,
    options?: { readonly now?: () => number },
  ) {
    this.now = options?.now ?? Date.now
    this.unsubscribe = this.transport.onNotification((method, params) => {
      if (method !== 'textDocument/publishDiagnostics' || !params || typeof params !== 'object') {
        return
      }
      const payload = params as { uri?: unknown; diagnostics?: unknown }
      if (typeof payload.uri !== 'string' || !Array.isArray(payload.diagnostics)) return
      const filePath = path.resolve(uriToPath(payload.uri))
      const list: LspDiagnostic[] = []
      for (const raw of payload.diagnostics.slice(0, MAX_DIAGNOSTICS_PER_FILE)) {
        const d = raw as RawDiagnostic
        if (!d.range || typeof d.message !== 'string') continue
        list.push({
          filePath,
          line: d.range.start.line + 1,
          character: d.range.start.character + 1,
          endLine: d.range.end.line + 1,
          endCharacter: d.range.end.character + 1,
          severity: toSeverity(d.severity),
          message: d.message,
          ...(d.source ? { source: d.source } : {}),
        })
      }
      this.diagnosticsByFile.set(filePath, list)
      this.diagnosticVersions.set(filePath, (this.diagnosticVersions.get(filePath) ?? 0) + 1)
    })
  }

  get initializedSinceMs(): number {
    return this.initializedAtMs
  }

  getDiagnosticVersion(filePath: string): number {
    return this.diagnosticVersions.get(path.resolve(filePath)) ?? 0
  }

  hasPublishedDiagnostics(filePath: string): boolean {
    return this.getDiagnosticVersion(filePath) > 0
  }

  get isClosed(): boolean {
    return this.transport.isClosed
  }

  async initialize(workspacePath: string, timeoutMs = 15_000): Promise<void> {
    if (this.initialized) return
    const rootUri = pathToFileURL(path.resolve(workspacePath)).href
    await this.transport.request(
      'initialize',
      {
        processId: process.pid,
        rootUri,
        rootPath: path.resolve(workspacePath),
        capabilities: {
          textDocument: {
            synchronization: { didSave: true, willSave: false },
            definition: { linkSupport: true },
            typeDefinition: { linkSupport: true },
            declaration: { linkSupport: true },
            references: {},
            hover: { contentFormat: ['markdown', 'plaintext'] },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            publishDiagnostics: {},
          },
          workspace: {
            symbol: {},
          },
        },
        workspaceFolders: [{ uri: rootUri, name: path.basename(workspacePath) }],
      },
      timeoutMs,
    )
    this.transport.notify('initialized', {})
    this.initialized = true
    this.initializedAtMs = this.now()
  }

  syncDocument(filePath: string, languageId: string, content: string): void {
    const resolved = path.resolve(filePath)
    const uri = pathToFileURL(resolved).href
    const prev = this.docVersions.get(uri)
    if (prev === undefined) {
      this.docVersions.set(uri, 1)
      this.transport.notify('textDocument/didOpen', {
        textDocument: { uri, languageId, version: 1, text: content },
      })
      return
    }
    const next = prev + 1
    this.docVersions.set(uri, next)
    this.transport.notify('textDocument/didChange', {
      textDocument: { uri, version: next },
      contentChanges: [{ text: content }],
    })
  }

  notifySave(filePath: string): void {
    const uri = pathToFileURL(path.resolve(filePath)).href
    this.transport.notify('textDocument/didSave', { textDocument: { uri } })
  }

  getDiagnostics(filePath: string): readonly LspDiagnostic[] {
    return this.diagnosticsByFile.get(path.resolve(filePath)) ?? []
  }

  /** 已通过 `syncDocument` 打开的文档绝对路径。 */
  openDocumentPaths(): readonly string[] {
    return [...this.docVersions.keys()].map((uri) => path.resolve(uriToPath(uri)))
  }

  private async locationRequest(
    method: 'textDocument/definition' | 'textDocument/typeDefinition' | 'textDocument/declaration',
    filePath: string,
    line: number,
    character: number,
    timeoutMs: number,
  ): Promise<readonly LspLocation[]> {
    const uri = pathToFileURL(path.resolve(filePath)).href
    const raw = await this.transport.request(
      method,
      {
        textDocument: { uri },
        position: { line: Math.max(0, line - 1), character: Math.max(0, character - 1) },
      },
      timeoutMs,
    )
    return normalizeLocations(raw)
  }

  async definition(
    filePath: string,
    line: number,
    character: number,
    timeoutMs = 5_000,
  ): Promise<readonly LspLocation[]> {
    return this.locationRequest('textDocument/definition', filePath, line, character, timeoutMs)
  }

  async typeDefinition(
    filePath: string,
    line: number,
    character: number,
    timeoutMs = 5_000,
  ): Promise<readonly LspLocation[]> {
    return this.locationRequest('textDocument/typeDefinition', filePath, line, character, timeoutMs)
  }

  async declaration(
    filePath: string,
    line: number,
    character: number,
    timeoutMs = 5_000,
  ): Promise<readonly LspLocation[]> {
    return this.locationRequest('textDocument/declaration', filePath, line, character, timeoutMs)
  }

  async references(
    filePath: string,
    line: number,
    character: number,
    timeoutMs = 5_000,
  ): Promise<readonly LspLocation[]> {
    const uri = pathToFileURL(path.resolve(filePath)).href
    const raw = await this.transport.request(
      'textDocument/references',
      {
        textDocument: { uri },
        position: { line: Math.max(0, line - 1), character: Math.max(0, character - 1) },
        context: { includeDeclaration: true },
      },
      timeoutMs,
    )
    return normalizeLocations(raw)
  }

  async hover(
    filePath: string,
    line: number,
    character: number,
    timeoutMs = 5_000,
  ): Promise<string | undefined> {
    const uri = pathToFileURL(path.resolve(filePath)).href
    const raw = await this.transport.request(
      'textDocument/hover',
      {
        textDocument: { uri },
        position: { line: Math.max(0, line - 1), character: Math.max(0, character - 1) },
      },
      timeoutMs,
    )
    return extractHoverText(raw)
  }

  async documentSymbols(filePath: string, timeoutMs = 5_000): Promise<readonly LspSymbol[]> {
    const resolved = path.resolve(filePath)
    const uri = pathToFileURL(resolved).href
    const raw = await this.transport.request(
      'textDocument/documentSymbol',
      { textDocument: { uri } },
      timeoutMs,
    )
    if (!Array.isArray(raw)) return []
    return flattenDocumentSymbols(raw as (RawDocumentSymbol | RawSymbolInfo)[], resolved)
  }

  async workspaceSymbols(query: string, timeoutMs = 5_000): Promise<readonly LspSymbol[]> {
    const raw = await this.transport.request('workspace/symbol', { query }, timeoutMs)
    if (!Array.isArray(raw)) return []
    return flattenDocumentSymbols(raw as RawSymbolInfo[], '')
  }

  async shutdown(): Promise<void> {
    this.unsubscribe()
    if (!this.transport.isClosed) {
      try {
        await this.transport.request('shutdown', undefined, 1_500)
        this.transport.notify('exit')
      } catch {
        // 忽略超时或已退出
      }
      this.transport.close()
    }
  }
}
