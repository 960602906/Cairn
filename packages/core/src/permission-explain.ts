/**
 * 权限规则诊断判定与正反例断言自检（M15-03）：
 * - `explainPermission` 严格复用 `decidePermission` 与 `ruleMatches`，保证最终判定与运行时 100% 一致，
 *   同时返回完整命中规则链（含被更严格规则/守卫压制的条目）、触发的强制守卫与命令分段拆解。
 * - `validateRuleAssertions` 校验规则自带的 `shouldMatch` / `shouldNotMatch` 断言，
 *   提前发现过宽通配符误放行（如 `git *` 意外匹配 `git push --force`）或被更严格规则遮蔽的问题。
 */
import type {
  PermissionAssertionCheck,
  PermissionEffect,
  PermissionExplainResult,
  PermissionRule,
  ToolCategory,
} from '@cairn/protocol'
import { parseCommand } from './command-match.js'
import {
  decidePermission,
  isArtifactWriteRequest,
  isSpecificCommandPattern,
  ruleMatches,
  type GuardResult,
  type PermissionGuard,
} from './permissions.js'
import type { PermissionRequest } from './tool-pipeline.js'

const SEVERITY: Record<PermissionEffect, number> = { allow: 0, ask: 1, deny: 2 }

export interface ExplainPermissionOptions {
  readonly guards?: readonly PermissionGuard[]
  readonly caseInsensitive?: boolean
}

/** 解释一次工具调用在当前规则集与强制守卫下的完整判定轨迹（无副作用）。 */
export function explainPermission(
  request: PermissionRequest,
  rules: readonly PermissionRule[],
  options: ExplainPermissionOptions = {},
): PermissionExplainResult {
  const decision = decidePermission(request, rules, options)
  const artifactWrite = isArtifactWriteRequest(request)
  const effectiveRules = artifactWrite ? rules.filter((r) => r.source !== 'preset') : rules
  const command =
    request.targets.command === undefined ? undefined : parseCommand(request.targets.command)
  const subject = { definition: request.definition, targets: request.targets, command }

  // 1. 收集强制守卫结果（与 decidePermission 同步）
  let guard: GuardResult | undefined
  let overridable = true
  for (const check of options.guards ?? []) {
    const result = check(request)
    if (!result) continue
    if (!result.overridable) overridable = false
    if (!guard || SEVERITY[result.effect] > SEVERITY[guard.effect]) guard = result
  }

  // 2. 收集全部命中规则
  const matched = effectiveRules.filter((rule) =>
    ruleMatches(rule, subject, options.caseInsensitive),
  )
  let ruleEffect: PermissionEffect | undefined
  for (const rule of matched) {
    if (ruleEffect === undefined || SEVERITY[rule.effect] > SEVERITY[ruleEffect]) {
      ruleEffect = rule.effect
    }
  }

  const overriddenByRule =
    guard?.effect === 'ask' &&
    overridable &&
    ruleEffect === 'allow' &&
    matched.some(
      (r) =>
        r.source !== 'preset' &&
        r.match.command !== undefined &&
        r.match.command.every(isSpecificCommandPattern),
    )

  const guardWon = guard !== undefined && !overriddenByRule && guard.effect === decision.decision

  const winningSource: PermissionExplainResult['winningSource'] = guardWon
    ? 'guard'
    : matched.length > 0 && (overriddenByRule || ruleEffect === decision.decision)
      ? 'rule'
      : artifactWrite
        ? 'artifact-default'
        : request.definition.trust === 'third-party'
          ? 'third-party-default'
          : 'category-default'

  const matchedRules = matched.map((rule) => ({
    id: rule.id,
    scope: rule.scope,
    source: rule.source,
    effect: rule.effect,
    suppressed: guardWon || SEVERITY[rule.effect] < SEVERITY[decision.decision],
  }))

  return {
    finalDecision: decision.decision,
    winningSource,
    ...(decision.decision !== 'allow' ? { reasonCode: decision.reasonCode } : {}),
    ...(decision.decision === 'ask' && decision.overridable === false
      ? { overridable: false }
      : {}),
    ...(guard
      ? {
          guard: {
            effect: guard.effect,
            reasonCode: guard.reasonCode,
            overridable,
            overriddenByRule,
          },
        }
      : {}),
    matchedRules,
    ...(command
      ? { parsedCommand: { segments: [...command.segments], reliable: command.reliable } }
      : {}),
  }
}

/** 根据内置工具名推断默认类别（供设置页规则测试器与断言自检使用）。 */
export function inferToolCategory(toolName: string): ToolCategory {
  switch (toolName) {
    case 'read_file':
    case 'list_dir':
    case 'search':
    case 'lsp':
    case 'browser_preview':
      return 'read'
    case 'write_file':
    case 'edit_file':
      return 'write'
    case 'run_command':
    case 'start_command':
      return 'execute'
    case 'web_fetch':
    case 'web_search':
      return 'network'
    case 'delegate':
      return 'delegate'
    default:
      return 'execute'
  }
}

function buildAssertionRequest(rule: PermissionRule, sample: string): PermissionRequest {
  const toolName =
    typeof rule.match.tool === 'string'
      ? rule.match.tool
      : (rule.match.tool?.[0] ?? (rule.match.command ? 'run_command' : 'edit_file'))
  const category = rule.match.category?.[0] ?? inferToolCategory(toolName)
  const isCommand = rule.match.command !== undefined || category === 'execute'
  return {
    toolCallId: 'assertion-test',
    definition: {
      name: toolName,
      category,
      trust: 'builtin',
      description: '',
      inputSchema: { type: 'object', properties: {} },
      source: { kind: 'builtin' },
      execute: undefined as unknown as PermissionRequest['definition']['execute'],
    },
    input: isCommand ? { command: sample } : { path: sample },
    targets: isCommand ? { command: sample } : { paths: [sample] },
  }
}

/** 校验单条规则自带的 `assertions.shouldMatch` / `shouldNotMatch` 断言。 */
export function validateRuleAssertions(
  rule: PermissionRule,
  allRules: readonly PermissionRule[],
  options: ExplainPermissionOptions = {},
): PermissionAssertionCheck[] {
  const assertions = rule.assertions
  if (!assertions) return []
  const combined = allRules.some((item) => item.id === rule.id)
    ? allRules.map((item) => (item.id === rule.id ? rule : item))
    : [...allRules, rule]

  const checks: PermissionAssertionCheck[] = []
  const evaluate = (sample: string, kind: 'shouldMatch' | 'shouldNotMatch') => {
    const request = buildAssertionRequest(rule, sample)
    const command =
      request.targets.command === undefined ? undefined : parseCommand(request.targets.command)
    const matchedRule = ruleMatches(
      rule,
      { definition: request.definition, targets: request.targets, command },
      options.caseInsensitive,
    )
    const explained = explainPermission(request, combined, options)
    const passed = kind === 'shouldMatch' ? matchedRule : !matchedRule
    const shadowedWarning =
      kind === 'shouldMatch' &&
      matchedRule &&
      SEVERITY[explained.finalDecision] > SEVERITY[rule.effect]
    checks.push({
      sample,
      kind,
      passed,
      matchedRule,
      finalDecision: explained.finalDecision,
      ...(shadowedWarning ? { shadowedWarning: true } : {}),
    })
  }

  for (const sample of assertions.shouldMatch ?? []) evaluate(sample, 'shouldMatch')
  for (const sample of assertions.shouldNotMatch ?? []) evaluate(sample, 'shouldNotMatch')
  return checks
}
