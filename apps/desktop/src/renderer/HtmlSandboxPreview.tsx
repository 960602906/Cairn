/**
 * 受控沙箱 HTML 交互预览组件：
 * - 仅启用 `sandbox="allow-scripts"`（不授予 `allow-same-origin`），防止访问主应用 DOM/IPC/存储；
 * - 注入严格 CSP（禁止外链网络请求与导航）与当前主题变量；
 * - 通过 `ResizeObserver` + `postMessage` 自适应高度，避免内部多余滚动条。
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getMainApi } from './api.js'
import { Shimmer } from './ui/index.js'

const INTERACTIVE_PREVIEW_LANGS: ReadonlySet<string> = new Set([
  'ui-widget',
  'html-preview',
  'preview-html',
])

export function isInteractivePreviewLang(lang: string | undefined): boolean {
  return lang !== undefined && INTERACTIVE_PREVIEW_LANGS.has(lang.toLowerCase())
}

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`

const HEIGHT_MSG_TYPE = 'cairn-sandbox-height'

function readThemeVariables(): { readonly dark: boolean; readonly cssVars: string } {
  if (typeof document === 'undefined') {
    return { dark: false, cssVars: '' }
  }
  const root = document.documentElement
  const dark = root.dataset.theme === 'dark' || root.classList.contains('dark')
  const style = getComputedStyle(root)
  const names = [
    '--bg-chrome',
    '--bg-paper',
    '--bg-raise',
    '--bg-sunk',
    '--bg-sunk2',
    '--fg',
    '--fg2',
    '--muted',
    '--faint',
    '--accent',
    '--ok',
    '--warn',
    '--danger',
    '--hair',
    '--hair2',
  ]
  const pairs: string[] = []
  for (const name of names) {
    const val = style.getPropertyValue(name).trim()
    if (val !== '') pairs.push(`${name}:${val};`)
  }
  return { dark, cssVars: pairs.join('') }
}

export function buildSandboxedHtml(rawHtml: string, token: string): string {
  const { dark, cssVars } = readThemeVariables()
  const baseStyle = `<style>
:root { color-scheme: ${dark ? 'dark' : 'light'}; ${cssVars} }
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: transparent; color: var(--fg, CanvasText); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 13px; line-height: 1.5; -webkit-font-smoothing: antialiased; }
</style>`
  const safeToken = JSON.stringify(token)
  const resizeScript = `<script>
(() => {
  const token = ${safeToken};
  const report = () => {
    const body = document.body;
    const doc = document.documentElement;
    if (!body || !doc) return;
    const height = Math.ceil(Math.max(body.scrollHeight, doc.scrollHeight));
    window.parent.postMessage({ type: '${HEIGHT_MSG_TYPE}', token, height }, '*');
  };
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(report);
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  window.addEventListener('load', report);
  document.addEventListener('DOMContentLoaded', report);
  setTimeout(report, 30);
})();
</script>`

  const headInject = `${CSP_META}\n${baseStyle}`
  if (/<head[\s>]/i.test(rawHtml)) {
    const withHead = rawHtml.replace(/<head([^>]*)>/i, `<head$1>\n${headInject}`)
    return /<\/body>/i.test(withHead)
      ? withHead.replace(/<\/body>/i, `${resizeScript}\n</body>`)
      : `${withHead}\n${resizeScript}`
  }
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
${headInject}
</head>
<body>
${rawHtml}
${resizeScript}
</body>
</html>`
}

export function HtmlSandboxPreview({
  html,
  title,
  streaming = false,
  minHeight = 96,
  maxHeight = 680,
}: {
  readonly html: string
  readonly title?: string | undefined
  readonly streaming?: boolean | undefined
  readonly minHeight?: number | undefined
  readonly maxHeight?: number | undefined
}) {
  const { t } = useTranslation('session')
  const token = useId()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [height, setHeight] = useState(minHeight)
  const [ready, setReady] = useState(false)
  const useProtocolSandbox = getMainApi() !== undefined

  const srcDoc = useMemo(
    () => (streaming ? '' : buildSandboxedHtml(html, token)),
    [html, streaming, token],
  )

  useEffect(() => {
    if (streaming || !useProtocolSandbox || !ready) return
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'cairn-sandbox-render', html: srcDoc },
      '*',
    )
  }, [ready, srcDoc, streaming, useProtocolSandbox])

  useEffect(() => {
    if (streaming) return
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as { type?: unknown; token?: unknown; height?: unknown } | null
      if (data !== null && typeof data === 'object' && data.type === 'cairn-sandbox-ready') {
        setReady(true)
        return
      }
      if (
        data !== null &&
        typeof data === 'object' &&
        data.type === HEIGHT_MSG_TYPE &&
        data.token === token &&
        typeof data.height === 'number' &&
        Number.isFinite(data.height)
      ) {
        const clamped = Math.max(minHeight, Math.min(maxHeight, Math.ceil(data.height)))
        setHeight(clamped)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [maxHeight, minHeight, streaming, token])

  if (streaming) {
    return (
      <div className="flex items-center gap-2 rounded-card border-hairline border-hair bg-sunk px-3.5 py-3 text-note text-muted">
        <Shimmer>{t('artifacts.loading')}</Shimmer>
      </div>
    )
  }

  return (
    <iframe
      ref={iframeRef}
      title={title ?? t('artifacts.preview')}
      sandbox="allow-scripts"
      {...(useProtocolSandbox ? { src: 'cairn-sandbox://widget' } : { srcDoc })}
      style={{ height }}
      className="block w-full border-0 bg-transparent"
    />
  )
}
