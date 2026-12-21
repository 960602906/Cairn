/**
 * 权限规则（ADR-0007，架构 §10.1，M1-10a）。规则由主进程保存（M1-10c），随 `host.init` 下发给宿主，
 * 由 core 的权限引擎判定。
 */
import { z } from 'zod'
import { Id } from './common.js'

/** 工具类别（与 core 的 `ToolCategory` 一致）。 */
export const ToolCategory = z.enum(['read', 'write', 'execute', 'network', 'delegate'])
export type ToolCategory = z.infer<typeof ToolCategory>

/**
 * 工具来源的可信程度（ADR-0017）：权限引擎据此设定默认值（第三方工具默认每次询问），
 * 审批界面据此决定是否提供「始终允许」（第三方工具只允许逐次放行）。
 */
export const ToolTrust = z.enum(['builtin', 'user-configured', 'third-party'])
export type ToolTrust = z.infer<typeof ToolTrust>

export const PermissionScope = z.enum(['global', 'project', 'session'])
export type PermissionScope = z.infer<typeof PermissionScope>

export const PermissionEffect = z.enum(['allow', 'ask', 'deny'])
export type PermissionEffect = z.infer<typeof PermissionEffect>

/** 规则来源：预设、用户手动配置、审批时选择“始终允许”。 */
export const PermissionRuleSource = z.enum(['preset', 'user', 'approval'])
export type PermissionRuleSource = z.infer<typeof PermissionRuleSource>

const NonEmpty = z.string().min(1)

/**
 * 匹配条件：给出的各项都要满足；一项中有多个值时满足其一即可。没有任何条件时匹配所有调用。
 *
 * - `tool`：工具名；
 * - `category`：工具类别；
 * - `path`：相对工作区的 glob（`*`、`**`、`?`、`{a,b}`），如 `src/**`、`**\/.env*`；
 * - `command`：命令模式，`*` 匹配任意字符，如 `npm test`、`git status*`。
 */
export const PermissionMatch = z
  .object({
    tool: z.union([NonEmpty, z.array(NonEmpty).min(1)]).optional(),
    category: z.array(ToolCategory).min(1).optional(),
    path: z.array(NonEmpty).min(1).optional(),
    command: z.array(NonEmpty).min(1).optional(),
  })
  .strict()
export type PermissionMatch = z.infer<typeof PermissionMatch>

export const PermissionRuleAssertions = z
  .object({
    shouldMatch: z.array(NonEmpty).max(20).optional(),
    shouldNotMatch: z.array(NonEmpty).max(20).optional(),
  })
  .strict()
export type PermissionRuleAssertions = z.infer<typeof PermissionRuleAssertions>

export const PermissionRule = z.object({
  id: Id,
  scope: PermissionScope,
  effect: PermissionEffect,
  match: PermissionMatch,
  source: PermissionRuleSource,
  /** 可选正反例自检断言（M15-03）：保存前校验防过宽通配符误放行。 */
  assertions: PermissionRuleAssertions.optional(),
})
export type PermissionRule = z.infer<typeof PermissionRule>

export const PermissionMatchedRuleInfo = z.object({
  id: Id,
  scope: PermissionScope,
  source: PermissionRuleSource,
  effect: PermissionEffect,
  suppressed: z.boolean(),
})
export type PermissionMatchedRuleInfo = z.infer<typeof PermissionMatchedRuleInfo>

export const PermissionGuardExplain = z.object({
  effect: z.enum(['ask', 'deny']),
  reasonCode: z.string().min(1),
  overridable: z.boolean(),
  overriddenByRule: z.boolean(),
})
export type PermissionGuardExplain = z.infer<typeof PermissionGuardExplain>

export const PermissionAssertionCheck = z.object({
  sample: z.string().min(1),
  kind: z.enum(['shouldMatch', 'shouldNotMatch']),
  passed: z.boolean(),
  matchedRule: z.boolean(),
  finalDecision: PermissionEffect,
  shadowedWarning: z.boolean().optional(),
})
export type PermissionAssertionCheck = z.infer<typeof PermissionAssertionCheck>

export const PermissionExplainResult = z.object({
  finalDecision: PermissionEffect,
  winningSource: z.enum([
    'guard',
    'rule',
    'third-party-default',
    'category-default',
    'artifact-default',
  ]),
  reasonCode: z.string().min(1).optional(),
  overridable: z.boolean().optional(),
  guard: PermissionGuardExplain.optional(),
  matchedRules: z.array(PermissionMatchedRuleInfo),
  parsedCommand: z
    .object({
      segments: z.array(z.string()),
      reliable: z.boolean(),
    })
    .optional(),
  assertions: z.array(PermissionAssertionCheck).optional(),
})
export type PermissionExplainResult = z.infer<typeof PermissionExplainResult>

/**
 * 五种权限模式（架构 §10.3，ADR-0048，ADR-0070）：
 * `smart-auto` 与 `ask` 共享空预设，由主进程安全分类器评估低风险调用后决定是否单次放行。
 */
export const PermissionMode = z.enum(['read-only', 'ask', 'smart-auto', 'auto', 'full-access'])
export type PermissionMode = z.infer<typeof PermissionMode>
