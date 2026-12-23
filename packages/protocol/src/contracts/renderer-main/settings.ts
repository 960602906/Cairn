import { z } from 'zod'
import { ErrorInfo, Id, ModelRef, Timestamp } from '../../common.js'
import { INSTRUCTIONS_MAX_LENGTH } from '../../limits.js'
import { McpToolLoadingMode } from '../../mcp.js'
import {
  PermissionExplainResult,
  PermissionMode,
  PermissionRule,
  ToolCategory,
} from '../../permissions.js'
import {
  CONFIG_ID_PATTERN,
  IconSource,
  ProviderConfig,
  ProviderConfigList,
  RemoteModel,
} from '../../providers.js'
import { SandboxDefaultProfile, SandboxNetwork, SandboxUnavailableBehavior } from '../../sandbox.js'
import { UpdateVersion } from '../../update.js'
import { ShellPreference } from '../host-main.js'

/** 界面语言（ADR-0013）；与 `@cairn/i18n` 的 `SUPPORTED_LOCALES` 一致。 */
export const Locale = z.enum(['zh-CN', 'en-US'])
export type Locale = z.infer<typeof Locale>

/**
 * 界面主题（视觉规范 §3）：`system` 跟随系统，`light` / `dark` 是基础配色，
 * `prism-*` 是从旧主题插件内置的 Prism 套装（两套自适应 + 四套固定明暗）。
 * `bluestone` / `obsidian` / `paper` / `tundra` / `slate` / `graphite` 是旧版本保存过的名称，
 * 读取时按明暗归到基础配色。
 */
export const Theme = z.enum([
  'system',
  'bluestone',
  'obsidian',
  'tundra',
  'paper',
  'slate',
  'light',
  'dark',
  'graphite',
  'prism-crystal-obsidian',
  'prism-alabaster-charcoal',
  'prism-obsidian-dark',
  'prism-warm-charcoal',
  'prism-daylight-crystal',
  'prism-warm-alabaster',
])
export type Theme = z.infer<typeof Theme>

/**
 * 应用设置。之后的设置项只能以可选字段向后兼容地追加。
 * - `providers`：模型提供方配置（M1-04a），不含 Key；
 * - `defaultModel`：新会话默认使用的模型，指向 `providers` 中的某个模型；没有设置时不出现。
 * - `goalJudgeModel`：目标模式判定使用的模型（ADR-0047）；没有设置时不出现，跟随会话模型。
 * - `permissionMode`：权限模式（M1-10c，架构 §10.3），即使用哪组预设规则；没有设置时不出现，按“完全访问”。
 * - `instructions`：用户的自定义说明（M1-13b，架构 §13），加入每个会话的系统提示词；没有设置时不出现。
 * - `theme`：界面主题（M2-01）；没有设置时不出现，按“跟随系统”。
 * - `shell`：命令执行使用的 shell（M2-09）；没有设置时不出现，按 `auto`。
 * - `sessionBrief`：是否在每轮结束后自动更新会话要点（M3-04）。没有设置时不出现，按开。
 * - `activityNotifications`：是否发送活动中心系统通知（M4-06）。没有设置时不出现，按开。
 * - `onboardingSeen`：是否已经看过首次运行说明（M5-09）。没有设置时按 `false` 返回，
 *   界面据此显示一次欢迎页；关闭后保存为 `true`。
 * - `agentAutoMemory`：是否允许配置为自动记忆的 Agent 直接写入记忆（M7-03）。没有设置时不出现，按关；
 *   关闭时这类 Agent 的写入也退回“待确认”。
 * - `generateFromChat`：是否在每轮结束后从对话中自动提取记忆（M10-02）。没有设置时不出现，按开。
 * - `allowSensitiveMemory`：是否允许自动提取保留敏感个人属性（M10-02）。没有设置时不出现，按关；
 *   密钥与凭据无论是否开启都会被丢弃。
 */
