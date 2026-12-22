/**
 * 命令沙箱（M5-04，ADR-0034）：只约束 `run_command` 与 `start_command` 启动的进程树。
 *
 * - 档位（`profile`）决定文件系统的隔离程度，与权限预设正交：权限预设决定“是否询问”，档位决定
 *   “OS 隔离到什么程度”。
 * - `danger-full-access` 表示默认不在 OS 沙箱中运行命令，可与任意网络策略一并保存为默认值。
 * - 受限令牌档位不能隔离网络：`networkIsolated` 必须如实为 false，界面与事件不得暗示网络已被隔离。
 */
import { z } from 'zod'

/**
 * 沙箱档位：
 * - `read-only`：工作区只读，专用临时目录可写；
 * - `workspace-write`：工作区与专用临时目录可写，其他地方不可写；
 * - `danger-full-access`：不使用 OS 隔离，为产品默认档位。
 */
export const SandboxProfile = z.enum(['read-only', 'workspace-write', 'danger-full-access'])
export type SandboxProfile = z.infer<typeof SandboxProfile>

/** 可保存为默认值的档位（与 `SandboxProfile` 相同）。 */
export const SandboxDefaultProfile = SandboxProfile
export type SandboxDefaultProfile = z.infer<typeof SandboxDefaultProfile>

/**
 * 网络策略：`none` 不授予网络能力；`internet` 允许公网；`private` 允许本地/私网。受限令牌档位不能
 * 执行网络策略，实际是否隔离见 `SandboxExecution.networkIsolated`。Linux（Landlock + seccomp）
 * 只能区分“全部阻断”与“全部放行”，`private` 按不可用处理（ADR-0054）。
 */
export const SandboxNetwork = z.enum(['none', 'internet', 'private', 'allowlist'])
export type SandboxNetwork = z.infer<typeof SandboxNetwork>

/** 网络隔离实际强制级别（ADR-0071，M15-07）。 */
export const SandboxNetworkEnforcement = z.enum([
  'os-blocked',
  'os-proxy-enforced',
  'proxy-env-only',
  'none',
])
export type SandboxNetworkEnforcement = z.infer<typeof SandboxNetworkEnforcement>

export const SandboxPolicy = z.object({
  profile: SandboxProfile,
  network: SandboxNetwork,
  /** `network: 'allowlist'` 时的白名单域名列表（精确域名或 `*.example.com`）。 */
  allowedDomains: z.array(z.string().min(1).max(255)).max(100).optional(),
  /** `network: 'allowlist'` 时主进程本地代理监听的回环端口（供 Seatbelt 强制约束）。 */
  proxyPort: z.number().int().min(1).max(65_535).optional(),
})
export type SandboxPolicy = z.infer<typeof SandboxPolicy>

/**
 * 实际使用的隔离机制：Windows 受限令牌、实验性 AppContainer、macOS Seatbelt、
 * Linux Landlock + seccomp，或未使用沙箱。
 */
export const SandboxMechanism = z.enum([
  'restricted-token',
  'appcontainer',
  'seatbelt',
  'landlock',
  'none',
])
export type SandboxMechanism = z.infer<typeof SandboxMechanism>

/**
 * 一次命令执行实际使用的沙箱。写入 `command.started` / `tool.started` 与终端卡片，旧事件没有这个字段时
 * 按“未知/未启用”展示。
 */
export const SandboxExecution = z.object({
  profile: SandboxProfile,
  network: SandboxNetwork,
  mechanism: SandboxMechanism,
  /** OS 隔离是否生效；false 表示命令以应用用户权限运行。 */
  enforced: z.boolean(),
  /**
   * 这个机制是否隔离网络；受限令牌与 `danger-full-access` 始终为 false。Seatbelt 与
   * Landlock + seccomp 隔离的是 IP 网络，Unix domain socket 不在范围内（ADR-0054）。
   */
  networkIsolated: z.boolean(),
  /** 网络隔离实际强制级别（ADR-0071）。 */
  networkEnforcement: SandboxNetworkEnforcement.optional(),
  /** 未使用沙箱或不可用的原因代码。 */
  reason: z.string().optional(),
})
export type SandboxExecution = z.infer<typeof SandboxExecution>

/** 沙箱能力探测结果（诊断用，不包含项目内容、用户名或凭据）。 */
export const SandboxCapability = z.object({
  /** 所需能力都可用时为 true；其他平台或探测失败为 false。 */
  available: z.boolean(),
  /** 当前平台是否支持命令沙箱（目前支持 Windows 与 macOS）。 */
  supported: z.boolean(),
  mechanism: SandboxMechanism,
  networkIsolated: z.boolean(),
  checks: z.object({
    restrictedToken: z.boolean(),
    lowIntegrity: z.boolean(),
    jobObject: z.boolean(),
    appContainer: z.boolean(),
    seatbelt: z.boolean().optional(),
    landlock: z.boolean().optional(),
    seccomp: z.boolean().optional(),
  }),
  reason: z.string().optional(),
})
export type SandboxCapability = z.infer<typeof SandboxCapability>

/** 沙箱不可用时的行为：默认逐次询问；`deny` 时失败关闭。 */
export const SandboxUnavailableBehavior = z.enum(['deny', 'ask'])
export type SandboxUnavailableBehavior = z.infer<typeof SandboxUnavailableBehavior>

