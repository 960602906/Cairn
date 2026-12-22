/**
 * 助手正文的 Markdown 渲染（M2-03，视觉规范 §6）：标题、列表、表格、引用、行内代码与代码块（GFM）。
 * 不渲染原始 HTML（react-markdown 默认转义），链接地址经默认的 urlTransform 过滤（去掉 javascript: 等），
 * 点击后由主进程交给系统浏览器打开（security.ts）。
 *
 * 正文与行内代码里像文件名的引用（`file-refs.ts`）先批量问主进程是否存在，确认后点击在右侧打开；
 * 正文里的引用由 remark 插件换成 `#cairn-file=` 链接，再由 `a` / `code` 组件认出来。
 *
 * 代码块用代码卡片（M2-06）：语言取自 info string，
 * 重点行写在其后的花括号里（` ```ts {2,4-6} `）。
 *
 * 进行中的回复（`streaming`）按 `splitStableBlocks` 切块：已经写完的块缓存渲染结果，每次增量只重新解析
 * 最后一块；最后一块里的代码块高亮节流。回复完成后由已完成的消息按整段重新渲染。
 */
import {
  type ComponentProps,
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type ExtraProps,
  type UrlTransform,
} from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { stripArtifactVirtualPrefix, toArtifactVirtualPath } from '@cairn/protocol'
import { getMainApi } from './api.js'
import { CodeCard, parseLineRanges } from './CodeCard.js'
import { FileTypeIcon } from './file-icons.js'
import { fileRefCandidates, fileRefsInText, parseFileRef, parseLocalFileHref } from './file-refs.js'
import { HtmlSandboxPreview, isInteractivePreviewLang } from './HtmlSandboxPreview.js'
import { languageByName } from './languages.js'
import { linkClass } from './link-styles.js'
import { breakLongUnbrokenClass } from './text-wrap.js'
import { splitStableBlocks } from './markdown-blocks.js'
import { SegmentedControl } from './ui/index.js'

type Element = NonNullable<ExtraProps['node']>
type ElementContent = Element['children'][number]

const textOf = (nodes: readonly ElementContent[]): string =>
  nodes
    .map((n) => (n.type === 'text' ? n.value : n.type === 'element' ? textOf(n.children) : ''))
    .join('')

/** 正文里文件引用链接的地址前缀；`a` 组件据此把自己换成打开文件的按钮。 */
const FILE_REF_HREF = '#cairn-file='

/** mdast 的最小结构：只用到文本、链接和子节点。 */
interface MdNode {
  type: string
  value?: string
  url?: string
  children?: MdNode[]
}

/** 把一段文字按文件引用切开：普通文字保持原样，引用换成 `#cairn-file=` 链接。 */
function splitTextNode(value: string): MdNode[] {
  const refs = fileRefsInText(value)
  if (refs.length === 0) return [{ type: 'text', value }]
  const nodes: MdNode[] = []
  let cursor = 0
  for (const { start, end } of refs) {
    if (start > cursor) nodes.push({ type: 'text', value: value.slice(cursor, start) })
    nodes.push({
      type: 'link',
      url: `${FILE_REF_HREF}${encodeURIComponent(value.slice(start, end))}`,
      children: [{ type: 'text', value: value.slice(start, end) }],
    })
    cursor = end
  }
  if (cursor < value.length) nodes.push({ type: 'text', value: value.slice(cursor) })
  return nodes
}

/** 递归处理整棵树；链接、代码、图片里面不再找。 */
function linkifyFileRefs(node: MdNode): void {
  const children = node.children
  if (children === undefined) return
  const next: MdNode[] = []
  for (const child of children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      next.push(...splitTextNode(child.value))
      continue
    }
    if (
      child.type !== 'link' &&
      child.type !== 'inlineCode' &&
      child.type !== 'code' &&
      child.type !== 'html' &&
      child.type !== 'image'
    ) {
      linkifyFileRefs(child)
    }
    next.push(child)
  }
  node.children = next
}

/** remark 插件：正文里的文件名换成可识别的链接。 */
export function remarkFileRefs() {
  return (tree: unknown) => {
    linkifyFileRefs(tree as MdNode)
  }
}

/** 从链接地址里取出引用原文；不是文件引用链接时返回 undefined。 */
export function fileRefFromHref(href: string | undefined): string | undefined {
  if (href === undefined || !href.startsWith(FILE_REF_HREF)) return undefined
  try {
    return decodeURIComponent(href.slice(FILE_REF_HREF.length))
  } catch {
    return undefined
  }
}

