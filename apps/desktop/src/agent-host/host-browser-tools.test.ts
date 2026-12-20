import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry, type ToolContext } from '@cairn/core'
import type { BrowserPreviewResult } from '@cairn/protocol'
import { registerHostBrowserPreviewTool } from './host-browser-tools.js'

type HostEndpoint = Parameters<typeof registerHostBrowserPreviewTool>[1]

const result: BrowserPreviewResult = {
  url: 'http://localhost:3000/',
  title: 'Demo',
  domText: 'Hello',
  consoleEntries: [{ level: 'error', message: 'boom' }],
  failures: [],
  screenshot: {
    blobRef: 'a'.repeat(64),
    mimeType: 'image/png',
    data: 'BASE64',
    width: 100,
    height: 50,
  },
}

function setup(options: {
  modelConfig?: { profile: { supportsVision?: boolean } }
  safeMode?: boolean
  mode?: string
  reject?: boolean
}) {
  const request = vi.fn(async () =>
    options.reject ? Promise.reject(new Error('preview unavailable')) : result,
  )
  const registry = createToolRegistry()
  const endpoint = { request } as unknown as HostEndpoint
  registerHostBrowserPreviewTool(registry, endpoint, {
    ...(options.modelConfig ? { modelConfig: options.modelConfig } : {}),
    ...(options.safeMode === undefined ? {} : { safeMode: options.safeMode }),
    mode: options.mode ?? 'interactive',
  })
  return { registry, request }
}

const ctx = {} as ToolContext

describe('host browser preview tool wiring（M13-07）', () => {
  it('registers browser_preview once as a read tool and routes through host.browser.preview', async () => {
    const { registry, request } = setup({ modelConfig: { profile: { supportsVision: true } } })
    registerHostBrowserPreviewTool(registry, { request } as unknown as HostEndpoint, {
      modelConfig: { profile: { supportsVision: true } },
      mode: 'interactive',
    })
    const tool = registry.get('browser_preview')!
    expect(tool.category).toBe('read')
    const output = await tool.execute({ url: 'http://localhost:3000/', waitTimeoutMs: 250 }, ctx)
    expect(request).toHaveBeenCalledWith('host.browser.preview', {
      url: 'http://localhost:3000/',
      waitTimeoutMs: 250,
    })
    expect(output.content).toContainEqual({
      type: 'image',
      blobRef: result.screenshot!.blobRef,
      mimeType: 'image/png',
      data: 'BASE64',
    })
  })

  it('degrades to text without vision support and surfaces endpoint failures', async () => {
    const { registry } = setup({ modelConfig: { profile: { supportsVision: false } } })
    const tool = registry.get('browser_preview')!
    const output = await tool.execute({ url: 'http://localhost:3000/' }, ctx)
    expect(output.content.some((part) => part.type === 'image')).toBe(false)
    expect(
      output.content.some(
        (part) => part.type === 'text' && part.text.includes('Screenshot omitted'),
      ),
    ).toBe(true)

    const failing = setup({ reject: true })
    await expect(
      failing.registry.get('browser_preview')!.execute({ url: 'http://localhost:3000/' }, ctx),
    ).rejects.toMatchObject({ code: 'tool.execution_failed' })
  })

  it('passes safe mode and unattended mode from host.init', async () => {
    const safe = setup({ safeMode: true })
    await expect(
      safe.registry.get('browser_preview')!.execute({ url: 'http://localhost:3000/' }, ctx),
    ).rejects.toMatchObject({ code: 'browser_preview.disabled' })

    const unattended = setup({ mode: 'scheduled' })
    await expect(
      unattended.registry.get('browser_preview')!.execute({ url: 'http://localhost:3000/' }, ctx),
    ).rejects.toMatchObject({ code: 'browser_preview.unattended_disabled' })
  })
})
