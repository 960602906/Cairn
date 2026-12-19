/** 提供方与权限规则的存储类型（M11-06 从 types.ts 拆出）。 */
import type { PermissionRule, ProviderConfig } from '@cairn/protocol'

// ---------- 模型提供方 ----------

/** 模型提供方配置（M1-04a）。格式由调用方用 `ProviderConfig` schema 校验，存储不再校验。 */
export interface ProviderStore {
  /** 按保存时的顺序。 */
  list(): ProviderConfig[]
  get(providerId: string): ProviderConfig | undefined
  /** 用给出的列表整体替换（顺序即列表顺序）。 */
  replaceAll(configs: readonly ProviderConfig[]): void
}

// ---------- 权限规则 ----------

/**
 * 保存的权限规则（M1-10c，架构 §10.1）。项目范围的规则属于一个项目，会话范围的规则属于一个会话，
 * 全局规则没有归属。预设规则不保存，由权限模式生成。规则格式由调用方用 `PermissionRule` schema 校验。
 */
export interface PermissionRuleRecord {
  readonly rule: PermissionRule
  readonly projectId?: string
  readonly sessionId?: string
  readonly createdAt: number
}

export interface AddPermissionRuleInput {
  readonly rule: PermissionRule
  /** 项目范围的规则必须给出，其他范围不能给出。 */
  readonly projectId?: string
  /** 会话范围的规则必须给出，其他范围不能给出。 */
  readonly sessionId?: string
}

export interface ListPermissionRulesOptions {
  /** 同时列出这个项目的规则。 */
  readonly projectId?: string
  /** 同时列出这个会话的规则。 */
  readonly sessionId?: string
}

export interface PermissionRuleStore {
  /**
   * 范围与归属不符、或来源为预设时报 `storage.invalid_record`；项目或会话不存在时报
   * `storage.not_found`；id 重复时报 `storage.conflict`。
   */
  add(input: AddPermissionRuleInput): PermissionRuleRecord
  get(ruleId: string): PermissionRuleRecord | undefined
  /** 全局规则，加上给出的项目、会话的规则；按全局、项目、会话排列，同一范围内按添加顺序。 */
  list(options?: ListPermissionRulesOptions): PermissionRuleRecord[]
  /** 不存在时报 `storage.not_found`。 */
  delete(ruleId: string): void
}
