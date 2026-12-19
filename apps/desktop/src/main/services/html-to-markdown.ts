/**
 * 轻量 HTML→Markdown 提取器（M13-01）。
 *
 * 不引入 DOM 依赖：先剥离脚本 / 样式 / 隐藏容器，再保护 `<pre>` 与 `<code>`，转换链接、图片、
 * 强调、列表、标题、引用与表格，最后解码实体并压缩空行。目标是给模型一份可读正文，不追求
 * 完整的 HTML 规范兼容；无法识别的标签按纯文本处理。
 */

export interface HtmlToMarkdownOptions {
  /** 用于把相对链接 / 图片地址解析成绝对地址。 */
  readonly baseUrl?: string
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  bull: '•',
  times: '×',
  divide: '÷',
}

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const value = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : whole
    }
    if (body.startsWith('#')) {
      const value = Number.parseInt(body.slice(1), 10)
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : whole
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

const absoluteUrl = (value: string, baseUrl: string | undefined): string => {
  const trimmed = value.trim()
  if (baseUrl === undefined || trimmed === '') return trimmed
  try {
    return new URL(trimmed, baseUrl).toString()
  } catch {
    return trimmed
  }
}

const attribute = (attributes: string, name: string): string | undefined => {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(
    attributes,
  )
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

const stripTags = (html: string): string => html.replace(/<[^>]*>/g, '')

const codeFence = (code: string): string => {
  const longest = Math.max(0, ...Array.from(code.matchAll(/`+/g), (match) => match[0].length))
  return '`'.repeat(Math.max(3, longest + 1))
}

const inlineCode = (code: string): string => {
  const trimmed = code.replace(/\s+/g, ' ').trim()
  if (trimmed === '') return ''
  return trimmed.includes('`') ? `\`\` ${trimmed} \`\`` : `\`${trimmed}\``
}

export function htmlToMarkdown(html: string, options: HtmlToMarkdownOptions = {}): string {
  const baseUrl = options.baseUrl
  let text = html.replace(/\r\n?/g, '\n')

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(text)
  const title = titleMatch ? decodeHtmlEntities(stripTags(titleMatch[1]!)).trim() : ''
  text = text.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, '')

  text = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(
      /<(script|style|noscript|template|svg|canvas|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1>/gi,
      '',
    )
    .replace(
      /<(script|style|noscript|template|svg|canvas|iframe|object|embed|form)\b[^>]*\/?>/gi,
      '',
    )

  const protectedBlocks: string[] = []
  const sentinel = '\uE000'
  const protect = (value: string): string => {
    const token = `${sentinel}BLOCK${protectedBlocks.length}${sentinel}`
    protectedBlocks.push(value)
    return token
  }

  // 先保护代码块，避免里面的 `<`、`*` 被后续规则改写。
  text = text.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi, (_whole, attributes: string, body) => {
    const language =
      /language-([a-zA-Z0-9+#._-]+)/.exec(attributes)?.[1] ??
      /class\s*=\s*["'][^"']*language-([a-zA-Z0-9+#._-]+)/i.exec(body)?.[1] ??
      ''
    const code = decodeHtmlEntities(stripTags(body))
      .replace(/^\n+|\n+$/g, '')
      .replace(/\t/g, '  ')
    const fence = codeFence(code)
    return protect(`${fence}${language}\n${code}\n${fence}`)
  })
  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_whole, body) =>
    protect(inlineCode(decodeHtmlEntities(stripTags(body)))),
  )

  // 链接与图片：地址按最终 URL 解析成绝对地址。
  text = text
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_whole, attributes: string, body) => {
      const href = attribute(attributes, 'href')
      const label = decodeHtmlEntities(stripTags(body)).replace(/\s+/g, ' ').trim()
      if (!href || label === '') return label
      return `[${label}](${absoluteUrl(decodeHtmlEntities(href), baseUrl)})`
    })
    .replace(/<img\b([^>]*?)\/?>/gi, (_whole, attributes: string) => {
      const src = attribute(attributes, 'src')
      if (!src) return ''
      const alt = decodeHtmlEntities(attribute(attributes, 'alt') ?? '')
        .replace(/\s+/g, ' ')
        .trim()
      return `![${alt}](${absoluteUrl(decodeHtmlEntities(src), baseUrl)})`
    })

  text = text
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<(del|s|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi, '~~$2~~')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')

  text = text.replace(/<(ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_whole, tag: string, body) => {
    let index = 0
    const items = body.replace(
      /<li\b[^>]*>([\s\S]*?)<\/li>/gi,
      (_item: string, content: string) => {
        index += 1
        const marker = tag.toLowerCase() === 'ol' ? `${index}.` : '-'
        const clean = content.replace(/\s+/g, ' ').trim()
        return clean === '' ? '' : `\n${marker} ${clean}`
      },
    )
    return `\n${items}\n`
  })

  text = text
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_whole, level: string, body) => {
      const clean = body.replace(/\s+/g, ' ').trim()
      return clean === '' ? '' : `\n\n${'#'.repeat(Number(level))} ${clean}\n\n`
    })
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_whole, body: string) => {
      const clean = body
        .replace(
          /<\/?(p|div|section|article|header|footer|main|aside|nav|figure|figcaption|address|dl|dt|dd)\b[^>]*>/gi,
          ' ',
        )
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter((line) => line !== '')
        .map((line) => `> ${line}`)
        .join('\n')
      return clean === '' ? '' : `\n\n${clean}\n\n`
    })

  text = text
    .replace(/<tr\b[^>]*>/gi, '\n')
    .replace(/<\/(td|th)\s*>/gi, ' | ')
    .replace(/<\/?(table|thead|tbody|tfoot|t[hd])\b[^>]*>/gi, '')
    .replace(
      /<\/?(p|div|section|article|header|footer|main|aside|nav|figure|figcaption|address|dl|dt|dd)\b[^>]*>/gi,
      '\n\n',
    )
    .replace(/<\/?(span|label|abbr|time|mark|small|sub|sup|u)\b[^>]*>/gi, '')

  // 剩下的未知标签按纯文本处理；保留受保护的代码占位符。
  text = text.replace(/<[^>]+>/g, '')
  text = decodeHtmlEntities(text)

  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, '').replace(/^[ \t]+/g, ''))
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  const marker = new RegExp(`${sentinel}BLOCK(\\d+)${sentinel}`, 'g')
  text = text.replace(marker, (_whole, index: string) => protectedBlocks[Number(index)]!)

  if (title !== '' && !text.startsWith(`# ${title}`)) {
    text = text === '' ? `# ${title}` : `# ${title}\n\n${text}`
  }
  return text
}
