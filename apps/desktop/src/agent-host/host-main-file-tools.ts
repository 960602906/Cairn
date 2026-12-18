/**
 * 宿主侧的主工作区文件只读工具（ADR-0067 §6，S-06）：`read_main_file`。
 *
 * 实际读取由主进程经 `host.mainFile.read` 完成（路径校验在 `createPathResolver(projectPath)`）；
 * 这里把主进程的拒绝原因转成模型能读懂的说明。
 */
import { ToolError, ToolErrorCode, type ToolRegistry } from '@cairn/core'
import { createReadMainFileTool } from '@cairn/tools'
import { RpcError, type HostForMain, type MainForHost, type RpcEndpoint } from '@cairn/protocol'

type HostEndpoint = Pick<RpcEndpoint<typeof HostForMain, typeof MainForHost>, 'request'>

/** 把主进程读取失败的原因转成模型能读懂的短语。 */
export function mainFileReason(code: string): string {
  switch (code) {
    case 'main_file.outside_workspace':
      return 'the path is outside the project workspace'
    case 'main_file.not_found':
      return 'the file does not exist in the main workspace'
    case 'main_file.is_directory':
      return 'the path is a directory'
    case 'main_file.binary':
      return 'the file is binary and cannot be shown as text'
    case 'run.unsupported':
      return 'this host does not support reading main workspace files'
    default:
      return code
  }
}

export function registerMainFileTool(registry: ToolRegistry, endpoint: HostEndpoint): void {
  registry.register(
    createReadMainFileTool({
      read: async (path) => {
        try {
          return await endpoint.request('host.mainFile.read', { path })
        } catch (error) {
          if (!(error instanceof RpcError)) throw error
          throw new ToolError(
            ToolErrorCode.ExecutionFailed,
            `Could not read the main workspace file: ${mainFileReason(error.code)}.`,
            { path, code: error.code },
          )
        }
      },
    }),
  )
}
