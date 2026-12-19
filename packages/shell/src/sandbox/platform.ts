/**
 * 命令沙箱的平台能力（M6-05，ADR-0054 扩展 Linux）：把“这个平台有没有可用的 OS 级命令沙箱”集中到一处。
 *
 * Windows（受限令牌 + 低完整性 + Job Object，ADR-0034）、macOS（Seatbelt）与 Linux
 * （Landlock + seccomp，ADR-0054）已实现命令沙箱。Linux 的“支持”指平台有实现路径：
 * 内核缺少 Landlock（ABI < 2）等运行环境缺口由能力探测给出 `available: false` 与原因，
 * 调用方据此失败关闭；不得把“没有隔离”表述为已隔离。
 */

/** 平台不支持命令沙箱时的原因代码；界面按代码显示说明。 */
export type SandboxPlatformUnsupportedReason = 'sandbox.platform_unsupported'

export type SandboxPlatformSupport =
  | { readonly supported: true }
  | { readonly supported: false; readonly reason: SandboxPlatformUnsupportedReason }

/** 按平台给出命令沙箱能力。新增平台时只改这里，调用方保持不变。 */
export function sandboxPlatformSupport(platform: string): SandboxPlatformSupport {
  switch (platform) {
    case 'win32':
    case 'darwin':
    case 'linux':
      return { supported: true }
    default:
      return { supported: false, reason: 'sandbox.platform_unsupported' }
  }
}