export const Settings = z.object({
  locale: Locale,
  providers: ProviderConfigList,
  defaultModel: ModelRef.optional(),
  /**
   * 目标判定的模型：指向 `providers` 中的某个模型。没有设置时使用当前会话的模型；
   * 设置后执行轮与续轮仍使用会话模型，只有判定补全换模型。
   */
  goalJudgeModel: ModelRef.optional(),
  /**
   * 记忆语义检索使用的嵌入模型（ADR-0062 §3）；指向已配置的提供方与嵌入模型 ID。
   * 省略时关闭向量召回，只走 SQLite FTS5。
   */
  memoryEmbeddingModel: ModelRef.optional(),
  /** 智能守护审批分类模型（ADR-0070，M15-06）；未配置时回退会话模型。 */
  safetyClassifierModel: ModelRef.optional(),
  /** 智能守护分类器超时毫秒数（ADR-0070，默认 8000）。 */
  smartAutoTimeoutMs: z.number().int().min(1_000).max(30_000).optional(),
  permissionMode: PermissionMode.optional(),
  instructions: z.string().min(1).max(INSTRUCTIONS_MAX_LENGTH).optional(),
  theme: Theme.optional(),
  shell: ShellPreference.optional(),
  sessionBrief: z.boolean().optional(),
  activityNotifications: z.boolean().optional(),
  /**
   * 默认沙箱档位（M5-04）：`read-only`、`workspace-write` 或 `danger-full-access`。
   * 没有设置时不出现，按 `danger-full-access`。
   */
  sandboxProfile: SandboxDefaultProfile.optional(),
  /** 网络策略（M5-04，ADR-0071）。没有设置时不出现，按 `internet`。 */
  sandboxNetwork: SandboxNetwork.optional(),
  /** `sandboxNetwork: 'allowlist'` 时的允许域名列表（ADR-0071，M15-07）。 */
  sandboxAllowedDomains: z.array(z.string().min(1).max(255)).max(100).optional(),
  /** 沙箱不可用时的行为（M5-04）。没有设置时不出现，按逐次询问。 */
  sandboxUnavailable: SandboxUnavailableBehavior.optional(),
  /**
   * 是否自动检查更新（M5-06）。没有设置时不出现，按开。
   */
  updateAutoCheck: z.boolean().optional(),
  /** 上次检查更新的时间（M5-06）；没有检查过时不出现。 */
  updateLastCheckedAt: Timestamp.optional(),
  /** 用户选择跳过的版本（M5-06）；没有跳过时不出现。 */
  updateSkippedVersion: z.string().min(1).max(64).optional(),
  /**
   * 刚安装并等待展示更新内容的版本（M5-06）。安装前写入，重启后与当前版本一致时弹窗，
   * 展示完即清除；没有待展示的更新时不出现。
   */
  updateInstalledVersion: UpdateVersion.optional(),
  /** 是否已经看过首次运行说明（M5-09）。省略按 false；关闭欢迎页后保存为 true。 */
  onboardingSeen: z.boolean().optional(),
  /**
   * 是否允许 Agent 自动写入记忆（M7-03）。只对 `memory.write = "auto"` 的 Agent 有效。
   * 没有设置时不出现，按关；关闭时这些 Agent 的写入也退回“待确认”。
   */
  agentAutoMemory: z.boolean().optional(),
  /**
   * 是否在每轮结束后从对话中自动提取记忆（M10-02）。没有设置时不出现，按开。
   * 关闭后仍可显式使用 `remember`。
   */
  generateFromChat: z.boolean().optional(),
  /**
   * 是否允许自动提取保留敏感个人属性（M10-02）。没有设置时不出现，按关；
   * 密钥与凭据无论是否开启都会被丢弃。
   */
  allowSensitiveMemory: z.boolean().optional(),
  /** 是否在 Git 提交图中联网加载 Gravatar 头像（ADR-0060）；默认关闭（省略），只用本地首字母头像。 */
  gitGravatars: z.boolean().optional(),
  /**
   * 是否启用 GPU 硬件加速；默认开启（省略），只有显式 `false` 才关闭。
   * 启动时读取，改动需要重启应用；CI 与无头环境始终关闭。
   */
  hardwareAcceleration: z.boolean().optional(),
  /**
   * 是否在空输入框里显示下一条提示建议；默认开启（省略），只有显式 `false` 才关闭。
   * 关闭后不再生成也不再显示。
   */
  promptSuggestions: z.boolean().optional(),
  /**
   * 编辑文件时是否按需冷启动已安装的语言服务端（M13-06）；默认关闭（省略），只同步活跃实例。
   * 受安全模式与并发冷启动上限保护。
   */
  lspAutoStartOnEdit: z.boolean().optional(),
  /** MCP 工具 Schema 加载策略（M15-02）；默认 `auto`（省略）。 */
  mcpToolLoadingMode: McpToolLoadingMode.optional(),
  /** `auto` 模式下启用 MCP 工具懒加载的阈值（M15-02）；默认 15（省略）。 */
  mcpLazyLoadThreshold: z.number().int().min(1).max(200).optional(),
  /** 插件仓库目录 JSON 的 URL（ADR-0072，M16-01）。省略表示未配置。 */
  pluginCatalogUrl: z.string().url().max(1_000).optional(),
})
export type Settings = z.infer<typeof Settings>

