/**
 * Agent 插件图标：远程图标经主进程取回成 `data:` 地址（界面的 CSP 不允许直接加载远程图片），
 * 已解析的 `data:` 图标直接使用。
 */
import type { IconSource } from '@cairn/protocol'
import { useEffect, useState, type CSSProperties } from 'react'
import { useOptionalSessionStore } from '../store-context.js'

const SVG_DATA_URL_PREFIX = 'data:image/svg+xml'

/**
 * 图标的 `data:` 地址：内联图片直接用；https 图标由主进程下载后返回。
 * 还没拿到或下载失败时为 undefined，调用方显示回退图标。
 */
export function usePluginIconUrl(source: IconSource | undefined): string | undefined {
  const providerIcon = useOptionalSessionStore((s) => s.providerIcon)
  const key = source === undefined ? '' : JSON.stringify(source)
  const inline = source?.icon?.startsWith('data:') === true ? source.icon : undefined
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly url?: string }>()
  useEffect(() => {
    if (source === undefined || inline !== undefined || providerIcon === undefined) return
    let cancelled = false
    void providerIcon(source).then((url) => {
      if (!cancelled) setLoaded(url === undefined ? { key } : { key, url })
    })
    return () => {
      cancelled = true
    }
    // source 每次渲染都是新对象，按内容（key）决定是否重新请求
  }, [key, providerIcon])
  if (inline !== undefined) return inline
  return loaded?.key === key ? loaded.url : undefined
}

/**
 * 已解析的图标图片。SVG 图标按 alpha 通道着色（`currentColor`），
 * 官方插件的线条图标因此能跟随深色/浅色主题，而不是固定渲染成黑色。
 */
export function PluginIconImage({
  url,
  className,
  style,
  onError,
}: {
  readonly url: string
  readonly className?: string
  readonly style?: CSSProperties
  readonly onError?: () => void
}) {
  if (url.startsWith(SVG_DATA_URL_PREFIX)) {
    return (
      <span
        aria-hidden
        data-plugin-icon={url}
        className={className}
        style={{
          ...style,
          backgroundColor: 'currentColor',
          maskImage: `url("${url}")`,
          maskPosition: 'center',
          maskRepeat: 'no-repeat',
          maskSize: 'contain',
        }}
      />
    )
  }
  return (
    <img
      data-plugin-icon={url}
      src={url}
      alt=""
      draggable={false}
      className={className}
      style={style}
      onError={onError}
    />
  )
}
