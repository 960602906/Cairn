/**
 * 只读 `lsp` 内置工具：通过主进程 LSP 服务查询定义、引用、悬停类型、诊断与符号。
 * 归类为 `read` 工具（可在 `plan` 只读模式与所有权限模式下直接执行）；找不到语言服务端时
 * 返回明确的降级说明，引导退回 `search` / `read_file`。
 */
import { ToolError, ToolErrorCode, type ToolContext, type ToolDefinition } from '@cairn/core'

export type LspToolOperation = 'definition' | 'references' | 'hover' | 'diagnostics' | 'symbols'

export interface LspToolInput {
  readonly operation: LspToolOperation
  readonly path: string
  readonly line?: number
  readonly character?: number
  readonly symbol?: string
  readonly query?: string
  readonly limit?: number
  readonly language?: 'typescript' | 'python' | 'go' | 'rust' | 'c-cpp'
}

export interface LspToolBridge {
  query(params: {
    readonly workspacePath: string
    readonly operation: LspToolOperation
    readonly filePath: string
    readonly line?: number
    readonly character?: number
    readonly symbol?: string
    readonly query?: string
    readonly limit?: number
  }): Promise<{
    readonly available: boolean
    readonly serverName?: string | undefined
    readonly text: string
    readonly isError?: boolean | undefined
  }>
}

interface LspPath {
  readonly relative: string
  readonly workspacePath: string
  readonly filePath: string
}

async function resolveLspPath(ctx: ToolContext, inputPath: string): Promise<LspPath> {
  const resolved = await ctx.resolvePath(inputPath)
  if (!resolved.ok) {
    throw new ToolError(resolved.code, `Invalid workspace path: ${inputPath}`, { path: inputPath })
  }
  return {
    relative: resolved.path.relative,
    // 副目录文件以自身为 LSP 根启动独立实例；主目录的启动方式不变。
    workspacePath: resolved.path.root ?? ctx.workspaceRoot,
    filePath: resolved.path.rootRelative ?? resolved.path.relative,
  }
}

export function createLspTool(bridge: LspToolBridge): ToolDefinition<LspToolInput> {
  return {
    name: 'lsp',
    description:
      'Query a language server (LSP) for code intelligence: go to definition, find references, ' +
      'hover type/docs, file diagnostics, or document/workspace symbols. Read-only. ' +
      'For definition, references, and hover, pass symbol (name) or 1-based line and character. ' +
      'Results include short source snippets. If no LSP is available for the file type, fall back to search/read_file.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: ['definition', 'references', 'hover', 'diagnostics', 'symbols'],
          description: 'LSP query operation to run.',
        },
        path: {
          type: 'string',
          description:
            'File path relative to the workspace root (used to detect language and target document).',
        },
        line: {
          type: 'integer',
          minimum: 1,
          description:
            '1-based line number for definition, references, or hover (optional when symbol is set).',
        },
        character: {
          type: 'integer',
          minimum: 1,
          description:
            '1-based column for definition, references, or hover (optional when symbol is set).',
        },
        symbol: {
          type: 'string',
          description:
            'Symbol name to resolve in path (for definition, references, hover). Preferred over guessing line/character.',
        },
        query: {
          type: 'string',
          description: 'Optional workspace symbol query when operation is "symbols".',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of results to return (default 30).',
        },
        language: {
          type: 'string',
          enum: ['typescript', 'python', 'go', 'rust', 'c-cpp'],
          description:
            'Optional language hint when path is "." or a directory (for workspace symbols and server detection).',
        },
      },
      required: ['operation', 'path'],
      additionalProperties: false,
    },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',

    async normalize(input, ctx) {
      const path = await resolveLspPath(ctx, input.path)
      return {
        input: { ...input, path: path.relative },
        targets: { paths: [path.relative] },
      }
    },

    async execute(input, ctx) {
      const path = await resolveLspPath(ctx, input.path)
      const result = await bridge.query({
        workspacePath: path.workspacePath,
        operation: input.operation,
        filePath: path.filePath,
        ...(input.line === undefined ? {} : { line: input.line }),
        ...(input.character === undefined ? {} : { character: input.character }),
        ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
        ...(input.query === undefined ? {} : { query: input.query }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.language === undefined ? {} : { language: input.language }),
      })
      const header = result.serverName ? `[LSP:${result.serverName}] ` : ''
      if (result.isError) {
        throw new ToolError(ToolErrorCode.ExecutionFailed, `${header}${result.text}`)
      }
      return {
        content: [{ type: 'text', text: `${header}${result.text}` }],
      }
    },
  }
}