/** 代码块的语言、重点行与正文；结构不是 `<pre><code>` 时返回 undefined。 */
export function codeBlockOf(pre: Element | undefined) {
  const code = pre?.children.find((c): c is Element => c.type === 'element')
  if (!code || code.tagName !== 'code') return undefined
  const classes = code.properties['className']
  const lang = (Array.isArray(classes) ? classes : [])
    .map(String)
    .find((c) => c.startsWith('language-'))
    ?.slice('language-'.length)
  const meta = (code.data as { meta?: unknown } | undefined)?.meta
  return {
    lang,
    highlightLines: parseLineRanges(typeof meta === 'string' ? meta : undefined),
    text: textOf(code.children).replace(/\n$/, ''),
  }
}

/** 所在的块还在流式输出：代码块交给 `CodeCard` 的 `streaming`。 */
const StreamingContext = createContext(false)
const CodeWrapContext = createContext(false)
const SessionIdContext = createContext<string | undefined>(undefined)

const artifactImageCache = new Map<string, string>()

function ArtifactImage({
  sessionId,
  path,
  alt,
}: {
  readonly sessionId: string | undefined
  readonly path: string
  readonly alt: string | undefined
}) {
  const cacheKey = sessionId === undefined ? undefined : `${sessionId}:${path}`
  const [dataUrl, setDataUrl] = useState<string | undefined>(() =>
    cacheKey === undefined ? undefined : artifactImageCache.get(cacheKey),
  )
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (sessionId === undefined || cacheKey === undefined) return
    const api = getMainApi()
    if (!api) return
    let alive = true
    const load = () => {
      void api
        .request('artifact.read', { sessionId, path })
        .then((res) => {
          if (!alive) return
          if (res.content.kind === 'image') {
            artifactImageCache.set(cacheKey, res.content.dataUrl)
            setDataUrl(res.content.dataUrl)
            setFailed(false)
          } else {
            setFailed(true)
          }
        })
        .catch(() => {
          if (alive) setFailed(true)
        })
    }
    load()
    const unsubscribe = api.on('artifact.changed', (event) => {
      if (event.sessionId === sessionId) load()
    })
    return () => {
      alive = false
      unsubscribe?.()
    }
  }, [cacheKey, path, sessionId])

  if (dataUrl !== undefined) {
    return (
      <img
        src={dataUrl}
        alt={alt ?? ''}
        className="my-3 max-h-[520px] max-w-full rounded-card border-hairline border-hair bg-sunk object-contain"
      />
    )
  }

  if (failed || sessionId === undefined || getMainApi() === undefined) {
    return (
      <span className="text-note text-muted">
        {alt && alt !== '' ? alt : toArtifactVirtualPath(path)}
      </span>
    )
  }

  return (
    <span
      aria-label={alt ?? path}
      className="my-3 block h-24 w-48 animate-pulse rounded-card border-hairline border-hair bg-sunk"
    />
  )
}

function InteractiveWidgetBlock({
  code,
  lang,
  streaming,
  codeWrap,
}: {
  readonly code: string
  readonly lang: string | undefined
  readonly streaming: boolean
  readonly codeWrap: boolean
}) {
  const { t } = useTranslation('session')
  const [mode, setMode] = useState<'preview' | 'source'>('preview')
  return (
    <div className="my-3 overflow-hidden rounded-card border-hairline border-hair bg-raise">
      <div className="flex items-center justify-between gap-2 border-b-hairline border-hair bg-sunk px-3 py-1.5">
        <span className="font-mono text-note text-muted">{lang ?? 'ui-widget'}</span>
        <SegmentedControl
          label={t('artifacts.preview')}
          value={mode}
          options={[
            { value: 'preview', label: t('artifacts.preview') },
            { value: 'source', label: t('artifacts.source') },
          ]}
          onChange={setMode}
        />
      </div>
      {mode === 'preview' ? (
        <div className="p-2">
          <HtmlSandboxPreview html={code} streaming={streaming} />
        </div>
      ) : (
        <CodeCard
          code={code}
          language={languageByName('html')}
          languageName={lang}
          streaming={streaming}
          defaultWrap={codeWrap}
        />
      )}
    </div>
  )
}

/** 行内代码：默认映射、`activeComponents` 与代码里的文件引用共用一套。 */
const inlineCodeClass =
  'inline rounded-xs bg-sunk px-[5px] py-px font-mono text-[0.87em] text-fg [overflow-wrap:anywhere] whitespace-break-spaces'

