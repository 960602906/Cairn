/**
 * 应用设置（M0-15d，架构 §14.1、§16.1、§19；M1-04a 加入模型配置）。只由主进程读写。
 *
 * - 界面语言、默认模型等保存在数据目录的 `settings.json`；模型提供方配置保存在数据库的
 *   `provider_configs` 表中（`ProviderStore`），两者一起经 `settings.get` / `settings.update` 读写。
 *   配置中只有凭据引用，没有 Key。
 * - 没有保存过的项取默认值：语言按系统语言检测（首次启动跟随系统，非中文默认英文）。
 * - 文件不存在、不是 JSON 或字段无效时按默认值处理，不阻止应用启动；文件中的未知字段原样保留，
 *   旧版本应用不会丢掉新版本写入的设置。
 * - 权限模式（M1-10c）保存在 `settings.json`；没有设置或无效时按“完全访问”，`settings.get` 中不出现。
 * - 自定义说明（M1-13b）保存在 `settings.json`；空字符串、只有空白或 null 清除。启动宿主时经 `host.init`
 *   下发，已在运行的宿主不受影响。shell 偏好（M2-09）同样在启动宿主时下发。
 * - 默认模型必须是已配置的模型，否则报 `settings.invalid_default_model`；更新提供方后默认模型
 *   不再存在时一并清除。文件中的默认模型无效时视为没有设置。
 * - 目标判定模型（ADR-0047）同理：必须是已配置的模型，否则报 `settings.invalid_goal_judge_model`；
 *   没有设置时跟随会话模型。
 * - 是否允许 Agent 自动记忆（M7-03）保存为 `agentAutoMemory`：默认关闭（省略），
 *   只对 `memory.write = "auto"` 的 Agent 有效；关闭时它们写入的记忆也退回待确认。
 * - 首次运行说明是否看过（M5-09）保存为 `onboardingSeen`：没有设置或不是 `true` 时返回
 *   `false`，界面显示一次欢迎页；关闭后写入 `true`，写 `false` 会清除保存值。
 * - 先写临时文件再改名替换，写入中途退出不会留下半个文件。写入失败报 `settings.write_failed`，
 *   设置（包括提供方配置）保持更新前的状态。
 *
 * 不依赖 Electron：系统语言由调用方传入。
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostModelConfig } from '@cairn/core'
import { resolveLocale } from '@cairn/i18n'
import {
  ModelRef,
  PermissionMode,
  RpcError,
  Settings,
  ShellPreference,
  Theme,
  normalizeStoredSandboxSettings,
  type HostModelConfig,
  type ProviderConfig,
  type SandboxDefaultProfile,
  type SandboxNetwork,
  type SandboxUnavailableBehavior,
  type SettingsPatch as ProtocolSettingsPatch,
} from '@cairn/protocol'
import type { ProviderStore, Storage } from '@cairn/storage'

export const SettingsErrorCode = {
  WriteFailed: 'settings.write_failed',
  /** 默认模型不在已配置的提供方与模型中。 */
  InvalidDefaultModel: 'settings.invalid_default_model',
  /** 目标判定模型不在已配置的提供方与模型中。 */
  InvalidGoalJudgeModel: 'settings.invalid_goal_judge_model',
  /** 会话的模型不在提供方配置中（提供方还在，模型被删除了）。 */
  UnknownModel: 'session.unknown_model',
} as const

export interface SettingsServiceOptions {
  readonly file: string
  /** 提供方配置的存储；更新时与设置文件一起提交。 */
  readonly storage: { readonly providers: ProviderStore } & Pick<Storage, 'transaction'>
  /** 系统首选语言列表；用到默认语言时才调用（Electron 的语言接口需要在 `ready` 之后使用）。 */
  readonly systemLocales: () => readonly string[]
  /** 设置文件无法读取、解析或写入时调用（文件不存在不算）。 */
  readonly onError?: (error: unknown) => void
}