/**
 * 设置的更新：只改给出的项。`providers` 整体替换；`defaultModel` 与 `goalJudgeModel` 为 null 时清除。
 * 两个模型引用都必须是（更新后的）提供方列表中的模型；删除其所在的提供方或模型时一并清除。
 */
export const SettingsPatch = z.object({
  locale: Locale.optional(),
  providers: ProviderConfigList.optional(),
  defaultModel: ModelRef.nullable().optional(),
  /** null 清除，回到跟随会话模型。 */
  goalJudgeModel: ModelRef.nullable().optional(),
  /** null 清除，关闭记忆向量召回。 */
  memoryEmbeddingModel: ModelRef.nullable().optional(),
  /** null 清除，回到默认模型。 */
  safetyClassifierModel: ModelRef.nullable().optional(),
  /** null 恢复默认 8000ms。 */
  smartAutoTimeoutMs: z.number().int().min(1_000).max(30_000).nullable().optional(),
  permissionMode: PermissionMode.optional(),
  /** 空字符串或 null 清除自定义说明。 */
  instructions: z.string().max(INSTRUCTIONS_MAX_LENGTH).nullable().optional(),
  theme: Theme.optional(),
  shell: ShellPreference.optional(),
  /** false 关闭自动更新；true 重新打开（保存时省略，与没设置一样）。 */
  sessionBrief: z.boolean().optional(),
  /** false 关闭活动中心通知；true 重新打开（保存时省略，与没设置一样）。 */
  activityNotifications: z.boolean().optional(),
  sandboxProfile: SandboxDefaultProfile.optional(),
  sandboxNetwork: SandboxNetwork.optional(),
  sandboxAllowedDomains: z.array(z.string().min(1).max(255)).max(100).nullable().optional(),
  sandboxUnavailable: SandboxUnavailableBehavior.optional(),
  /** false 关闭自动检查；true 恢复默认（保存时省略）。 */
  updateAutoCheck: z.boolean().optional(),
  /** 检查完成后由更新服务写入。 */
  updateLastCheckedAt: Timestamp.optional(),
  /** null 清除跳过的版本。 */
  updateSkippedVersion: z.string().min(1).max(64).nullable().optional(),
  /** 安装前写入目标版本；null 表示更新内容已展示或不再需要。 */
  updateInstalledVersion: UpdateVersion.nullable().optional(),
  /** true 表示已经看过首次运行说明；false 恢复为显示欢迎页。 */
  onboardingSeen: z.boolean().optional(),
  /** true 允许自动记忆；false 关闭（保存时省略，与没设置一样）。 */
  agentAutoMemory: z.boolean().optional(),
  /** false 关闭从对话自动提取；true 恢复默认（保存时省略）。 */
  generateFromChat: z.boolean().optional(),
  /** true 允许提取敏感个人属性；false 关闭（保存时省略，与没设置一样）。 */
  allowSensitiveMemory: z.boolean().optional(),
  /** 是否在 Git 提交图中联网加载 Gravatar 头像（ADR-0060）；默认关闭（省略），只用本地首字母头像。 */
  gitGravatars: z.boolean().optional(),
  /** false 关闭硬件加速（写入 false）；true 恢复默认（保存时省略）。 */
  hardwareAcceleration: z.boolean().optional(),
  /** false 关闭提示建议（写入 false）；true 恢复默认（保存时省略）。 */
  promptSuggestions: z.boolean().optional(),
  /** true 开启编辑时按需冷启动语言服务端（写入 true）；false 恢复默认（保存时省略）。 */
  lspAutoStartOnEdit: z.boolean().optional(),
  /** `auto` 或 null 恢复默认（保存时省略）。 */
  mcpToolLoadingMode: McpToolLoadingMode.nullable().optional(),
  /** 15 或 null 恢复默认（保存时省略）。 */
  mcpLazyLoadThreshold: z.number().int().min(1).max(200).nullable().optional(),
  /** null 清除插件仓库目录 URL。 */
  pluginCatalogUrl: z.string().url().max(1_000).nullable().optional(),
})
export type SettingsPatch = z.infer<typeof SettingsPatch>