/** 正文里的普通链接：默认映射与 `activeComponents` 共用，避免两处各写一遍。 */
function MarkdownLink({ node: _node, ...props }: ComponentProps<'a'> & ExtraProps) {
  return <a className={linkClass} target="_blank" rel="noreferrer" {...props} />
}

function linkTextOf(node: Element | undefined, fallback: string): string {
  const text = node === undefined ? '' : textOf(node.children)
  return text === '' ? fallback : text
}

/** 没有路径解析能力时，本地文件链接按普通文字显示，不再渲染成点不开的链接。 */
function MarkdownAnchor({
  node: _node,
  href,
  children,
  ...props
}: ComponentProps<'a'> & ExtraProps) {
  if (parseLocalFileHref(href) !== undefined) return <span>{children}</span>
  return (
    <MarkdownLink {...props} href={href}>
      {children}
    </MarkdownLink>
  )
}

/** 保留本地文件链接与 `#cairn-file=`，其余地址沿用默认过滤（去掉 javascript: 等）。 */
const markdownUrlTransform: UrlTransform = (url, key) =>
  key === 'href' && parseLocalFileHref(url) !== undefined ? url : defaultUrlTransform(url)

const components: Components = {
  h1: (props) => <h3 className="mt-5 mb-2 text-heading text-fg first:mt-0" {...strip(props)} />,
  h2: (props) => <h3 className="mt-5 mb-2 text-heading text-fg first:mt-0" {...strip(props)} />,
  h3: (props) => (
    <h4
      className="mt-4 mb-1.5 text-body leading-snug font-semibold text-fg first:mt-0"
      {...strip(props)}
    />
  ),
  h4: (props) => (
    <h4
      className="mt-4 mb-1.5 text-body leading-snug font-semibold text-fg first:mt-0"
      {...strip(props)}
    />
  ),
  h5: (props) => <h5 className="mt-3 mb-1 font-semibold text-fg first:mt-0" {...strip(props)} />,
  h6: (props) => <h6 className="mt-3 mb-1 font-semibold text-fg2 first:mt-0" {...strip(props)} />,
  p: (props) => (
    <p className={`my-2.5 first:mt-0 last:mb-0 ${breakLongUnbrokenClass}`} {...strip(props)} />
  ),
  ul: (props) => <ul className="my-2.5 list-disc pl-6 marker:text-faint" {...strip(props)} />,
  ol: (props) => <ol className="my-2.5 list-decimal pl-6 marker:text-muted" {...strip(props)} />,
  li: (props) => <li className={`my-1 pl-1 ${breakLongUnbrokenClass}`} {...strip(props)} />,
  blockquote: (props) => (
    <blockquote
      className={`my-3 border-l-2 border-hair2 pl-3.5 text-fg2 ${breakLongUnbrokenClass}`}
      {...strip(props)}
    />
  ),
  hr: () => <hr className="my-5 border-0 border-t-hairline border-hair2" />,
  a: MarkdownAnchor,
  table: (props) => (
    <div className="my-3 overflow-x-auto rounded-card shadow-hair2">
      <table className="w-full border-collapse text-ui" {...strip(props)} />
    </div>
  ),
  th: (props) => (
    <th
      className="border-b-hairline border-hair2 bg-sunk px-3 py-2 text-left font-semibold text-fg"
      {...strip(props)}
    />
  ),
  td: (props) => (
    <td className="border-b-hairline border-hair px-3 py-2 align-top" {...strip(props)} />
  ),
  pre: (props) => {
    const streaming = useContext(StreamingContext)
    const codeWrap = useContext(CodeWrapContext)
    const block = codeBlockOf(props.node)
    if (!block) {
      return (
        <pre
          className="my-3 overflow-x-auto rounded-card bg-code-bg px-4 py-3 font-mono text-code shadow-hair2 [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit"
          {...strip(props)}
        />
      )
    }
    if (isInteractivePreviewLang(block.lang)) {
      return (
        <InteractiveWidgetBlock
          code={block.text}
          lang={block.lang}
          streaming={streaming}
          codeWrap={codeWrap}
        />
      )
    }
    return (
      <CodeCard
        code={block.text}
        language={languageByName(block.lang)}
        languageName={block.lang}
        highlightLines={block.highlightLines}
        streaming={streaming}
        defaultWrap={codeWrap}
      />
    )
  },
  code: (props) => <code className={inlineCodeClass} {...strip(props)} />,
  img: ({ node: _node, src, alt, ...props }) => {
    const sessionId = useContext(SessionIdContext)
    const artifactPath = src === undefined ? undefined : stripArtifactVirtualPrefix(src)
    if (artifactPath !== undefined && artifactPath !== '') {
      return <ArtifactImage sessionId={sessionId} path={artifactPath} alt={alt} />
    }
    return (
      <img
        src={src}
        alt={alt ?? ''}
        className="my-3 max-h-[520px] max-w-full rounded-card border-hairline border-hair bg-sunk object-contain"
        {...props}
      />
    )
  },
}

