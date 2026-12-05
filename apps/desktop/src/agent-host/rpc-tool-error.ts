/**
 * 把主进程返回的 RPC 错误翻译成工具错误。
 *
 * 自动修复相关工具都遵循同一约定：错误码对应的默认说明由调用方提供，
 * 主进程给出 `reason` 时优先使用它。
 */
import { ToolError } from '@cairn/core'
import { RpcError } from '@cairn/protocol'

export function createRpcToolError(
  messages: Readonly<Record<string, string>>,
): (error: unknown) => ToolError {
  return (error) => {
    if (error instanceof RpcError) {
      const reason = error.params?.['reason']
      const text = typeof reason === 'string' ? reason : (messages[error.code] ?? error.code)
      return new ToolError(error.code, text)
    }
    return new ToolError(
      'tool.execution_failed',
      error instanceof Error ? error.message : String(error),
    )
  }
}
