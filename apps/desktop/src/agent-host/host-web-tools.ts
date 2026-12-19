/**
 * 宿主侧网页工具（M13-01）：`web_fetch` / `web_search`。
 *
 * 实际请求由主进程经 `host.web.fetch` / `host.web.search` 执行（SSRF 防护、密钥与 HTML 转换都在主进程）；
 * 这里把主进程的拒绝原因转成模型能读懂的说明。
 */
import { RunSupervisorErrorCode, ToolError, ToolErrorCode, type ToolRegistry } from '@cairn/core'
import { createWebFetchTool, createWebSearchTool } from '@cairn/tools'
import {
  RpcError,
  WebErrorCode,
  type HostForMain,
  type MainForHost,
  type RpcEndpoint,
} from '@cairn/protocol'

type HostEndpoint = Pick<RpcEndpoint<typeof HostForMain, typeof MainForHost>, 'request'>

/** 把主进程网页工具失败的原因转成模型能读懂的短语。 */
export function webReason(code: string): string {
  switch (code) {
    case WebErrorCode.InvalidUrl:
      return 'the URL or query is invalid'
    case WebErrorCode.BlockedUrl:
      return 'the address is private, local or reserved'
    case WebErrorCode.FetchFailed:
      return 'the request failed'
    case WebErrorCode.Timeout:
      return 'the request timed out'
    case WebErrorCode.TooLarge:
      return 'the response is too large'
    case WebErrorCode.UnsupportedContent:
      return 'the response content type is not supported'
    case WebErrorCode.SearchNotConfigured:
      return 'no web search API key is configured in Settings'
    case WebErrorCode.SearchFailed:
      return 'the search provider request failed'
    case RunSupervisorErrorCode.Unsupported:
      return 'this host does not support web tools'
    default:
      return code
  }
}

function throwWebError(error: unknown, toolName: string): never {
  if (!(error instanceof RpcError)) throw error
  const detail = error.params?.['detail']
  const reason =
    typeof detail === 'string' && detail.trim() !== '' ? detail.trim() : webReason(error.code)
  throw new ToolError(ToolErrorCode.ExecutionFailed, `Web request failed: ${reason}`, {
    code: error.code,
    tool: toolName,
  })
}

export function registerWebTools(registry: ToolRegistry, endpoint: HostEndpoint): void {
  registry.register(
    createWebFetchTool({
      fetch: async (url, maxOutputTokens) => {
        try {
          return await endpoint.request('host.web.fetch', {
            url,
            ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
          })
        } catch (error) {
          return throwWebError(error, 'web_fetch')
        }
      },
    }),
  )
  registry.register(
    createWebSearchTool({
      search: async (query, maxResults) => {
        try {
          return await endpoint.request('host.web.search', {
            query,
            ...(maxResults === undefined ? {} : { maxResults }),
          })
        } catch (error) {
          return throwWebError(error, 'web_search')
        }
      },
    }),
  )
}