/** 去掉 react-markdown 传入的 `node`，不让它落到 DOM 属性上。 */
function strip<T extends { node?: unknown }>({ node: _node, ...rest }: T): Omit<T, 'node'> {
  return rest
}

export interface MarkdownProps {
  readonly text: string
  /** 当前会话 ID；用于解析 `@artifacts/...` 内嵌图片。 */
  readonly sessionId?: string | undefined
  /**
   * 批量把正文与行内代码里的文件引用解析成项目内的相对路径（引用 → 真实路径）。
   * 解析成功的引用变成可点的路径；省略时保持原样（例如设置页预览）。
   */
  readonly resolvePaths?:
    ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined
  /** 点击可点的路径；`path` 是项目内的真实路径，`line` 是冒号后面的行号。 */
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  /** 流式输出时可选的防抖毫秒数，避免每个 token 产生重复 IPC 请求。 */
  readonly debounceMs?: number
  /**
   * 进行中的回复（性能）：文本每次增量都会变长，按块渲染，已经写完的块不再重新解析；
   * 最后一块里的代码块高亮节流。
   */
  readonly streaming?: boolean
  /** 窄侧栏等场景：代码块默认换行，避免长行贴边裁切。 */
  readonly codeWrap?: boolean
}

const EMPTY_RESOLVED: ReadonlyMap<string, string> = new Map()
const NO_MISSING: readonly string[] = []
const REMARK_PLUGINS = [remarkGfm]
const REMARK_PLUGINS_WITH_FILES = [remarkGfm, remarkFileRefs]

type ResolvePathsFn = NonNullable<MarkdownProps['resolvePaths']>
const RESOLVED_CACHE_MAX = 2000
/**
 * 按 `resolvePaths` 实例缓存文件存在性（命中记真实路径，不存在记 null）。
 * 虚拟滚动卸载后重新挂载、或同一会话多条消息引用相同路径时，首帧同步命中，不发重复 IPC 也不触发二次重排。
 */
const resolvedPathCaches = new WeakMap<ResolvePathsFn, Map<string, string | null>>()

function getPathCache(resolvePaths: ResolvePathsFn): Map<string, string | null> {
  let cache = resolvedPathCaches.get(resolvePaths)
  if (cache === undefined) {
    cache = new Map()
    resolvedPathCaches.set(resolvePaths, cache)
  }
  return cache
}

/** 正文与行内代码里确认过存在的文件引用，点击在右侧打开。 */
function FileRefLink({
  raw,
  target,
  line,
  onOpenFile,
}: {
  readonly raw: string
  readonly target: string
  readonly line: number | undefined
  readonly onOpenFile: (path: string, line?: number) => void
}) {
  return (
    <button
      type="button"
      title={raw}
      onClick={() => onOpenFile(target, line)}
      className={`inline-flex max-w-full cursor-pointer items-center gap-1 rounded-micro outline-none focus-visible:ring-1 focus-visible:ring-accent ${linkClass}`}
    >
      <FileTypeIcon name={target} className="size-3" />
      <span className="truncate">{raw}</span>
    </button>
  )
}

