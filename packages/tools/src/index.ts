/**
 * @cairn/tools —— 内置工具实现（架构 §9.2）。只能经 `ToolContext` 访问工作区。
 * 依赖 @cairn/core、@cairn/protocol 与 @cairn/shell；不可引用 pi（ADR-0004）。
 */
import type { ToolRegistry } from '@cairn/core'
import { listDirTool } from './list-dir.js'
import { createReadFileTool } from './read-file.js'
import { createRunCommandTool, type RunCommandToolOptions } from './run-command.js'
import { createSearchTool, type SearchToolOptions } from './search.js'
import type { SessionFileState } from './session-file-state.js'
import { createEditFileTool, createWriteFileTool, type WriteToolOptions } from './write-tools.js'
import { createStartCommandTool } from './start-command.js'

export * from './paths.js'
export * from './read-file.js'
export * from './list-dir.js'
export * from './ripgrep.js'
export * from './search.js'
export * from './write-tools.js'
export * from './file-lock.js'
export * from './file-guard.js'
export * from './session-file-state.js'
export * from './run-command.js'
export * from './start-command.js'
export * from './load-skill.js'
export * from './read-main-file.js'
export * from './agent-tools.js'
export * from './hook-tools.js'
export * from './mcp-admin-tools.js'
export * from './lsp-tool.js'
export * from './browser-preview.js'
export * from './web-tools.js'

/** 注册读类内置工具（M1-07）：`read_file`、`list_dir`、`search`。 */
export function registerReadTools(
  registry: ToolRegistry,
  options: SearchToolOptions & { readonly fileState?: SessionFileState },
): void {
  registry.register(createReadFileTool(options.fileState))
  registry.register(listDirTool)
  registry.register(createSearchTool(options))
}

/** 注册写类内置工具（M1-08）：`write_file`、`edit_file`。 */
export function registerWriteTools(registry: ToolRegistry, options: WriteToolOptions = {}): void {
  registry.register(createWriteFileTool(options))
  registry.register(createEditFileTool(options))
}

/** 注册执行类内置工具（M1-09c）：`run_command`。 */
export function registerExecuteTools(registry: ToolRegistry, options: RunCommandToolOptions): void {
  registry.register(createRunCommandTool(options))
}

export function registerBackgroundCommandTool(
  registry: ToolRegistry,
  options: Parameters<typeof createStartCommandTool>[0],
): void {
  registry.register(createStartCommandTool(options))
}
