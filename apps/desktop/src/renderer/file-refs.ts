/**
 * 助手正文里的文件引用：`SettingsPanel.tsx`、`src/renderer/app.tsx:12`、`logo.png`。
 *
 * 只负责“看起来像文件”的识别（纯函数，不动文字）；是否真的存在由主进程确认
 * （`fs.exists`，裸文件名按项目文件列表解析），确认后才在界面里变成可点的路径。
 *
 * 规则：
 * - 路径段只用 ASCII 的文件名字符；中文、全角标点、空白都算边界，引用后面紧跟中文也不会吞进去；
 * - 最后一段必须带一个已知扩展名（或 `Dockerfile` 这类常见无扩展名文件）；
 * - 可以带 `:行号` 或 `:起始-结束`；
 * - 网址、绝对路径、`.` 与 `..` 段、代码块里的内容都不算。
 */
import { tokenize } from './composer-tokens.js'

export interface FileRef {
  readonly path: string
  readonly line?: number
}

/** 认作文件引用的扩展名（小写，不含点）。 */
const FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  // 代码
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'vue',
  'svelte',
  'astro',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'swift',
  'c',
  'h',
  'cc',
  'cpp',
  'cxx',
  'hpp',
  'hh',
  'cs',
  'php',
  'lua',
  'pl',
  'r',
  'm',
  'mm',
  'scala',
  'dart',
  'ex',
  'exs',
  'erl',
  'hrl',
  'hs',
  'clj',
  'cljs',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'bat',
  'cmd',
  // 标记与样式
  'html',
  'htm',
  'xhtml',
  'css',
  'scss',
  'sass',
  'less',
  'styl',
  'md',
  'mdx',
  'markdown',
  'txt',
  'rst',
  'adoc',
  'tex',
  'svg',
  'xml',
  'xsl',
  'xslt',
  // 数据与配置
  'json',
  'jsonc',
  'json5',
  'yml',
  'yaml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'properties',
  'env',
  'lock',
  'csv',
  'tsv',
  'sql',
  'graphql',
  'gql',
  'proto',
  'tf',
  'tfvars',
  'hcl',
  'nix',
  'ipynb',
  'map',
  'log',
  'diff',
  'patch',
  // 图片与其他二进制
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'bmp',
  'ico',
  'tif',
  'tiff',
  'heic',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'rar',
  '7z',
  'wasm',
  'ttf',
  'otf',
  'woff',
  'woff2',
  'mp3',
  'wav',
  'ogg',
  'mp4',
  'webm',
  'mov',
  'db',
  'sqlite',
  'sqlite3',
])

/** 常见、没有扩展名的文件。 */
const KNOWN_NAMES: ReadonlySet<string> = new Set([
  'Dockerfile',
  'Makefile',
  'Procfile',
  'Gemfile',
  'Rakefile',
  'Vagrantfile',
  'Justfile',
])

const MAX_PATH_LENGTH = 4096
/** 一条消息里最多确认多少个引用，和主进程的 `fs.exists` 上限一致。 */
const MAX_CANDIDATES = 200

/** 一个路径段里允许的字符。 */
const SEGMENT = '[A-Za-z0-9_.@+#$%-]+'
const PATH_ONLY = new RegExp(`^/?${SEGMENT}(?:/${SEGMENT})*$`)
const DRIVE_PATH_ONLY = new RegExp(`^[A-Za-z]:/${SEGMENT}(?:/${SEGMENT})*$`)
/** 正文里扫引用：前面不能紧挨路径字符（网址、更长的路径的一部分不算）。 */
const SCAN = new RegExp(`(?<![\\w./:@#$+-])${SEGMENT}(?:/${SEGMENT})*(?::\\d+(?:-\\d+)?)?`, 'g')
const ABS_SCAN = new RegExp(
  `(?<![\\w./:@#$+-])/(?:${SEGMENT}/)*${SEGMENT}(?::\\d+(?:-\\d+)?)?`,
  'g',
)
const DRIVE_SCAN = new RegExp(
  `(?<![\\w./:@#$+-])[A-Za-z]:[\\\\/](?:${SEGMENT}[\\\\/])*${SEGMENT}(?::\\d+(?:-\\d+)?)?`,
  'g',
)
const LINE_SUFFIX = /:(\d+)(?:-\d+)?$/
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/
const FILE_URL_PREFIX = /^file:\/\/(?:localhost)?/i
const FRAGMENT_LINE = /^L(\d+)(?:-L?\d+)?$/i