const MarkdownBody = memo(function MarkdownBody({
  text,
  sessionId,
  resolvePaths,
  onOpenFile,
  debounceMs = 0,
  streaming = false,
  codeWrap = false,
}: MarkdownProps) {
  const [cacheVersion, setCacheVersion] = useState(0)
  const candidates = useMemo(() => fileRefCandidates(text), [text])
  const { resolved, missing } = useMemo(() => {
    if (resolvePaths === undefined || onOpenFile === undefined || candidates.length === 0) {
      return { resolved: EMPTY_RESOLVED, missing: NO_MISSING }
    }
    const cache = getPathCache(resolvePaths)
    let hits: Map<string, string> | undefined
    let uncached: string[] | undefined
    for (const candidate of candidates) {
      if (!cache.has(candidate)) {
        uncached ??= []
        uncached.push(candidate)
        continue
      }
      const target = cache.get(candidate)
      if (target !== null && target !== undefined) {
        hits ??= new Map()
        hits.set(candidate, target)
      }
    }
    return { resolved: hits ?? EMPTY_RESOLVED, missing: uncached ?? NO_MISSING }
  }, [candidates, resolvePaths, onOpenFile, cacheVersion])
  const missingKey = useMemo(() => missing.join('\0'), [missing])

  useEffect(() => {
    // 没有点击处理或全部候选已命中缓存时不必问主进程。
    if (resolvePaths === undefined || onOpenFile === undefined || missing.length === 0) {
      return
    }
    let alive = true
    const cache = getPathCache(resolvePaths)
    const pending = missing
    const check = () => {
      void resolvePaths(pending).then((paths) => {
        let foundHit = false
        for (const candidate of pending) {
          const target = paths.get(candidate)
          if (target !== undefined) foundHit = true
          cache.set(candidate, target ?? null)
          if (cache.size > RESOLVED_CACHE_MAX) {
            const oldest = cache.keys().next().value
            if (oldest !== undefined) cache.delete(oldest)
          }
        }
        if (alive && foundHit) setCacheVersion((version) => version + 1)
      })
    }
    if (debounceMs > 0) {
      const timer = setTimeout(check, debounceMs)
      return () => {
        alive = false
        clearTimeout(timer)
      }
    }
    check()
    return () => {
      alive = false
    }
  }, [missingKey, onOpenFile, resolvePaths, debounceMs])

  const activeComponents = useMemo<Components>(() => {
    if (resolvePaths === undefined || onOpenFile === undefined) return components
    return {
      ...components,
      a: ({ node, href, children, ...props }) => {
        const refRaw = fileRefFromHref(href)
        const local = refRaw === undefined ? parseLocalFileHref(href) : undefined
        if (refRaw !== undefined || local !== undefined) {
          const parsed = refRaw !== undefined ? parseFileRef(refRaw) : local
          const target = parsed === undefined ? undefined : resolved.get(parsed.path)
          if (parsed !== undefined && target !== undefined) {
            const raw =
              refRaw !== undefined
                ? refRaw
                : linkTextOf(
                    node,
                    parsed.line === undefined ? parsed.path : `${parsed.path}:${parsed.line}`,
                  )
            return (
              <FileRefLink raw={raw} target={target} line={parsed.line} onOpenFile={onOpenFile} />
            )
          }
          // 解析不到的文件名保持普通文字，不显示成链接。
          return <span>{children}</span>
        }
        return (
          <MarkdownLink {...props} href={href}>
            {children}
          </MarkdownLink>
        )
      },
      code: (props) => {
        const raw = props.node ? textOf(props.node.children) : String(props.children ?? '')
        const parsed = parseFileRef(raw)
        const target = parsed === undefined ? undefined : resolved.get(parsed.path)
        if (parsed !== undefined && target !== undefined) {
          return (
            <code className={inlineCodeClass}>
              <FileRefLink raw={raw} target={target} line={parsed.line} onOpenFile={onOpenFile} />
            </code>
          )
        }
        return <code className={inlineCodeClass} {...strip(props)} />
      },
    }
  }, [resolved, onOpenFile, resolvePaths])

  return (
    <SessionIdContext.Provider value={sessionId}>
      <StreamingContext.Provider value={streaming}>
        <CodeWrapContext.Provider value={codeWrap}>
          <ReactMarkdown
            remarkPlugins={
              resolvePaths === undefined || onOpenFile === undefined
                ? REMARK_PLUGINS
                : REMARK_PLUGINS_WITH_FILES
            }
            components={activeComponents}
            urlTransform={markdownUrlTransform}
          >
            {text}
          </ReactMarkdown>
        </CodeWrapContext.Provider>
      </StreamingContext.Provider>
    </SessionIdContext.Provider>
  )
})

export function Markdown(props: MarkdownProps) {
  const { text, streaming = false } = props
  const blocks = useMemo(() => (streaming ? splitStableBlocks(text) : undefined), [streaming, text])
  if (blocks === undefined) return <MarkdownBody {...props} />
  // 前面的块写完后文本不再变化，`MarkdownBody` 的 memo 让它们跳过重渲染；只有最后一块还在流式输出。
  const last = blocks.length - 1
  return blocks.map((block, index) => (
    <MarkdownBody key={index} {...props} text={block} streaming={index === last} />
  ))
}