/** 要更新的设置项；值为 undefined 的项不改动，`defaultModel` 为 null 时清除。 */
export type SettingsPatch = {
  readonly [K in keyof ProtocolSettingsPatch]?: ProtocolSettingsPatch[K]
}

export interface SettingsService {
  get(): Settings
  update(patch: SettingsPatch): Settings
  /** 按 id 查找提供方配置。 */
  provider(providerId: string): ProviderConfig | undefined
  /** 模型是否已配置。 */
  hasModel(model: ModelRef): boolean
  /**
   * 启动宿主时用的模型配置（M1-04b）。提供方没有配置时为 undefined（如 FakeRuntime 的模型）；
   * 提供方存在而模型不在其中时报 `session.unknown_model`。
   */
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  /** 模型所属提供方的凭据引用；提供方没有配置或不需要 Key 时为 undefined。 */
  credentialRef(model: ModelRef): string | undefined
  /** 当前的权限模式（M1-10c）；没有设置时为“完全访问”。 */
  permissionMode(): PermissionMode
  /** 用户的自定义说明（M1-13b）；没有设置时为 undefined。 */
  instructions(): string | undefined
  /** 命令执行使用的 shell（M2-09）；没有设置时为 undefined（按 `auto`）。 */
  shell(): ShellPreference | undefined
}

/** 没有设置权限模式时使用的模式。 */
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'full-access'

type Stored = Readonly<Record<string, unknown>>

const isRecord = (value: unknown): value is Stored =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function readStored(file: string, onError: ((error: unknown) => void) | undefined): Stored {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onError?.(error)
    return {}
  }
  try {
    const value: unknown = JSON.parse(text)
    if (isRecord(value)) return value
    onError?.(new Error('settings file is not a JSON object'))
  } catch (error) {
    onError?.(error)
  }
  return {}
}

const modelIn = (providers: readonly ProviderConfig[], model: ModelRef): boolean =>
  providers.some((p) => p.id === model.providerId && p.models.some((m) => m.id === model.modelId))