/** 凭据引用（ADR-0010）：字母、数字、`.`、`_`、`-`，1～128 个字符（例如提供方 id）。 */
export const CREDENTIAL_REF_PATTERN = CONFIG_ID_PATTERN
export const CredentialRef = z.string().regex(CREDENTIAL_REF_PATTERN)

/**
 * 系统加密侧的诊断原因（M6-04 引入；ADR-0051 起默认 cipher 始终可用，不再据此拒绝保存）。
 * - `system-encryption-unavailable`：系统加密不可用（如密钥服务未运行）；
 * - `insecure-linux-backend`：Linux 无系统密钥环，`safeStorage` 只剩固定密钥的弱加密；
 * - `unknown-linux-backend`：Linux 上无法确定后端。
 */
export const CredentialUnavailableReason = z.enum([
  'system-encryption-unavailable',
  'insecure-linux-backend',
  'unknown-linux-backend',
])
export type CredentialUnavailableReason = z.infer<typeof CredentialUnavailableReason>

/**
 * 保存的一条权限规则（M2-11）：全局规则没有 `projectId`，项目规则带所属项目。会话范围的规则只在会话中
 * 生效，设置页不列出。
 */
export const PermissionRuleEntry = z.object({
  rule: PermissionRule,
  projectId: Id.optional(),
  createdAt: Timestamp,
})
export type PermissionRuleEntry = z.infer<typeof PermissionRuleEntry>

