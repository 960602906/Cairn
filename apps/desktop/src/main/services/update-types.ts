/** 自动更新服务的类型（M11-06 从 update-service.ts 拆出）。 */
import type {
  SettingsPatch,
  UpdateBackupInfo,
  UpdateChannel,
  UpdateDiagnostics,
  UpdateDisabledReason,
  UpdateError,
  UpdateProgress,
  UpdateStatus,
} from '@cairn/protocol'
import type { UpdateBackupOptions } from './update-backup.js'
import type { SignatureVerifier } from './update-signature.js'

export interface UpdateInfoLike {
  readonly version: string
  readonly releaseDate?: string | undefined
  readonly stagingPercentage?: number | undefined
  readonly files?: readonly { readonly size?: number | undefined }[] | undefined
}

export interface UpdateCheckOutcome {
  readonly isUpdateAvailable: boolean
  readonly info: UpdateInfoLike
}

export interface UpdateProgressInfo {
  readonly percent?: number
  readonly transferred?: number
  readonly total?: number
  readonly bytesPerSecond?: number
}

/**
 * 更新源（ADR-0036）。
 *
 * - `generic`：公开只读 HTTPS 目录，直接读取 `latest.yml` / `beta.yml`；
 * - `github`：公开仓库的 GitHub Releases。`electron-updater` 的 GitHub provider 只读公开的
 *   Atom feed 与 `releases/download/<tag>/`，不需要 API 令牌，因此仍然满足“客户端无凭据”。
 */
export type UpdateSource =
  | { readonly kind: 'generic'; readonly url: string }
  | {
      readonly kind: 'github'
      readonly owner: string
      readonly repo: string
      /** 归一化后的公开地址，用于状态与诊断。 */
      readonly url: string
    }

/** 对 electron-updater 的最小适配层；测试注入假实现。 */
export interface UpdaterAdapter {
  configure(input: {
    readonly source: UpdateSource
    readonly channel: UpdateChannel
    readonly allowDevelopment: boolean
  }): void | Promise<void>
  check(): Promise<UpdateCheckOutcome | null>
  download(): Promise<readonly string[]>
  cancel(): void
  quitAndInstall(): void
  onProgress(listener: (progress: UpdateProgressInfo) => void): void
}

export interface UpdateBusyState {
  /** 已启动宿主或正在运行的会话。 */
  readonly runningSessions: number
  readonly pendingApprovals: number
  readonly restoringCheckpoints: number
}

export interface UpdateSettings {
  get(): {
    readonly updateAutoCheck?: boolean | undefined
    readonly updateLastCheckedAt?: number | undefined
    readonly updateSkippedVersion?: string | undefined
  }
  update(patch: SettingsPatch): unknown
}

export interface UpdateServiceOptions {
  readonly currentVersion: string
  /** 构建通道；设置中没有选择通道时使用。 */
  readonly buildChannel: UpdateChannel
  readonly packaged: boolean
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly settings: UpdateSettings
  /**
   * 公开只读更新源；来自 `CAIRN_UPDATE_URL`。可以是 HTTPS 静态目录，也可以是
   * `https://github.com/<owner>/<repo>`（公开仓库的 GitHub Releases）。
   */
  readonly sourceUrl?: string | undefined
  /** 发布者完整 DN；来自 `CAIRN_UPDATE_PUBLISHER`。 */
  readonly publisherName?: string | undefined
  /** 测试或本地打包验证用；正式构建不允许在开发模式启用。 */
  readonly allowDevelopment?: boolean
  readonly backup: Omit<UpdateBackupOptions, 'now'>
  /** 下载目录所在卷；用于安装前磁盘检查。 */
  readonly dataDir: string
  readonly freeBytes?: (directory: string) => number | undefined
  readonly diskMarginBytes?: number
  readonly isBusy?: () => UpdateBusyState
  readonly verifier?: SignatureVerifier
  readonly createUpdater?: (input: {
    readonly verifier: SignatureVerifier
  }) => Promise<UpdaterAdapter>
  readonly now?: () => number
  readonly schedule?: (fn: () => void, ms: number) => unknown
  readonly cancelSchedule?: (handle: unknown) => void
  readonly onStatus?: (status: UpdateStatus) => void
  readonly onError?: (error: unknown) => void
  readonly logger?: (message: string) => void
}

export interface UpdateService {
  status(): UpdateStatus
  check(params?: { readonly force?: boolean | undefined }): Promise<UpdateStatus>
  download(): Promise<UpdateStatus>
  install(): Promise<UpdateStatus>
  cancel(): Promise<UpdateStatus>
  /** 设置变化后重新读取自动检查开关并刷新状态。 */
  applySettings(): UpdateStatus
  subscribe(listener: (status: UpdateStatus) => void): () => void
  start(): void
  stop(): void
  diagnostics(): UpdateDiagnostics
}

export interface Configuration {
  readonly enabled: boolean
  readonly disabledReason?: UpdateDisabledReason
  readonly source?: UpdateSource
  readonly channel: UpdateChannel
  readonly publisherName?: string
  readonly autoCheck: boolean
  /** 只有 Windows 支持原地下载、校验并重启安装；macOS / Linux 只检查版本。 */
  readonly installable: boolean
  /** 手动下载页；启用更新时提供。 */
  readonly releaseUrl?: string
}

export interface InternalState {
  phase: UpdateStatus['phase']
  availableVersion?: string | undefined
  releaseDate?: number | undefined
  progress?: UpdateProgress | undefined
  error?: UpdateError | undefined
  backupPath?: string | undefined
  signatureVerified: boolean
  stagingPercentage?: number | undefined
  lastCheckedAt?: number | undefined
}
