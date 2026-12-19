/**
 * `read_main_file`（ADR-0067 §6，S-06）：只读读取主工作区（项目根目录）里文件的当前内容。
 *
 * 改动集合并冲突后，Agent 在自己的会话或隔离 worktree 里工作，需要看到主工作区的最新版本再重新编辑。
 * 路径校验与读取由宿主经 `host.mainFile.read` 交给主进程（`createPathResolver(projectPath)`）完成；
 * 这个工具只负责调用与呈现结果。
 */
import { ToolError, ToolErrorCode, type ToolDefinition } from '@cairn/core'

export const READ_MAIN_FILE_TOOL = 'read_main_file'

export interface ReadMainFileResult {
  readonly content: string
  readonly size: number
  readonly truncated: boolean
}

export interface ReadMainFileToolOptions {
  readonly read: (path: string) => Promise<ReadMainFileResult>
}

export function createReadMainFileTool(options: ReadMainFileToolOptions): ToolDefinition {
  return {
    name: READ_MAIN_FILE_TOOL,
    description:
      'Read the current main-workspace (project root) version of a conflicted file from your change set, read-only. Use this after a change-set merge conflict to see what the main workspace contains before re-editing your own workspace or worktree. Only paths listed as conflicts in one of your change sets are allowed; paths are relative to the project root. The file is not modified.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          minLength: 1,
          description: 'File path relative to the project root (main workspace).',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(raw) {
      const input = raw as { readonly path?: unknown } | null
      const path = typeof input?.path === 'string' ? input.path.trim() : ''
      if (path === '') {
        throw new ToolError(ToolErrorCode.InvalidInput, 'Invalid input: path is required.', {
          name: READ_MAIN_FILE_TOOL,
        })
      }
      const result = await options.read(path)
      const note = result.truncated
        ? ` (${result.size} bytes, truncated to ${result.content.length} characters)`
        : ` (${result.size} bytes)`
      return {
        content: [
          {
            type: 'text',
            text: `Main workspace file: ${path}${note}\n\n${result.content}`,
          },
        ],
      }
    },
  }
}
