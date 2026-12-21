/**
 * 宿主侧 LSP 工具注册与写后通知桥接。
 */
import type { ToolRegistry } from '@cairn/core'
import {
  parseFolderVirtualPath,
  type HostForMain,
  type MainForHost,
  type RpcEndpoint,
} from '@cairn/protocol'
import { createLspTool } from '@cairn/tools'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>

export function registerHostLspTool(target: ToolRegistry, endpoint: HostEndpoint): void {
  if (target.get('lsp')) return
  target.register(
    createLspTool({
      query: (params) => endpoint.request('host.lsp.query', params),
    }),
  )
}

export function createHostLspFileNotifier(
  endpoint: HostEndpoint,
  workspacePath: string,
): (filePath: string, content: string) => Promise<string | undefined> {
  return async (filePath, content) => {
    const folder = parseFolderVirtualPath(filePath)
    const result = await endpoint.request('host.lsp.notifyFileChanged', {
      workspacePath: folder?.root ?? workspacePath,
      filePath: folder?.relative ?? filePath,
      content,
    })
    if (result.diagnosticsText) return result.diagnosticsText
    if (result.diagnosticsPending) {
      return (
        'Diagnostics not ready yet after this edit; retry lsp diagnostics on the file ' +
        'instead of assuming it is error-free.'
      )
    }
    return undefined
  }
}
