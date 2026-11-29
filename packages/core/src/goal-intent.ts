/**
 * 目标模式发送意图（ADR-0047 入口扩展）：从用户原文判断是否启动持久目标循环。
 *
 * - 有可验证完成条件 → `start`：首条用户消息保留原文，条件单独规范化后落库；
 * - 普通提问 / 没有终点的一次性闲聊 → `skip`：按普通轮次发送，不建目标。
 *
 * 纯启发式，不调用模型；宁可漏开目标（用户可再开），也不把闲聊拖进自动续轮。
 */
import { GOAL_CONDITION_MAX } from '@cairn/protocol'

export type GoalModeIntent =
  { readonly kind: 'start'; readonly condition: string } | { readonly kind: 'skip' }

/** 明显的提问 / 闲聊：没有可验证终点，不启动目标。 */
const SKIP_PATTERN =
  /^(?:什么是|为什么|为何|怎么(?:办|做|样)?|如何|哪(?:个|里|些)?|是否|能否|可以吗|帮我看看|解释一下|介绍一下|说说|看看这|what\b|why\b|how\b|explain\b|describe\b|tell me\b|can you (?:explain|tell)|what'?s\b)/iu

const GREETING_PATTERN = /^(?:你好|您好|嗨|哈喽|hi|hello|hey)[\s!！.。]*$/iu

/**
 * 可验证完成条件的常见信号（中英）：测试/构建/lint 通过、跑绿、直到某状态、交付物存在等。
 * 没有这些信号时，只要不像提问，仍可把整段原文当作条件（与历史 `/goal <条件>` 一致）。
 */
const VERIFIABLE_PATTERN =
  /(?:全部)?(?:测试|单测|用例|ci|构建|编译|lint|类型检查|typecheck|e2e).*(?:通过|跑绿|绿|成功|过|pass|passing|green|succeed)|(?:通过|跑绿|成功|过|pass(?:es|ing)?|green|succeed(?:s|ed)?).*(?:测试|单测|用例|ci|构建|编译|lint)|直到.{1,40}|until\b.{1,40}|verified by\b|验收通过|零错误|没有错误|no errors?\b|all tests? pass|tests? pass|build succeeds?|lint clean|写(?:一|个)?文件|完成重构|让\s*.+\s*等于/iu

/** 去掉礼貌前缀与首尾空白，压成单行，截到条件上限。 */
export function normalizeGoalCondition(text: string): string {
  const cleaned = text
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/^(?:请(?:帮我|帮忙)?|麻烦|帮我|帮忙|能不能|可以帮我)\s*/u, '')
    .trim()
  const value = cleaned === '' ? text.trim().replace(/\s+/gu, ' ') : cleaned
  return value.length <= GOAL_CONDITION_MAX ? value : value.slice(0, GOAL_CONDITION_MAX)
}

/**
 * 从用户原文决定是否启动目标。
 * `start.condition` 是规范化后的完成条件；调用方应把**原文**作为第一轮用户消息。
 */
export function resolveGoalModeIntent(text: string): GoalModeIntent {
  const trimmed = text.trim()
  if (trimmed === '') return { kind: 'skip' }
  if (GREETING_PATTERN.test(trimmed)) return { kind: 'skip' }
  if (/[?？]\s*$/u.test(trimmed)) return { kind: 'skip' }
  if (SKIP_PATTERN.test(trimmed)) return { kind: 'skip' }

  const condition = normalizeGoalCondition(trimmed)
  if (condition === '') return { kind: 'skip' }

  // 有明确可验证信号，或足够像历史 `/goal` 条件（非提问的任务描述）→ 启动。
  // 「帮我修个 typo」这类一次性请求没有可验证终点：没有 VERIFIABLE 信号且过短时跳过。
  if (VERIFIABLE_PATTERN.test(trimmed) || VERIFIABLE_PATTERN.test(condition)) {
    return { kind: 'start', condition }
  }
  // 中等长度以上的祈使 / 任务描述仍启动（条件 = 规范化原文），与「/goal 完成重构」一致。
  if ([...condition].length >= 4) return { kind: 'start', condition }
  return { kind: 'skip' }
}
