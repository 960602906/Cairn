/**
 * 沙箱能力探测（M5-04）：创建受限令牌、设置低完整性、创建 Job Object、派生 AppContainer SID；
 * macOS 试跑 `sandbox-exec`；Linux 运行 `cairn-linux-sandbox --probe`。
 * 结果只包含能力布尔值与错误码，不含路径、用户名或凭据。
 */
import nodePath from 'node:path'
import { createSandboxJob, type SandboxJobFactory } from './job.js'
import { MIN_LANDLOCK_ABI, probeLinuxSandbox, type LinuxSandboxProbe } from './landlock.js'
import { sandboxPlatformSupport } from './platform.js'
import { probeSeatbelt } from './seatbelt.js'
import { unsupportedCapability, type SandboxCapability, type SandboxMechanism } from './types.js'
import { loadSandboxNativeApi, type SandboxNativeApi } from './windows-api.js'

export interface ProbeOptions {
  readonly platform?: NodeJS.Platform
  /** undefined：按平台加载；null：视为不可用（测试用）。 */
  readonly api?: SandboxNativeApi | null | undefined
  readonly mechanism?: Exclude<SandboxMechanism, 'none'>
  /** 用于派生 SID 的稳定名称；不创建 AppContainer 配置。 */
  readonly appContainerName?: string
  readonly jobFactory?: SandboxJobFactory
  readonly seatbeltExec?: string | undefined
  readonly seatbeltProbe?: (() => Promise<boolean>) | undefined
  /** Linux helper 的绝对路径；缺省为当前可执行文件旁的 `bin/cairn-linux-sandbox`。 */
  readonly linuxSandboxPath?: string | undefined
  /** 测试用：替换 Linux helper 探测。 */
  readonly linuxSandboxProbe?: (() => Promise<LinuxSandboxProbe | undefined>) | undefined
}

/** 默认 Linux helper 路径：与 ripgrep 一样位于应用 `out/bin`（打包后在 `app.asar.unpacked`）。 */
export function defaultLinuxSandboxPath(binDir: string): string {
  return `${binDir.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')}/cairn-linux-sandbox`
}

/** 探测时缺省使用的 helper 目录：开发态是 `out/bin`（Electron 可执行文件旁）。 */
export function defaultLinuxSandboxBinDir(): string {
  return nodePath.join(nodePath.dirname(process.execPath), 'bin')
}

export const PROBE_APP_CONTAINER_NAME = 'com.cairn.sandbox.probe'

export async function probeCapability(options: ProbeOptions = {}): Promise<SandboxCapability> {
  const platform = options.platform ?? process.platform
  const support = sandboxPlatformSupport(platform)
  if (!support.supported) return unsupportedCapability(support.reason)
  if (platform === 'linux') {
    const probe = await (
      options.linuxSandboxProbe ??
      (() =>
        probeLinuxSandbox({
          helperPath:
            options.linuxSandboxPath ?? defaultLinuxSandboxPath(defaultLinuxSandboxBinDir()),
        }))
    )().catch(() => undefined)
    const landlock = (probe?.landlockAbi ?? 0) >= MIN_LANDLOCK_ABI
    const seccomp = probe?.seccomp === true
    const available = landlock && seccomp
    const mechanism: SandboxMechanism = available ? 'landlock' : 'none'
    return {
      available,
      supported: true,
      mechanism,
      // Landlock + seccomp 真正阻断 IP 网络；Unix socket 不在范围（ADR-0054）
      networkIsolated: available,
      checks: {
        restrictedToken: false,
        lowIntegrity: false,
        jobObject: false,
        appContainer: false,
        landlock,
        seccomp,
      },
      ...(available
        ? {}
        : {
            reason:
              probe === undefined
                ? 'sandbox.helper_unavailable'
                : (probe.landlockAbi ?? 0) < MIN_LANDLOCK_ABI
                  ? 'sandbox.landlock_abi_too_old'
                  : 'sandbox.seccomp_unavailable',
          }),
    }
  }
  if (platform === 'darwin') {
    const seatbelt = await (
      options.seatbeltProbe ?? (() => probeSeatbelt({ execPath: options.seatbeltExec }))
    )().catch(() => false)
    const mechanism: SandboxMechanism = seatbelt ? 'seatbelt' : 'none'
    return {
      available: seatbelt,
      supported: true,
      mechanism,
      networkIsolated: seatbelt,
      checks: {
        restrictedToken: false,
        lowIntegrity: false,
        jobObject: false,
        appContainer: false,
        seatbelt,
      },
      ...(seatbelt ? {} : { reason: 'sandbox.seatbelt_unavailable' }),
    }
  }
  const api = options.api === undefined ? await loadSandboxNativeApi(platform) : options.api
  if (!api) {
    return {
      available: false,
      supported: true,
      mechanism: 'none',
      networkIsolated: false,
      checks: {
        restrictedToken: false,
        lowIntegrity: false,
        jobObject: false,
        appContainer: false,
      },
      reason: 'sandbox.native_unavailable',
    }
  }

  const checks = {
    restrictedToken: false,
    lowIntegrity: false,
    jobObject: false,
    appContainer: false,
  }
  try {
    const token = api.createRestrictedToken('low')
    checks.restrictedToken = true
    checks.lowIntegrity = true
    api.closeHandle(token)
  } catch {
    // 受限令牌与低完整性一起验证：创建成功才说明两者都可用
  }

  const job = await (options.jobFactory ?? createSandboxJob)()
  if (job) {
    job.close()
    checks.jobObject = true
  }

  try {
    const sid = api.deriveAppContainer(options.appContainerName ?? PROBE_APP_CONTAINER_NAME)
    api.closeHandle(sid)
    checks.appContainer = true
  } catch {
    // AppContainer 不可用不影响受限令牌档位
  }

  const requested = options.mechanism ?? 'restricted-token'
  const mechanism: SandboxMechanism =
    requested === 'appcontainer' && checks.appContainer
      ? 'appcontainer'
      : checks.restrictedToken && checks.lowIntegrity && checks.jobObject
        ? 'restricted-token'
        : 'none'
  const available = mechanism !== 'none'
  const fellBack = requested === 'appcontainer' && !checks.appContainer && mechanism !== 'none'
  return {
    available,
    supported: true,
    mechanism,
    // 只有 AppContainer 档位隔离网络；受限令牌档位网络未隔离（ADR-0034）
    networkIsolated: mechanism === 'appcontainer',
    checks,
    ...(available
      ? fellBack
        ? { reason: 'sandbox.appcontainer_unavailable' }
        : {}
      : {
          reason:
            requested === 'appcontainer' && !checks.appContainer
              ? 'sandbox.appcontainer_unavailable'
              : 'sandbox.restricted_token_unavailable',
        }),
  }
}
