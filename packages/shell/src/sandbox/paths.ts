/**
 * 命令沙箱共用的路径解析：把临时目录 / 工作区目录规范化为 realpath。
 * 失败时抛出 `SetupFailed`，不静默回退到未沙箱化的路径。
 */
import fsp from 'node:fs/promises'
import { SandboxError, SandboxErrorCode } from './types.js'

export async function resolveSandboxDirectory(directory: string, label: string): Promise<string> {
  try {
    return await fsp.realpath(directory)
  } catch (error) {
    throw new SandboxError(
      SandboxErrorCode.SetupFailed,
      `Cannot resolve ${label} directory (${(error as Error).message}).`,
      {},
      { cause: error },
    )
  }
}
