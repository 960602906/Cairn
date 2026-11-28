/**
 * MCP 第三方工具的目标提取（ADR-0017，P0-3 加固）。
 *
 * MCP 工具没有内置的 `normalize`，权限守卫（敏感文件、危险命令、Agent 路径白名单）看不到实际参数，
 * 「始终允许」也会退化成按工具名全局放行。这里从 `inputSchema` 与调用参数中提取路径 / 命令目标：
 *
 * - 路径目标：字段名形如 `path` / `file` / `dir` / `cwd` 等，或字符串值“长得像路径”（绝对路径、
 *   `~/`、盘符、含分隔符且不是 URL）；
 * - 命令目标：字段名形如 `command` / `cmd` / `exec` / `shell`；有 `args` 时与命令拼成完整命令。
 *
 * 提取刻意保守：宁可把无关字符串当作路径（最多多一次询问），不能漏掉真实目标。提取的目标只用于
 * 权限判定与审批展示，不作为工作区路径解析。
 */
import type { JsonSchema, NormalizedToolInput, ToolContext, ToolTargets } from './tools.js'

/** 名字里带这些词的字段按路径处理。 */
const PATH_KEY =
  /(^|[_-])(path|paths|file|files|filename|filepath|dir|directory|folder|cwd|workspace|location|root)$/i

/** 名字里带这些词的字段按命令处理。 */
const COMMAND_KEY = /(^|[_-])(command|cmd|exec|shell|shell_command|commandline|script)$/i

/** 单个字符串的最大长度与提取目标的上限，避免把整篇文档当作路径送进守卫。 */
const MAX_STRING_LENGTH = 1024
const MAX_TARGETS = 64
const MAX_DEPTH = 8

/** URL、模板占位与纯变量不是路径。 */
const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i
const NOT_A_PATH = /^[<{$%]/

/** 值“长得像路径”：绝对路径、`~/`、`./`、盘符，或含分隔符且没有 URL scheme。 */
function looksLikePath(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > MAX_STRING_LENGTH) return false
  if (URL_LIKE.test(trimmed) || NOT_A_PATH.test(trimmed)) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('.\\')) return true
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true
  if (trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed.startsWith('..\\')) {
    return true
  }
  // 相对路径：含分隔符；`a/b` 算路径，`a.b`（如版本号）不算。
  return (trimmed.includes('/') || trimmed.includes('\\')) && trimmed.length >= 2
}

interface Collector {
  readonly paths: string[]
  readonly commands: string[]
}

function collect(
  collector: Collector,
  value: unknown,
  key: string | undefined,
  depth: number,
): void {
  if (depth > MAX_DEPTH) return
  if (typeof value === 'string') {
    if (key !== undefined && COMMAND_KEY.test(key)) {
      if (collector.commands.length < MAX_TARGETS) collector.commands.push(value)
      return
    }
    if (key !== undefined && PATH_KEY.test(key)) {
      if (collector.paths.length < MAX_TARGETS) collector.paths.push(value)
      return
    }
    if (looksLikePath(value) && collector.paths.length < MAX_TARGETS) {
      collector.paths.push(value)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collect(collector, item, key, depth + 1)
    return
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
    // 命令与参数拼成完整命令：`command: "git"` + `args: ["push", "--force"]` → `git push --force`，
    // 危险命令守卫才能看到完整语义（ADR-0017）。
    const commandEntry = entries.find(
      ([key, entry]) => COMMAND_KEY.test(key) && typeof entry === 'string',
    ) as [string, string] | undefined
    let argsEntry: [string, string[]] | undefined
    if (commandEntry !== undefined) {
      argsEntry = entries.find(
        ([key, entry]) =>
          /^(args|argv)$/i.test(key) &&
          Array.isArray(entry) &&
          entry.every((item) => typeof item === 'string'),
      ) as [string, string[]] | undefined
      if (collector.commands.length < MAX_TARGETS) {
        collector.commands.push([commandEntry[1], ...(argsEntry?.[1] ?? [])].join(' ').trim())
      }
    }
    for (const [childKey, childValue] of entries) {
      // 已拼进完整命令的字段不再单独收集。
      if (commandEntry !== undefined && childKey === commandEntry[0]) continue
      if (argsEntry !== undefined && childKey === argsEntry[0]) continue
      collect(collector, childValue, childKey, depth + 1)
    }
  }
}

/**
 * 从一次 MCP 工具调用的参数中提取权限目标。`inputSchema` 保留给未来的 schema 驱动提取
 * （例如 `format: "path"` 的注解），当前实现只依赖字段名与取值形态。
 */
export function extractMcpTargets(_inputSchema: JsonSchema, input: unknown): ToolTargets {
  const collector: Collector = { paths: [], commands: [] }
  collect(collector, input, undefined, 0)
  const paths = [...new Set(collector.paths)]
  const command = collector.commands.find((entry) => entry.trim() !== '')
  return {
    ...(paths.length > 0 ? { paths } : {}),
    ...(command !== undefined ? { command } : {}),
  }
}

/**
 * 给 MCP 工具用的 `normalize`：参数原样交给工具，同时提取权限目标交给守卫。
 */
export function normalizeMcpTool(
  inputSchema: JsonSchema,
): (input: unknown, _ctx: ToolContext) => Promise<NormalizedToolInput<unknown>> {
  return async (input) => ({ input, targets: extractMcpTargets(inputSchema, input) })
}
