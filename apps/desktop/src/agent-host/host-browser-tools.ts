/**
 * 宿主侧浏览器预览工具注册（M13-07）。
 */
import type { ToolRegistry } from '@cairn/core'
import type { HostForMain, MainForHost, RpcEndpoint } from '@cairn/protocol'
import { createBrowserPreviewTool } from '@cairn/tools'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>

export interface HostBrowserPreviewInit {
  readonly modelConfig?:
    { readonly profile: { readonly supportsVision?: boolean | undefined } } | undefined
  readonly safeMode?: boolean | undefined
  readonly mode: string
}

export function registerHostBrowserPreviewTool(
  target: ToolRegistry,
  endpoint: HostEndpoint,
  init: HostBrowserPreviewInit,
): void {
  if (target.get('browser_preview')) return
  target.register(
    createBrowserPreviewTool({
      preview: (params) => endpoint.request('host.browser.preview', params),
      supportsVision: () => init.modelConfig?.profile.supportsVision === true,
      safeMode: () => init.safeMode === true,
      unattended: () => init.mode !== 'interactive',
    }),
  )
}