/** 最后一段是不是一个像样的文件名。 */
function looksLikeFile(filePath: string): boolean {
  if (filePath.length === 0 || filePath.length > MAX_PATH_LENGTH) return false
  const parts = filePath
    .replace(/^[A-Za-z]:\//, '')
    .replace(/^\//, '')
    .split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false
  const name = parts.at(-1) as string
  if (KNOWN_NAMES.has(name)) return true
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return false
  return FILE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

/**
 * 解析一个完整的文件名引用（整个字符串就是路径，可以带行号）。
 * 不是文件引用时返回 undefined。
 */
export function parseFileRef(raw: string): FileRef | undefined {
  const text = raw.trim()
  if (text === '' || text.length > MAX_PATH_LENGTH || text.includes('://')) return undefined
  const suffix = LINE_SUFFIX.exec(text)
  const rawPath = suffix === null ? text : text.slice(0, suffix.index)
  const filePath = rawPath.replace(/\\/g, '/')
  if (!PATH_ONLY.test(filePath) && !DRIVE_PATH_ONLY.test(filePath)) return undefined
  if (suffix !== null && Number(suffix[1]) < 1) return undefined
  if (!looksLikeFile(filePath)) return undefined
  return suffix === null ? { path: filePath } : { path: filePath, line: Number(suffix[1]) }
}

/**
 * 解析 Markdown 链接地址里的本地文件路径。
 *
 * 外部协议（http/https/mailto 等）与纯锚点不算；`file://` 前缀、百分号编码、
 * `?query` 与 `#fragment` 都去掉，`#L12` 形式的锚点保留为行号。
 */
export function parseLocalFileHref(href: string | undefined): FileRef | undefined {
  if (href === undefined) return undefined
  let value = href.trim()
  if (value === '' || value.startsWith('#')) return undefined
  if (FILE_URL_PREFIX.test(value)) {
    value = value.replace(FILE_URL_PREFIX, '')
    // Windows 的 file:///C:/... 去掉前缀后多一个斜杠。
    if (/^\/[A-Za-z]:[\\/]/.test(value)) value = value.slice(1)
  } else {
    if (value.startsWith('//')) return undefined
    if (URI_SCHEME.test(value) && !WINDOWS_DRIVE_PATH.test(value)) return undefined
  }
  let line: number | undefined
  const hash = value.indexOf('#')
  if (hash !== -1) {
    const match = FRAGMENT_LINE.exec(value.slice(hash + 1))
    if (match !== null) line = Number(match[1])
    value = value.slice(0, hash)
  }
  const query = value.indexOf('?')
  if (query !== -1) value = value.slice(0, query)
  try {
    value = decodeURIComponent(value)
  } catch {
    // 不是合法的百分号编码时按原样交给 parseFileRef 判断。
  }
  value = value.replace(/^\.[\\/]+/, '')
  if (line !== undefined && !LINE_SUFFIX.test(value)) value = `${value}:${line}`
  return parseFileRef(value)
}

interface TextRange {
  readonly start: number
  readonly end: number
}

interface MarkdownDestination extends TextRange {
  readonly href: string
}

/** 在一个 `](` 后面读 Markdown 行内链接目标；返回目标原文与在整段文字里的范围。 */
function readMarkdownDestination(text: string, afterOpen: number): MarkdownDestination | undefined {
  let start = afterOpen
  while (start < text.length && /\s/.test(text[start] as string)) start += 1
  if (start >= text.length) return undefined
  if (text[start] === '<') {
    const end = text.indexOf('>', start + 1)
    if (end === -1) return undefined
    return { href: text.slice(start + 1, end), start: start + 1, end }
  }
  let depth = 0
  for (let cursor = start; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (char === '\\') {
      cursor += 1
      continue
    }
    if (char === '(') {
      depth += 1
      continue
    }
    if (char === ')') {
      if (depth === 0) {
        return cursor === start
          ? undefined
          : { href: text.slice(start, cursor), start, end: cursor }
      }
      depth -= 1
      continue
    }
    if (depth === 0 && /\s/.test(char as string)) {
      return cursor === start ? undefined : { href: text.slice(start, cursor), start, end: cursor }
    }
  }
  return undefined
}

/** 找出 Markdown 里行内链接与引用式链接定义的目标（跳过图片）。 */
function markdownDestinations(text: string): MarkdownDestination[] {
  const result: MarkdownDestination[] = []
  const openBrackets: number[] = []
  for (let cursor = 0; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (char === '\\') {
      cursor += 1
      continue
    }
    if (char === '[') {
      openBrackets.push(cursor)
      continue
    }
    if (char !== ']') continue
    const open = openBrackets.pop()
    if (open === undefined || text[open - 1] === '!' || text[cursor + 1] !== '(') continue
    const destination = readMarkdownDestination(text, cursor + 2)
    if (destination !== undefined) result.push(destination)
  }
  for (const match of text.matchAll(/^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]+)>|(\S+))/gm)) {
    const href = match[1] ?? match[2]
    if (href === undefined) continue
    const offset = match[0].lastIndexOf(href)
    const start = match.index + offset
    result.push({ href, start, end: start + href.length })
  }
  return result
}