export function createSettingsService(options: SettingsServiceOptions): SettingsService {
  const { file, storage, systemLocales } = options
  let stored = readStored(file, options.onError)

  /** 文件中的模型引用；格式无效或不在配置中时为 undefined。 */
  const storedDefaultModel = (providers: readonly ProviderConfig[]): ModelRef | undefined => {
    const parsed = ModelRef.safeParse(stored['defaultModel'])
    return parsed.success && modelIn(providers, parsed.data) ? parsed.data : undefined
  }

  const storedGoalJudgeModel = (providers: readonly ProviderConfig[]): ModelRef | undefined => {
    const parsed = ModelRef.safeParse(stored['goalJudgeModel'])
    return parsed.success && modelIn(providers, parsed.data) ? parsed.data : undefined
  }

  const providerIn = (providers: readonly ProviderConfig[], ref: ModelRef): boolean =>
    providers.some((provider) => provider.id === ref.providerId)

  const storedMemoryEmbeddingModel = (
    providers: readonly ProviderConfig[],
  ): ModelRef | undefined => {
    const parsed = ModelRef.safeParse(stored['memoryEmbeddingModel'])
    return parsed.success && providerIn(providers, parsed.data) ? parsed.data : undefined
  }

  const storedMode = (): PermissionMode | undefined => {
    const parsed = PermissionMode.safeParse(stored['permissionMode'])
    return parsed.success ? parsed.data : undefined
  }

  const storedInstructions = (): string | undefined => {
    const parsed = Settings.shape.instructions.safeParse(stored['instructions'])
    return parsed.success ? parsed.data : undefined
  }

  const storedTheme = (): Theme | undefined => {
    const parsed = Theme.safeParse(stored['theme'])
    if (!parsed.success) return undefined
    const theme = parsed.data
    // Prism 套装是一等主题，原样保留。
    if (theme.startsWith('prism-')) return theme
    // 旧版本保存的五套彩色配色（以及旧“石墨”）按明暗归到浅色 / 深色。
    if (theme === 'paper' || theme === 'tundra') return 'light'
    if (theme !== 'system' && theme !== 'light') return 'dark'
    return theme
  }

  const storedShell = (): ShellPreference | undefined => {
    const parsed = ShellPreference.safeParse(stored['shell'])
    return parsed.success ? parsed.data : undefined
  }

  const storedSandbox = (): {
    sandboxProfile: SandboxDefaultProfile | undefined
    sandboxNetwork: SandboxNetwork | undefined
    sandboxUnavailable: SandboxUnavailableBehavior | undefined
  } =>
    normalizeStoredSandboxSettings({
      sandboxProfile: stored['sandboxProfile'],
      sandboxNetwork: stored['sandboxNetwork'],
      sandboxUnavailable: stored['sandboxUnavailable'],
    })

  const storedUpdateLastCheckedAt = (): number | undefined => {
    const value = stored['updateLastCheckedAt']
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
  }

  const storedUpdateSkippedVersion = (): string | undefined => {
    const parsed = Settings.shape.updateSkippedVersion.safeParse(stored['updateSkippedVersion'])
    return parsed.success ? parsed.data : undefined
  }

  const storedUpdateInstalledVersion = (): string | undefined => {
    const parsed = Settings.shape.updateInstalledVersion.safeParse(stored['updateInstalledVersion'])
    return parsed.success ? parsed.data : undefined
  }

  /** “硬件加速”只有显式 false 才关闭；默认开启。 */
  const storedHardwareAcceleration = (): boolean | undefined =>
    stored['hardwareAcceleration'] === false ? false : undefined

  /** “提示建议”只有显式 false 才关闭；默认开启。 */
  const storedPromptSuggestions = (): boolean | undefined =>
    stored['promptSuggestions'] === false ? false : undefined

  const storedMcpToolLoadingMode = () => {
    const parsed = Settings.shape.mcpToolLoadingMode.safeParse(stored['mcpToolLoadingMode'])
    return parsed.success && parsed.data !== 'auto' ? parsed.data : undefined
  }

  const storedMcpLazyLoadThreshold = (): number | undefined => {
    const parsed = Settings.shape.mcpLazyLoadThreshold.safeParse(stored['mcpLazyLoadThreshold'])
    return parsed.success && parsed.data !== 15 ? parsed.data : undefined
  }

  const storedPluginCatalogUrl = (): string | undefined => {
    const parsed = Settings.shape.pluginCatalogUrl.safeParse(stored['pluginCatalogUrl'])
    return parsed.success ? parsed.data : undefined
  }

  const storedSafetyClassifierModel = (
    providers: readonly ProviderConfig[],
  ): ModelRef | undefined => {
    const parsed = ModelRef.safeParse(stored['safetyClassifierModel'])
    return parsed.success && modelIn(providers, parsed.data) ? parsed.data : undefined
  }
  const storedSmartAutoTimeoutMs = (): number | undefined => {
    const raw = stored['smartAutoTimeoutMs']
    return typeof raw === 'number' &&
      Number.isInteger(raw) &&
      raw >= 1_000 &&
      raw <= 30_000 &&
      raw !== 8_000
      ? raw
      : undefined
  }

  const storedSandboxAllowedDomains = (): string[] | undefined => {
    const raw = stored['sandboxAllowedDomains']
    if (!Array.isArray(raw)) return undefined
    const cleaned = raw.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    return cleaned.length > 0 ? cleaned : undefined
  }

  const current = (): Settings => {
    const providers = storage.providers.list()
    const defaultModel = storedDefaultModel(providers)
    const goalJudgeModel = storedGoalJudgeModel(providers)
    const memoryEmbeddingModel = storedMemoryEmbeddingModel(providers)
    const safetyClassifierModel = storedSafetyClassifierModel(providers)
    const smartAutoTimeoutMs = storedSmartAutoTimeoutMs()
    const sandboxAllowedDomains = storedSandboxAllowedDomains()
    const permissionMode = storedMode()
    const instructions = storedInstructions()
    const theme = storedTheme()
    const shell = storedShell()
    const { sandboxProfile, sandboxNetwork, sandboxUnavailable } = storedSandbox()
    const updateLastCheckedAt = storedUpdateLastCheckedAt()
    const updateSkippedVersion = storedUpdateSkippedVersion()
    const updateInstalledVersion = storedUpdateInstalledVersion()
    const hardwareAcceleration = storedHardwareAcceleration()
    const promptSuggestions = storedPromptSuggestions()
    const mcpToolLoadingMode = storedMcpToolLoadingMode()
    const mcpLazyLoadThreshold = storedMcpLazyLoadThreshold()
    const pluginCatalogUrl = storedPluginCatalogUrl()
    return {
      locale: resolveLocale(stored['locale'], systemLocales()),
      providers,
      ...(defaultModel ? { defaultModel } : {}),
      ...(goalJudgeModel ? { goalJudgeModel } : {}),
      ...(memoryEmbeddingModel ? { memoryEmbeddingModel } : {}),
      ...(safetyClassifierModel ? { safetyClassifierModel } : {}),
      ...(smartAutoTimeoutMs !== undefined ? { smartAutoTimeoutMs } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(instructions ? { instructions } : {}),
      ...(theme ? { theme } : {}),
      ...(shell ? { shell } : {}),
      ...(sandboxProfile ? { sandboxProfile } : {}),
      ...(sandboxNetwork ? { sandboxNetwork } : {}),
      ...(sandboxAllowedDomains ? { sandboxAllowedDomains } : {}),
      ...(sandboxUnavailable ? { sandboxUnavailable } : {}),
      ...(updateLastCheckedAt !== undefined ? { updateLastCheckedAt } : {}),
      ...(updateSkippedVersion ? { updateSkippedVersion } : {}),
      ...(updateInstalledVersion ? { updateInstalledVersion } : {}),
      ...(stored['sessionBrief'] === false ? { sessionBrief: false } : {}),
      ...(stored['activityNotifications'] === false ? { activityNotifications: false } : {}),
      ...(stored['updateAutoCheck'] === false ? { updateAutoCheck: false } : {}),
      ...(stored['agentAutoMemory'] === true ? { agentAutoMemory: true } : {}),
      ...(stored['generateFromChat'] === false ? { generateFromChat: false } : {}),
      ...(stored['allowSensitiveMemory'] === true ? { allowSensitiveMemory: true } : {}),
      ...(stored['gitGravatars'] === true ? { gitGravatars: true } : {}),
      ...(hardwareAcceleration === false ? { hardwareAcceleration: false } : {}),
      ...(promptSuggestions === false ? { promptSuggestions: false } : {}),
      ...(stored['lspAutoStartOnEdit'] === true ? { lspAutoStartOnEdit: true } : {}),
      ...(mcpToolLoadingMode ? { mcpToolLoadingMode } : {}),
      ...(mcpLazyLoadThreshold !== undefined ? { mcpLazyLoadThreshold } : {}),
      ...(pluginCatalogUrl ? { pluginCatalogUrl } : {}),
      onboardingSeen: stored['onboardingSeen'] === true,
    }
  }

  const writeFile = (next: Stored) => {
    const temp = `${file}.tmp`
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    renameSync(temp, file)
  }

  return {
    get: current,

    update(patch) {
      const providers = patch.providers ?? storage.providers.list()
      const requireModel = (model: ModelRef | null | undefined, code: string): void => {
        if (model && !modelIn(providers, model)) {
          throw new RpcError(code, { providerId: model.providerId, modelId: model.modelId })
        }
      }
      requireModel(patch.defaultModel, SettingsErrorCode.InvalidDefaultModel)
      requireModel(patch.goalJudgeModel, SettingsErrorCode.InvalidGoalJudgeModel)
      if (patch.memoryEmbeddingModel && !providerIn(providers, patch.memoryEmbeddingModel)) {
        throw new RpcError(SettingsErrorCode.InvalidDefaultModel, {
          providerId: patch.memoryEmbeddingModel.providerId,
          modelId: patch.memoryEmbeddingModel.modelId,
        })
      }

      const next: Record<string, unknown> = { ...stored }
      // ADR-0058 的外部终端已移除；旧设置文件里的字段在下次写入时清理。
      delete next['externalTerminal']
      delete next['externalTerminalCommand']
      // 目标预算已移除；旧设置文件里的字段在下次写入时清理。
      delete next['goalTokenBudget']
      if (patch.locale !== undefined) next['locale'] = patch.locale
      if (patch.defaultModel !== undefined) next['defaultModel'] = patch.defaultModel ?? undefined
      if (patch.goalJudgeModel !== undefined) {
        next['goalJudgeModel'] = patch.goalJudgeModel ?? undefined
      }
      if (patch.memoryEmbeddingModel !== undefined) {
        next['memoryEmbeddingModel'] = patch.memoryEmbeddingModel ?? undefined
      }
      if (patch.safetyClassifierModel !== undefined) {
        next['safetyClassifierModel'] = patch.safetyClassifierModel ?? undefined
      }
      if (patch.smartAutoTimeoutMs !== undefined) {
        next['smartAutoTimeoutMs'] =
          patch.smartAutoTimeoutMs === null || patch.smartAutoTimeoutMs === 8_000
            ? undefined
            : patch.smartAutoTimeoutMs
      }
      if (patch.permissionMode !== undefined) next['permissionMode'] = patch.permissionMode
      if (patch.theme !== undefined) next['theme'] = patch.theme
      if (patch.shell !== undefined) next['shell'] = patch.shell
      if (patch.sandboxProfile !== undefined) next['sandboxProfile'] = patch.sandboxProfile
      if (patch.sandboxNetwork !== undefined) next['sandboxNetwork'] = patch.sandboxNetwork
      if (patch.sandboxAllowedDomains !== undefined) {
        next['sandboxAllowedDomains'] =
          patch.sandboxAllowedDomains === null || patch.sandboxAllowedDomains.length === 0
            ? undefined
            : patch.sandboxAllowedDomains
      }
      if (patch.sandboxUnavailable !== undefined) {
        next['sandboxUnavailable'] = patch.sandboxUnavailable
      }
      if (patch.updateAutoCheck !== undefined) {
        // 开是默认值，不写入文件
        next['updateAutoCheck'] = patch.updateAutoCheck ? undefined : false
      }
      if (patch.updateLastCheckedAt !== undefined) {
        next['updateLastCheckedAt'] = patch.updateLastCheckedAt
      }
      if (patch.updateSkippedVersion !== undefined) {
        next['updateSkippedVersion'] = patch.updateSkippedVersion ?? undefined
      }
      if (patch.updateInstalledVersion !== undefined) {
        next['updateInstalledVersion'] = patch.updateInstalledVersion ?? undefined
      }
      if (patch.sessionBrief !== undefined) {
        // 开是默认值，不写入文件
        next['sessionBrief'] = patch.sessionBrief ? undefined : false
      }
      if (patch.activityNotifications !== undefined) {
        // 开是默认值，不写入文件
        next['activityNotifications'] = patch.activityNotifications ? undefined : false
      }
      if (patch.agentAutoMemory !== undefined) {
        // 关是默认值，不写入文件
        next['agentAutoMemory'] = patch.agentAutoMemory ? true : undefined
      }
      if (patch.generateFromChat !== undefined) {
        // 开是默认值，不写入文件
        next['generateFromChat'] = patch.generateFromChat ? undefined : false
      }
      if (patch.allowSensitiveMemory !== undefined) {
        // 关是默认值，不写入文件
        next['allowSensitiveMemory'] = patch.allowSensitiveMemory ? true : undefined
      }
      if (patch.gitGravatars !== undefined) {
        // 关是默认值，不写入文件
        next['gitGravatars'] = patch.gitGravatars ? true : undefined
      }
      if (patch.hardwareAcceleration !== undefined) {
        // 开是默认值，不写入文件
        next['hardwareAcceleration'] = patch.hardwareAcceleration ? undefined : false
      }
      if (patch.promptSuggestions !== undefined) {
        // 开是默认值，不写入文件
        next['promptSuggestions'] = patch.promptSuggestions ? undefined : false
      }
      if (patch.lspAutoStartOnEdit !== undefined) {
        // 关是默认值，不写入文件
        next['lspAutoStartOnEdit'] = patch.lspAutoStartOnEdit ? true : undefined
      }
      if (patch.mcpToolLoadingMode !== undefined) {
        next['mcpToolLoadingMode'] =
          patch.mcpToolLoadingMode === null || patch.mcpToolLoadingMode === 'auto'
            ? undefined
            : patch.mcpToolLoadingMode
      }
      if (patch.mcpLazyLoadThreshold !== undefined) {
        next['mcpLazyLoadThreshold'] =
          patch.mcpLazyLoadThreshold === null || patch.mcpLazyLoadThreshold === 15
            ? undefined
            : patch.mcpLazyLoadThreshold
      }
      if (patch.pluginCatalogUrl !== undefined) {
        next['pluginCatalogUrl'] =
          patch.pluginCatalogUrl === null || patch.pluginCatalogUrl.trim() === ''
            ? undefined
            : patch.pluginCatalogUrl.trim()
      }
      if (patch.onboardingSeen !== undefined) {
        // 没看过是默认值，不写入文件
        next['onboardingSeen'] = patch.onboardingSeen ? true : undefined
      }
      if (patch.instructions !== undefined) {
        // 只有空白时视为清除
        next['instructions'] = patch.instructions?.trim() ? patch.instructions : undefined
      }
      // 默认模型或判定模型所在的提供方 / 模型被删除时一并清除
      for (const key of ['defaultModel', 'goalJudgeModel', 'safetyClassifierModel']) {
        const kept = ModelRef.safeParse(next[key])
        if (kept.success && !modelIn(providers, kept.data)) next[key] = undefined
      }
      const keptEmbedding = ModelRef.safeParse(next['memoryEmbeddingModel'])
      if (keptEmbedding.success && !providerIn(providers, keptEmbedding.data)) {
        next['memoryEmbeddingModel'] = undefined
      }
      const nextStored = JSON.parse(JSON.stringify(next)) as Stored

      try {
        storage.transaction(() => {
          if (patch.providers) storage.providers.replaceAll(patch.providers)
          // 文件写入失败时抛出，提供方配置随事务回滚
          writeFile(nextStored)
        })
      } catch (error) {
        options.onError?.(error)
        throw new RpcError(SettingsErrorCode.WriteFailed)
      }
      stored = nextStored
      return current()
    },

    provider: (providerId) => storage.providers.get(providerId),
    hasModel: (model) => {
      const provider = storage.providers.get(model.providerId)
      return provider !== undefined && provider.models.some((m) => m.id === model.modelId)
    },
    hostModelConfig(model) {
      const provider = storage.providers.get(model.providerId)
      if (!provider) return undefined
      const config = hostModelConfig(provider, model.modelId)
      if (!config) throw new RpcError(SettingsErrorCode.UnknownModel, { ...model })
      return config
    },
    credentialRef: (model) => storage.providers.get(model.providerId)?.credentialRef,
    permissionMode: () => storedMode() ?? DEFAULT_PERMISSION_MODE,
    instructions: storedInstructions,
    shell: storedShell,
  }
}
