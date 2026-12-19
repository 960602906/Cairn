// @ts-check
/**
 * 禁止在业务代码中直接使用协议事件名或明确的协议状态魔法字符串。
 * 统一从 `@cairn/protocol` / `@cairn/protocol/runtime` / `@cairn/protocol/constants` 引用常量，
 * 避免拼写错误并支持 IDE 安全重命名。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CONSTANTS_PATH = path.resolve(__dirname, '../../packages/protocol/src/constants.ts')

/**
 * 从 `packages/protocol/src/constants.ts` 读取指定 `as const` 对象的键值映射，
 * 避免双份维护，同时无需在 ESLint 进程中直接加载 TypeScript 文件。
 * @param {string} source
 * @param {string} exportName
 * @returns {Map<string, string>} value -> `${exportName}.${KEY}`
 */
export function extractConstMap(source, exportName) {
  const map = new Map()
  const blockRe = new RegExp(`export const ${exportName} = \\{([\\s\\S]*?)\\} as const`)
  const blockMatch = source.match(blockRe)
  const blockBody = blockMatch?.[1]
  if (!blockBody) return map
  const entryRe = /^\s*([A-Z0-9_]+):\s*'([^']+)'/gm
  let match
  while ((match = entryRe.exec(blockBody)) !== null) {
    const key = match[1]
    const value = match[2]
    if (key && value) map.set(value, `${exportName}.${key}`)
  }
  return map
}

const constantsSource = fs.readFileSync(CONSTANTS_PATH, 'utf8')
const EVENT_VALUE_TO_CONST = extractConstMap(constantsSource, 'EventTypes')

// 仅纳入具有明确协议语义、不会与普通 UI 文案/通用单词冲突的多词状态值
const UNAMBIGUOUS_STATE_VALUES = new Map([
  ['awaiting_approval', 'RunStates.AWAITING_APPROVAL'],
  ['awaiting_children', 'RunStates.AWAITING_CHILDREN'],
  ['waiting_approval', 'SessionStatuses.WAITING_APPROVAL'],
  ['waiting_input', 'SessionStatuses.WAITING_INPUT'],
  ['allow_once', 'ApprovalDecisions.ALLOW_ONCE'],
  ['allow_session', 'ApprovalDecisions.ALLOW_SESSION'],
  ['allow_project', 'ApprovalDecisions.ALLOW_PROJECT'],
  ['compaction_extract', 'MemorySources.COMPACTION_EXTRACT'],
])

/**
 * 判断节点是否处于 TypeScript 类型位置（如 `Extract<Event, { type: 'turn.started' }>`）。
 * @param {any} node
 * @returns {boolean}
 */
function isInTypePosition(node) {
  let cur = node.parent
  while (cur) {
    if (typeof cur.type === 'string' && cur.type.startsWith('TS')) return true
    cur = cur.parent
  }
  return false
}

/**
 * 判断节点是否为 i18n `t(...)` 调用的第一个 key 参数。
 * @param {any} node
 * @returns {boolean}
 */
function isTranslationKeyArg(node) {
  const parent = node.parent
  if (!parent || parent.type !== 'CallExpression') return false
  if (parent.arguments[0] !== node) return false
  const callee = parent.callee
  if (callee.type === 'Identifier' && callee.name === 't') return true
  if (
    callee.type === 'MemberExpression' &&
    callee.property?.type === 'Identifier' &&
    callee.property.name === 't'
  ) {
    return true
  }
  return false
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow magic protocol event/state strings in source files; use constants from @cairn/protocol.',
    },
    schema: [],
    messages: {
      magicProtocolString:
        'Magic protocol string "{{value}}". Use {{replacement}} from @cairn/protocol instead.',
    },
  },
  create(context) {
    return {
      /** @param {any} node */
      Literal(node) {
        if (typeof node.value !== 'string') return
        const replacement =
          EVENT_VALUE_TO_CONST.get(node.value) ?? UNAMBIGUOUS_STATE_VALUES.get(node.value)
        if (!replacement) return

        // 允许非计算属性名（如 Record<EventType, ...> 的映射表键）
        if (node.parent?.type === 'Property' && node.parent.key === node && !node.parent.computed) {
          return
        }
        if (isInTypePosition(node)) return
        if (isTranslationKeyArg(node)) return

        context.report({
          node,
          messageId: 'magicProtocolString',
          data: { value: node.value, replacement },
        })
      },
    }
  },
}