/** 把若干范围替换成空格，保持长度与偏移不变。 */
function blankRanges(text: string, ranges: readonly TextRange[]): string {
  if (ranges.length === 0) return text
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  let out = ''
  let cursor = 0
  for (const range of sorted) {
    if (range.start < cursor) continue
    out += text.slice(cursor, range.start) + ' '.repeat(range.end - range.start)
    cursor = range.end
  }
  return out + text.slice(cursor)
}

/**
 * 在一段普通文字里找文件引用。返回的位置是原文下标，按出现顺序排列。
 * 末尾当作句读的点会被去掉。
 */
export function fileRefsInText(
  text: string,
): { readonly ref: FileRef; readonly start: number; readonly end: number }[] {
  const refs: { ref: FileRef; start: number; end: number }[] = []
  const seen = new Set<number>()
  for (const pattern of [SCAN, ABS_SCAN, DRIVE_SCAN]) {
    for (const match of text.matchAll(pattern)) {
      const raw = match[0].replace(/\.+$/, '')
      const ref = parseFileRef(raw)
      if (ref === undefined || seen.has(match.index)) continue
      seen.add(match.index)
      refs.push({ ref, start: match.index, end: match.index + raw.length })
    }
  }
  refs.sort((a, b) => a.start - b.start)
  return refs
}

/**
 * 一段 Markdown 里需要确认是否存在的文件引用（正文与行内代码，不含代码块），去重，
 * 最多 {@link MAX_CANDIDATES} 个。
 */
export function fileRefCandidates(text: string): string[] {
  const tokens = tokenize(text)
  const codeRanges: TextRange[] = tokens
    .filter((token) => token.type === 'code')
    .map(({ start, end }) => ({ start, end }))
  // 代码与 Markdown 链接目标在正文扫描里替换成空格：目标按链接规则单独解析，不会重复加入。
  const codeBlanked = blankRanges(text, codeRanges)
  const destinations = markdownDestinations(codeBlanked)
  const prose = blankRanges(text, [
    ...codeRanges,
    ...destinations.map(({ start, end }) => ({ start, end })),
  ])
  const found: { readonly start: number; readonly ref: FileRef | undefined }[] = []
  for (const token of tokens) {
    if (token.type === 'code') {
      if (!token.text.startsWith('```')) {
        found.push({ start: token.start, ref: parseFileRef(token.text.slice(1, -1)) })
      }
    } else if (token.type === 'text') {
      for (const { ref, start } of fileRefsInText(prose.slice(token.start, token.end))) {
        found.push({ start: token.start + start, ref })
      }
    }
  }
  for (const destination of destinations) {
    found.push({ start: destination.start, ref: parseLocalFileHref(destination.href) })
  }
  found.sort((a, b) => a.start - b.start)
  const paths = new Set<string>()
  for (const { ref } of found) {
    if (ref !== undefined && !paths.has(ref.path) && paths.size < MAX_CANDIDATES) {
      paths.add(ref.path)
    }
  }
  return [...paths]
}