export const settingsRequests = {
  /** 当前设置；没有保存过的项取默认值（语言按系统语言检测）。 */
  'settings.get': {
    params: z.object({}),
    result: Settings,
  },
  /** 只更新给出的设置项，返回更新后的全部设置。 */
  'settings.update': {
    params: SettingsPatch,
    result: Settings,
  },
  /**
   * 可选的 shell（M2-09）：`auto` 在这台电脑上会选中的 shell（如 `PowerShell 7.5.4`），以及可以设置的选项
   * （Windows 上有 `cmd`）。
   */
  'settings.shell': {
    params: z.object({}),
    result: z.object({
      detected: z.string().min(1),
      options: z.array(ShellPreference).min(1),
    }),
  },
  /**
   * 凭据（ADR-0010，M1-03）：界面只能写入、删除与查询是否已配置，没有读出明文的接口。
   * Key 由主进程加密保存（首尾空白会被去掉，最长 4096 个字符）。
   */
  'credentials.set': {
    params: z.object({ ref: CredentialRef, secret: z.string().min(1).max(8192) }),
    result: z.object({}),
  },
  'credentials.delete': {
    params: z.object({ ref: CredentialRef }),
    result: z.object({ deleted: z.boolean() }),
  },
  /** `available`：凭据存储是否可用（ADR-0051 起默认始终可用）。 */
  'credentials.status': {
    params: z.object({ ref: CredentialRef }),
    /**
     * `last4`：已保存的 Key 的末 4 位（M2-10，Key 不少于 8 个字符时才有），用于界面辨认。
     * `reason`：不可用的原因（M6-04），只在 `available` 为 false 时出现。
     */
    result: z.object({
      configured: z.boolean(),
      available: z.boolean(),
      reason: CredentialUnavailableReason.optional(),
      last4: z.string().length(4).optional(),
    }),
  },
  /**
   * 测试连接（M2-10）：用这份配置（可以是还没保存的）向模型发一次最小的请求，返回耗时或错误原因。
   * `secret` 是界面上新填、还没保存的 Key；省略时用配置的凭据引用中保存的 Key。
   */
  'provider.test': {
    params: z.object({
      provider: ProviderConfig,
      modelId: Id.max(256),
      secret: z.string().min(1).max(8192).optional(),
    }),
    result: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), latencyMs: z.number().int().nonnegative() }),
      z.object({
        ok: z.literal(false),
        latencyMs: z.number().int().nonnegative().optional(),
        error: ErrorInfo,
      }),
    ]),
  },
  /** 拉取提供方的模型列表（M2-10）；不支持或失败时返回错误，界面允许手动填写。 */
  'provider.models': {
    params: z.object({
      provider: ProviderConfig,
      secret: z.string().min(1).max(8192).optional(),
    }),
    result: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), models: z.array(RemoteModel).max(1000) }),
      z.object({ ok: z.literal(false), error: ErrorInfo }),
    ]),
  },
  /**
   * 供应商图标（ADR-0050）：显式图标或网站图标（favicon），由主进程下载并以 `data:` 地址返回（界面的 CSP
   * 不允许直接加载远程图片）。只访问公网的 https 地址，结果缓存在应用数据目录；找不到时不含 `dataUrl`。
   */
  'providerIcon.resolve': {
    params: IconSource,
    result: z.object({ dataUrl: z.string().max(200_000).optional() }),
  },
  /**
   * 保存的全局与项目权限规则（M2-11）：全局在前，项目按打开时间倒序，同一范围内按添加顺序。
   * 权限模式的预设不保存，不在其中。
   */
  'permissions.list': {
    params: z.object({}),
    result: z.object({ rules: z.array(PermissionRuleEntry) }),
  },
  /**
   * 手动添加一条规则（M2-11）：来源必须是 `user`，范围是 `global` 或 `project`（这时给出 `projectId`）。
   * 规则无效时报 `rpc.invalid_params`，项目不存在时报 `storage.not_found`，id 重复时报 `storage.conflict`。
   * 运行中的会话立即改用新规则。
   */
  'permissions.add': {
    params: z.object({ rule: PermissionRule, projectId: Id.optional() }),
    result: PermissionRuleEntry,
  },
  /** 删除一条保存的规则（M2-11，含审批时添加的）；不存在时报 `storage.not_found`。 */
  'permissions.delete': {
    params: z.object({ ruleId: Id }),
    result: z.object({}),
  },
  /**
   * 权限规则试运行器与断言自检（M15-03）：无副作用判定一条测试命令/路径的命中规则链、强制守卫与最终效果。
   */
  'permissions.test': {
    params: z.object({
      tool: z.string().min(1).max(128),
      category: ToolCategory.optional(),
      target: z.string().max(4000).optional(),
      mode: PermissionMode.optional(),
      projectId: Id.optional(),
      draftRule: PermissionRule.optional(),
    }),
    result: PermissionExplainResult,
  },
}
