/** 网页工具（M13-01）：主进程网页抓取 / 搜索的结果形状与凭据引用。 */
import { z } from 'zod'

export const WebSearchProvider = z.enum(['brave', 'tavily'])
export type WebSearchProvider = z.infer<typeof WebSearchProvider>

/** 一次网页抓取的结果；`text` 已转成 Markdown 并包在不可信数据边界内。 */
export const WebFetchResult = z.object({
  url: z.string(),
  finalUrl: z.string(),
  status: z.number().int(),
  contentType: z.string(),
  text: z.string(),
  truncated: z.boolean(),
})
export type WebFetchResult = z.infer<typeof WebFetchResult>

export const WebSearchResult = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
})
export type WebSearchResult = z.infer<typeof WebSearchResult>

export const WebSearchResponse = z.object({
  provider: WebSearchProvider,
  results: z.array(WebSearchResult),
})
export type WebSearchResponse = z.infer<typeof WebSearchResponse>

/** 搜索服务 API Key 在 `LocalKeyStore` 中的引用名；不含明文。 */
export const WEB_SEARCH_CREDENTIAL_REFS = {
  brave: 'websearch.brave',
  tavily: 'websearch.tavily',
} as const satisfies Readonly<Record<WebSearchProvider, string>>
