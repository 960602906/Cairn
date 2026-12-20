/**
 * 本地浏览器预览（M13-07）：只允许回环 HTTP 地址，截图经 blob 存储跨进程传递。
 */
import { z } from 'zod'
import { Id } from './common.js'

const LOCAL_PREVIEW_URL = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::([0-9]{1,5}))?(?:[/?#][^\s]*)?$/i

/** 预览安全守卫：只允许 `http://127.0.0.1:*` 与 `http://localhost:*`，拒绝凭据、其他协议与主机。 */
export function isAllowedPreviewUrl(raw: string): boolean {
  const value = raw.trim()
  if (value === '' || /\s/.test(value)) return false
  const match = LOCAL_PREVIEW_URL.exec(value)
  if (!match) return false
  if (match[1] === undefined) return true
  const port = Number(match[1])
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

export const PreviewConsoleEntry = z.object({
  level: z.enum(['warning', 'error']),
  message: z.string(),
  line: z.number().int().nonnegative().optional(),
  source: z.string().optional(),
})
export type PreviewConsoleEntry = z.infer<typeof PreviewConsoleEntry>

export const BrowserPreviewScreenshot = z.object({
  /** 内容寻址 blob（ADR-0052）；事件落库只保留 blobRef。 */
  blobRef: Id,
  mimeType: z.string().min(1),
  /** base64；仅主进程 → 宿主的内存传输使用，不落库。 */
  data: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})
export type BrowserPreviewScreenshot = z.infer<typeof BrowserPreviewScreenshot>

export const BrowserPreviewResult = z.object({
  url: z.string(),
  title: z.string(),
  domText: z.string(),
  consoleEntries: z.array(PreviewConsoleEntry),
  failures: z.array(z.string()),
  screenshot: BrowserPreviewScreenshot.optional(),
})
export type BrowserPreviewResult = z.infer<typeof BrowserPreviewResult>
