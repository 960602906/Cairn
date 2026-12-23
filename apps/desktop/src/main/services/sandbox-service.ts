/**
 * 命令沙箱服务（M5-04，ADR-0034；M15-07 域名白名单代理）：解析设置、探测能力、给出宿主与后台命令使用的执行器。
 *
 * - 默认档位 `danger-full-access`、网络 `internet`、不可用时逐次询问；各档位均可保存为默认值。
 * - 能力只探测一次（启动后），结果写入诊断；非 Windows 平台标记为“不支持”，M5 不改变现有命令语义。
 * - AppContainer 仅作为实验机制（`CAIRN_SANDBOX_MECHANISM=appcontainer`）；默认使用受限令牌。
 * - `network: 'allowlist'` 时按需启动 `127.0.0.1:0` 本地过滤代理，并把 `proxyPort` / 代理环境变量注入沙箱命令。
 */
import { createHash } from 'node:crypto'
import {
  appContainerName,
  createSandboxRunner,
  loadSandboxNativeApi,
  probeCapability,
  sandboxPlatformSupport,
  type SandboxCapability,
  type SandboxNativeApi,
  type SandboxPolicy,
  type SandboxRunner,
  type SandboxUnavailableBehavior,
} from '@cairn/shell'
import {
  DEFAULT_SANDBOX_NETWORK,
  DEFAULT_SANDBOX_PROFILE,
  DEFAULT_SANDBOX_UNAVAILABLE,
  EVENT_SCHEMA_VERSION,
  EventTypes,
  sandboxExecution,
  type SandboxExecution,
  type SandboxStatus,
  type Settings,
} from '@cairn/protocol'
import type { SessionEventService } from './event-service.js'
import {
  startSandboxNetworkProxy,
  type SandboxNetworkBlockedEvent,
  type SandboxNetworkProxy,
} from './sandbox-network-proxy.js'

export type SandboxMechanismPreference =
  'restricted-token' | 'appcontainer' | 'seatbelt' | 'landlock'

export interface SandboxHostInit {
  readonly policy: SandboxPolicy
  readonly capability: SandboxCapability
  readonly unavailable: SandboxUnavailableBehavior
  readonly appContainerName?: string
  /** 沙箱命令注入的代理环境变量（M15-07）；已含随机令牌，日志勿原样输出。 */
  readonly proxyEnv?: Readonly<Record<string, string>>
}

export type SandboxDiagnostics = SandboxStatus

export interface SandboxNetworkAuditContext {
  readonly sessionId: string
  readonly runId: string
}

export interface SandboxServiceOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly settings: () => Settings
  /** 稳定的安装标识（应用标识 + 数据目录等）；只用于生成 AppContainer 名称的摘要。 */
  readonly identity: string
  /** Linux 沙箱包装器的绝对路径（ADR-0054）；缺省按可执行文件旁的 `bin` 目录解析。 */
  readonly linuxSandboxPath?: string
  readonly events?: Pick<SessionEventService, 'publish'>
  /** 测试用：替换能力探测。 */
  readonly probe?: (mechanism: SandboxMechanismPreference) => Promise<SandboxCapability>
  /** 测试用：替换执行器创建。 */
  readonly createRunner?: (options: {
    readonly mechanism: SandboxMechanismPreference
    readonly capability: SandboxCapability
    readonly appContainerName?: string
  }) => Promise<SandboxRunner>
  /** 测试用：替换本地 API 加载（清理 AppContainer 配置时使用）。 */
  readonly api?: (platform: NodeJS.Platform) => Promise<SandboxNativeApi | undefined>
  readonly startProxy?: typeof startSandboxNetworkProxy
  readonly onError?: (error: unknown) => void
}