/**
 * 沙箱的当前配置与能力（M5-05）：设置页与诊断包共用。`mechanism` 是用户选择的机制，
 * `capability.mechanism` 是实际可用的机制；两者不同表示已回退（例如 AppContainer 不可用）。
 */
export const SandboxStatus = z.object({
  /** 记录平台，便于诊断区分“没有实现”与“实现不可用”（M6-05）。 */
  platform: z.enum(['win32', 'darwin', 'linux', 'other']),
  mechanism: z.enum(['restricted-token', 'appcontainer', 'seatbelt', 'landlock']),
  policy: SandboxPolicy,
  unavailable: SandboxUnavailableBehavior,
  capability: SandboxCapability,
})
export type SandboxStatus = z.infer<typeof SandboxStatus>

/** 默认策略：不使用 OS 沙箱，并授予网络能力（受限令牌下网络并未隔离，见 ADR-0034）。 */
export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = Object.freeze({
  profile: 'danger-full-access',
  network: 'internet',
})

/** 默认档位与网络策略（设置中没有保存时使用）。 */
export const DEFAULT_SANDBOX_PROFILE: SandboxDefaultProfile = 'danger-full-access'
export const DEFAULT_SANDBOX_NETWORK: SandboxNetwork = 'internet'

/** 沙箱创建失败时默认逐次询问。 */
export const DEFAULT_SANDBOX_UNAVAILABLE: SandboxUnavailableBehavior = 'ask'

/** 升级前写入 `settings.json` 的工厂默认档位。 */
export const LEGACY_DEFAULT_SANDBOX_PROFILE: SandboxDefaultProfile = 'workspace-write'
/** 升级前写入 `settings.json` 的工厂默认网络策略。 */
export const LEGACY_DEFAULT_SANDBOX_NETWORK: SandboxNetwork = 'none'
/** 升级前写入 `settings.json` 的工厂默认不可用行为。 */
export const LEGACY_DEFAULT_SANDBOX_UNAVAILABLE: SandboxUnavailableBehavior = 'deny'

const legacySandboxDefaults = (
  profile: SandboxDefaultProfile | undefined,
  network: SandboxNetwork | undefined,
  unavailable: SandboxUnavailableBehavior | undefined,
): boolean =>
  (profile ?? LEGACY_DEFAULT_SANDBOX_PROFILE) === LEGACY_DEFAULT_SANDBOX_PROFILE &&
  (network ?? LEGACY_DEFAULT_SANDBOX_NETWORK) === LEGACY_DEFAULT_SANDBOX_NETWORK &&
  (unavailable ?? LEGACY_DEFAULT_SANDBOX_UNAVAILABLE) === LEGACY_DEFAULT_SANDBOX_UNAVAILABLE

/**
 * 从 `settings.json` 读出沙箱相关字段。若仍是旧版本的工厂默认组合，视为未设置，以便沿用新的默认值。
 */
export function normalizeStoredSandboxSettings(stored: {
  readonly sandboxProfile?: unknown
  readonly sandboxNetwork?: unknown
  readonly sandboxUnavailable?: unknown
}): {
  sandboxProfile: SandboxDefaultProfile | undefined
  sandboxNetwork: SandboxNetwork | undefined
  sandboxUnavailable: SandboxUnavailableBehavior | undefined
} {
  const sandboxProfile = SandboxDefaultProfile.safeParse(stored.sandboxProfile).success
    ? SandboxDefaultProfile.parse(stored.sandboxProfile)
    : undefined
  const sandboxNetwork = SandboxNetwork.safeParse(stored.sandboxNetwork).success
    ? SandboxNetwork.parse(stored.sandboxNetwork)
    : undefined
  const sandboxUnavailable = SandboxUnavailableBehavior.safeParse(stored.sandboxUnavailable).success
    ? SandboxUnavailableBehavior.parse(stored.sandboxUnavailable)
    : undefined
  if (legacySandboxDefaults(sandboxProfile, sandboxNetwork, sandboxUnavailable)) {
    return { sandboxProfile: undefined, sandboxNetwork: undefined, sandboxUnavailable: undefined }
  }
  return { sandboxProfile, sandboxNetwork, sandboxUnavailable }
}

/** 由策略与能力探测得出实际执行描述。 */
export function sandboxExecution(
  policy: SandboxPolicy,
  capability: Pick<SandboxCapability, 'available' | 'mechanism' | 'networkIsolated' | 'reason'>,
): SandboxExecution {
  if (policy.profile === 'danger-full-access') {
    return {
      profile: policy.profile,
      network: policy.network,
      mechanism: 'none',
      enforced: false,
      networkIsolated: false,
      reason: 'sandbox.full_access',
    }
  }
  if (!capability.available || capability.mechanism === 'none') {
    return {
      profile: policy.profile,
      network: policy.network,
      mechanism: 'none',
      enforced: false,
      networkIsolated: false,
      reason: capability.reason ?? 'sandbox.unavailable',
    }
  }
  return {
    profile: policy.profile,
    network: policy.network,
    mechanism: capability.mechanism,
    enforced: true,
    networkIsolated: capability.networkIsolated,
  }
}
