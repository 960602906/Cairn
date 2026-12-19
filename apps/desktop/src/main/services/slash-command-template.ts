/**
 * 自定义斜杠命令的文件解析与展开（M13-02）。
 *
 * 单文件模板：`.cairn/commands/review.md` → `/review`，`.cairn/commands/team/review.md` → `/team:review`。
 * YAML frontmatter 可选 `description` / `argumentHint` / `mode`；正文是提示词模板。
 * 模板只由用户主动输入 `/name` 触发，不自动执行脚本；项目模板在注入时标记为不可信数据。
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { PromptMode } from '@cairn/protocol'

export const SlashCommandErrorCode = {
  InvalidName: 'slash_command.invalid_name',
  InvalidFrontmatter: 'slash_command.invalid_frontmatter',
  TooLarge: 'slash_command.too_large',
} as const

export type SlashCommandErrorCodeValue =
  (typeof SlashCommandErrorCode)[keyof typeof SlashCommandErrorCode]

export class SlashCommandError extends Error {
  readonly code: SlashCommandErrorCodeValue

  constructor(code: SlashCommandErrorCodeValue, message: string) {
    super(message)
    this.name = 'SlashCommandError'
    this.code = code
  }
}

/** 单文件上限 64 KB；超大文件直接跳过，不读进内存。 */
export const SLASH_COMMAND_MAX_BYTES = 64 * 1024
/** 命令名总长（含 `dir:`）。 */
export const SLASH_COMMAND_NAME_MAX = 64
const SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/

export interface ParsedSlashCommand {
  readonly name: string
  readonly description: string
  readonly argumentHint?: string
  readonly mode?: PromptMode
  readonly body: string
}

/** 把相对 `.md` 路径转成命令名；非法段、越界路径与非 `.md` 文件返回 undefined。 */
export function slashCommandNameFromPath(relativePath: string): string | undefined {
  const normalized = relativePath.replace(/\\/g, '/')
  if (!normalized.endsWith('.md')) return undefined
  const segments = normalized
    .slice(0, -3)
    .split('/')
    .filter((segment) => segment !== '')
  if (segments.length === 0 || segments.length > 4) return undefined
  for (const segment of segments) {
    if (!SEGMENT_PATTERN.test(segment)) return undefined
  }
  const name = segments.join(':')
  return name.length <= SLASH_COMMAND_NAME_MAX ? name : undefined
}

const firstDescriptionLine = (body: string): string => {
  for (const line of body.split('\n')) {
    const clean = line
      .trim()
      .replace(/^#{1,6}\s*/, '')
      .replace(/^[-*+]\s*/, '')
      .trim()
    if (clean !== '') return clean.slice(0, 200)
  }
  return ''
}

const stringField = (
  header: Readonly<Record<string, unknown>>,
  key: string,
  max: number,
): string | undefined => {
  const value = header[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new SlashCommandError(
      SlashCommandErrorCode.InvalidFrontmatter,
      `Frontmatter field "${key}" must be a string.`,
    )
  }
  const trimmed = value.trim()
  if (trimmed.length > max) {
    throw new SlashCommandError(
      SlashCommandErrorCode.InvalidFrontmatter,
      `Frontmatter field "${key}" is too long.`,
    )
  }
  return trimmed
}

/** 解析单文件模板；frontmatter 非法时抛 `SlashCommandError`。 */
export function parseSlashCommandMarkdown(
  relativePath: string,
  markdown: string,
): ParsedSlashCommand {
  const name = slashCommandNameFromPath(relativePath)
  if (name === undefined) {
    throw new SlashCommandError(
      SlashCommandErrorCode.InvalidName,
      `Invalid slash command path: ${relativePath}`,
    )
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown)
  let header: Readonly<Record<string, unknown>> = {}
  let body = markdown
  if (match !== null) {
    let parsed: unknown
    try {
      parsed = parseYaml(match[1]!)
    } catch {
      throw new SlashCommandError(
        SlashCommandErrorCode.InvalidFrontmatter,
        'Frontmatter is not valid YAML.',
      )
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new SlashCommandError(
        SlashCommandErrorCode.InvalidFrontmatter,
        'Frontmatter must be a YAML object.',
      )
    }
    header = parsed as Readonly<Record<string, unknown>>
    body = match[2]!
  }

  const description =
    stringField(header, 'description', 500) ?? (firstDescriptionLine(body) || name)
  const argumentHint = stringField(header, 'argumentHint', 100)
  const rawMode = header['mode']
  let mode: PromptMode | undefined
  if (rawMode !== undefined) {
    if (rawMode !== 'normal' && rawMode !== 'plan') {
      throw new SlashCommandError(
        SlashCommandErrorCode.InvalidFrontmatter,
        'Frontmatter field "mode" must be "normal" or "plan".',
      )
    }
    mode = rawMode
  }
  return {
    name,
    description,
    ...(argumentHint === undefined || argumentHint === '' ? {} : { argumentHint }),
    ...(mode === undefined ? {} : { mode }),
    body: body.trim(),
  }
}

/** 按空白切分参数，支持单 / 双引号与反斜杠转义；空引号也保留为一个参数。 */
export function splitSlashCommandArgs(input: string): string[] {
  const result: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  let started = false
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!
    if (quote !== undefined) {
      if (char === quote) {
        quote = undefined
      } else if (char === '\\' && quote === '"' && index + 1 < input.length) {
        current += input[++index]!
      } else {
        current += char
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (char === '\\' && index + 1 < input.length) {
      current += input[++index]!
      started = true
    } else if (/\s/.test(char)) {
      if (started || current !== '') {
        result.push(current)
        current = ''
        started = false
      }
    } else {
      current += char
      started = true
    }
  }
  if (started || current !== '') result.push(current)
  return result
}

const PLACEHOLDER = /\$(ARGUMENTS|[1-9])/g

/**
 * 单遍替换模板占位符：替换值里的 `$1` 不会再次展开（避免参数注入）。
 * 没有占位符时把参数追加到模板末尾。
 */
export function expandSlashCommandTemplate(template: string, args: string): string {
  const trimmedArgs = args.trim()
  const positional = splitSlashCommandArgs(trimmedArgs)
  if (PLACEHOLDER.test(template)) {
    // `test` 会推进 lastIndex，替换前必须归零。
    PLACEHOLDER.lastIndex = 0
    return template
      .replace(PLACEHOLDER, (_whole, key: string) =>
        key === 'ARGUMENTS' ? trimmedArgs : (positional[Number(key) - 1] ?? ''),
      )
      .trim()
  }
  if (trimmedArgs === '') return template.trim()
  const base = template.trim()
  return base === '' ? trimmedArgs : `${base}\n\n${trimmedArgs}`
}

/** 扫描一个命令根目录；跳过符号链接、隐藏目录、越界路径、超大文件与非法模板。 */
export function scanSlashCommandRoot(root: string): ParsedSlashCommand[] {
  let rootStats: fs.Stats
  try {
    rootStats = fs.statSync(root)
  } catch {
    return []
  }
  if (!rootStats.isDirectory()) return []
  const found: ParsedSlashCommand[] = []
  const walk = (directory: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue
        walk(full)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const relative = path.relative(root, full)
      if (slashCommandNameFromPath(relative) === undefined) continue
      try {
        if (fs.statSync(full).size > SLASH_COMMAND_MAX_BYTES) continue
        found.push(parseSlashCommandMarkdown(relative, fs.readFileSync(full, 'utf8')))
      } catch {
        // 单个模板读取或解析失败不影响其他命令与界面。
      }
    }
  }
  walk(root)
  return found
}