export interface SandboxService {
  /** 当前设置解析出的策略（默认 `danger-full-access` + `internet`）。 */
  policy(): SandboxPolicy
  unavailable(): SandboxUnavailableBehavior
  capability(): Promise<SandboxCapability>
  execution(): Promise<SandboxExecution>
  /** 宿主初始化用；AppContainer 档位带上配置名。 */
  hostInit(): Promise<SandboxHostInit>
  /** 后台命令用；能力不可用时为 undefined（宿主已按守卫审批或拒绝）。 */
  forCommands(audit?: SandboxNetworkAuditContext): Promise<
    | {
        readonly runner: SandboxRunner
        readonly policy: SandboxPolicy
        readonly proxyEnv?: Readonly<Record<string, string>>
      }
    | undefined
  >
  diagnostics(): Promise<SandboxDiagnostics>
  /** 删除实验性 AppContainer 配置；默认档位与运行中的命令不受影响。 */
  cleanup(): Promise<void>
  /** 应用退出时关闭本地网络代理。 */
  shutdown(): Promise<void>
}

export function createSandboxService(options: SandboxServiceOptions): SandboxService {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const mechanism: SandboxMechanismPreference =
    platform === 'darwin'
      ? 'seatbelt'
      : platform === 'linux'
        ? 'landlock'
        : env['CAIRN_SANDBOX_MECHANISM'] === 'appcontainer'
          ? 'appcontainer'
          : 'restricted-token'
  const name =
    mechanism === 'appcontainer'
      ? appContainerName(
          createHash('sha256').update(`${options.identity}|${mechanism}`).digest('hex'),
        )
      : undefined

  let capabilityPromise: Promise<SandboxCapability> | undefined
  let runnerPromise: Promise<SandboxRunner> | undefined
  let proxy: SandboxNetworkProxy | undefined
  let proxyPromise: Promise<SandboxNetworkProxy | undefined> | undefined
  let auditContext: SandboxNetworkAuditContext | undefined

  const capability = (): Promise<SandboxCapability> => {
    capabilityPromise ??= (options.probe ?? defaultProbe)(mechanism).catch((error: unknown) => {
      options.onError?.(error)
      return unsupportedProbeResult(platform)
    })
    return capabilityPromise
  }

  const runner = (): Promise<SandboxRunner> => {
    runnerPromise ??= (async () => {
      const create = options.createRunner ?? defaultCreateRunner
      return create({
        mechanism,
        capability: await capability(),
        ...(name ? { appContainerName: name } : {}),
      })
    })().catch((error: unknown) => {
      runnerPromise = undefined
      options.onError?.(error)
      throw error
    })
    return runnerPromise
  }

  const publishBlocked = (event: SandboxNetworkBlockedEvent) => {
    const ctx = auditContext
    if (!ctx || !options.events) return
    try {
      options.events.publish([
        {
          v: EVENT_SCHEMA_VERSION,
          sessionId: ctx.sessionId,
          runId: ctx.runId,
          ts: Date.now(),
          type: EventTypes.SANDBOX_NETWORK_BLOCKED,
          payload: {
            host: event.host,
            port: event.port,
            method: event.method,
            reason: event.reason,
          },
        },
      ])
    } catch (error) {
      options.onError?.(error)
    }
  }

  const ensureProxy = (): Promise<SandboxNetworkProxy | undefined> => {
    const settings = options.settings()
    const profile = settings.sandboxProfile ?? DEFAULT_SANDBOX_PROFILE
    const network = settings.sandboxNetwork ?? DEFAULT_SANDBOX_NETWORK
    if (profile === 'danger-full-access' || network !== 'allowlist') {
      return Promise.resolve(undefined)
    }
    if (proxy) return Promise.resolve(proxy)
    proxyPromise ??= (async () => {
      try {
        const start = options.startProxy ?? startSandboxNetworkProxy
        proxy = await start({
          allowedDomains: () => options.settings().sandboxAllowedDomains ?? [],
          onBlocked: publishBlocked,
        })
        return proxy
      } catch (error) {
        options.onError?.(error)
        return undefined
      }
    })()
    return proxyPromise
  }

  const buildPolicy = async (): Promise<SandboxPolicy> => {
    const settings = options.settings()
    const base: SandboxPolicy = {
      profile: settings.sandboxProfile ?? DEFAULT_SANDBOX_PROFILE,
      network: settings.sandboxNetwork ?? DEFAULT_SANDBOX_NETWORK,
      ...(settings.sandboxAllowedDomains && settings.sandboxAllowedDomains.length > 0
        ? { allowedDomains: [...settings.sandboxAllowedDomains] }
        : {}),
    }
    if (base.profile === 'danger-full-access' || base.network !== 'allowlist') return base
    const liveProxy = await ensureProxy()
    return liveProxy === undefined ? base : { ...base, proxyPort: liveProxy.port }
  }

  const policy = (): SandboxPolicy => {
    const settings = options.settings()
    const base: SandboxPolicy = {
      profile: settings.sandboxProfile ?? DEFAULT_SANDBOX_PROFILE,
      network: settings.sandboxNetwork ?? DEFAULT_SANDBOX_NETWORK,
      ...(settings.sandboxAllowedDomains && settings.sandboxAllowedDomains.length > 0
        ? { allowedDomains: [...settings.sandboxAllowedDomains] }
        : {}),
      ...(proxy ? { proxyPort: proxy.port } : {}),
    }
    return base
  }

  const proxyEnv = async (): Promise<Record<string, string> | undefined> => {
    const live = await ensureProxy()
    return live?.env()
  }

  const defaultProbe = (preference: SandboxMechanismPreference) =>
    probeCapability({
      platform,
      mechanism: preference,
      ...(options.linuxSandboxPath ? { linuxSandboxPath: options.linuxSandboxPath } : {}),
    })

  const defaultCreateRunner = (input: {
    readonly mechanism: SandboxMechanismPreference
    readonly capability: SandboxCapability
    readonly appContainerName?: string
  }) =>
    createSandboxRunner({
      platform,
      env,
      mechanism: input.mechanism,
      capability: input.capability,
      ...(input.appContainerName ? { appContainer: { name: input.appContainerName } } : {}),
      ...(options.linuxSandboxPath ? { linuxSandboxPath: options.linuxSandboxPath } : {}),
    })

  return {
    policy,
    unavailable: () => options.settings().sandboxUnavailable ?? DEFAULT_SANDBOX_UNAVAILABLE,
    capability,
    async execution() {
      return sandboxExecution(await buildPolicy(), await capability())
    },
    async hostInit() {
      const built = await buildPolicy()
      const envVars = await proxyEnv()
      return {
        policy: built,
        capability: await capability(),
        unavailable: options.settings().sandboxUnavailable ?? DEFAULT_SANDBOX_UNAVAILABLE,
        ...(name ? { appContainerName: name } : {}),
        ...(envVars ? { proxyEnv: envVars } : {}),
      }
    },
    async forCommands(audit) {
      auditContext = audit
      const probed = await capability()
      if (!probed.available || probed.mechanism === 'none') return undefined
      const built = await buildPolicy()
      const envVars = await proxyEnv()
      return {
        runner: await runner(),
        policy: built,
        ...(envVars ? { proxyEnv: envVars } : {}),
      }
    },
    async diagnostics() {
      return {
        platform: diagnosticsPlatform(platform),
        mechanism,
        policy: await buildPolicy(),
        unavailable: options.settings().sandboxUnavailable ?? DEFAULT_SANDBOX_UNAVAILABLE,
        capability: await capability(),
      }
    },
    async cleanup() {
      if (!name) return
      const api = await (options.api ?? loadSandboxNativeApi)(platform)
      api?.deleteAppContainer(name)
    },
    async shutdown() {
      const closing = proxy
      proxy = undefined
      proxyPromise = undefined
      if (closing) await closing.close()
    },
  }
}

/** 诊断包只记录粗粒度平台（M6-05）；其他平台归为 `other`。 */
function diagnosticsPlatform(platform: NodeJS.Platform): SandboxStatus['platform'] {
  switch (platform) {
    case 'win32':
    case 'darwin':
    case 'linux':
      return platform
    default:
      return 'other'
  }
}

/** 探测异常时的保守结果：不声称支持，也不影响应用启动。 */
function unsupportedProbeResult(platform: NodeJS.Platform): SandboxCapability {
  return {
    available: false,
    supported: sandboxPlatformSupport(platform).supported,
    mechanism: 'none',
    networkIsolated: false,
    checks: {
      restrictedToken: false,
      lowIntegrity: false,
      jobObject: false,
      appContainer: false,
      ...(platform === 'darwin' ? { seatbelt: false } : {}),
      ...(platform === 'linux' ? { landlock: false, seccomp: false } : {}),
    },
    reason: 'sandbox.probe_failed',
  }
}
