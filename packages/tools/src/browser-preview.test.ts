import { describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '@cairn/core'
import type { BrowserPreviewResult } from '@cairn/protocol'
import { createBrowserPreviewTool } from './browser-preview.js'

const ctx = {} as ToolContext

const previewResult = (over: Partial<BrowserPreviewResult> = {}): BrowserPreviewResult => ({
  url: 'http://localhost:3000/',
  title: 'Demo',
  domText: 'Hello preview',
  consoleEntries: [],
  failures: [],
  ...over,
})

const screenshot = {
  blobRef: 'a'.repeat(64),
  mimeType: 'image/png',
  data: 'BASE64IMAGE',
  width: 1280,
  height: 720,
}

describe('browser_preview tool（M13-07）', () => {
  it('rejects non-loopback and dangerous URLs during normalize and execute', async () => {
    const preview = vi.fn()
    const tool = createBrowserPreviewTool({ preview })
    for (const url of [
      'http://169.254.169.254/latest/meta-data',
      'https://example.com',
      'file:///etc/passwd',
      'http://localhost.evil.com:3000',
      'http://user:pass@localhost:3000',
    ]) {
      await expect(tool.normalize!({ url }, ctx)).rejects.toMatchObject({
        code: 'browser_preview.invalid_url',
      })
      await expect(tool.execute({ url }, ctx)).rejects.toMatchObject({
        code: 'browser_preview.invalid_url',
      })
    }
    expect(preview).not.toHaveBeenCalled()
  })

  it('accepts loopback URLs, forwards waitTimeoutMs, and summarizes text', async () => {
    const preview = vi.fn(async () =>
      previewResult({
        consoleEntries: [
          { level: 'warning', message: 'warn', line: 2, source: 'app.js' },
          { level: 'error', message: 'boom' },
        ],
        failures: ['Failed to load subframe'],
      }),
    )
    const tool = createBrowserPreviewTool({ preview })
    const normalized = await tool.normalize!(
      { url: '  http://127.0.0.1:5173/app ', waitTimeoutMs: 500 },
      ctx,
    )
    expect(normalized.input).toEqual({
      url: 'http://127.0.0.1:5173/app',
      waitTimeoutMs: 500,
    })
    expect(await tool.describeForApproval!({ url: 'http://localhost:3000' }, ctx)).toEqual({
      summary:
        'Open local preview http://localhost:3000 and capture console errors, DOM text, and a screenshot',
    })

    const output = await tool.execute({ url: 'http://127.0.0.1:5173/app', waitTimeoutMs: 500 }, ctx)
    expect(preview).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:5173/app',
      waitTimeoutMs: 500,
    })
    const text = output.content[0]?.type === 'text' ? output.content[0].text : ''
    expect(text).toContain('Local preview: http://localhost:3000/')
    expect(text).toContain('Title: Demo')
    expect(text).toContain('Load/render issues (1):')
    expect(text).toContain('WARNING [app.js]:2 warn')
    expect(text).toContain('ERROR boom')
    expect(text).toContain('Hello preview')
  })

  it('includes the screenshot image only for vision-capable models', async () => {
    const preview = vi.fn(async () => previewResult({ screenshot }))
    const vision = createBrowserPreviewTool({ preview, supportsVision: () => true })
    const visionOutput = await vision.execute({ url: 'http://localhost:3000/' }, ctx)
    expect(visionOutput.content).toContainEqual({
      type: 'image',
      blobRef: screenshot.blobRef,
      mimeType: screenshot.mimeType,
      data: screenshot.data,
    })

    const textOnly = createBrowserPreviewTool({ preview, supportsVision: () => false })
    const textOutput = await textOnly.execute({ url: 'http://localhost:3000/' }, ctx)
    expect(textOutput.content.some((part) => part.type === 'image')).toBe(false)
    expect(
      textOutput.content.some(
        (part) => part.type === 'text' && part.text.includes('Screenshot omitted'),
      ),
    ).toBe(true)
  })

  it('degrades when no screenshot is available and reports preview failures', async () => {
    const tool = createBrowserPreviewTool({
      preview: async () =>
        previewResult({
          title: '',
          domText: '',
          consoleEntries: Array.from({ length: 25 }, (_, index) => ({
            level: 'error' as const,
            message: `e${index}`,
          })),
          failures: Array.from({ length: 12 }, (_, index) => `f${index}`),
        }),
    })
    const output = await tool.execute({ url: 'http://localhost:3000/' }, ctx)
    const text = output.content[0]?.type === 'text' ? output.content[0].text : ''
    expect(text).toContain('Title: (untitled)')
    expect(text).toContain('... (2 more omitted)')
    expect(text).toContain('... (5 more omitted)')
    expect(text).toContain('(empty)')
    expect(output.content).toHaveLength(1)

    const failing = createBrowserPreviewTool({
      preview: async () => {
        throw new Error('preview crashed')
      },
    })
    await expect(failing.execute({ url: 'http://localhost:3000/' }, ctx)).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'Browser preview failed: preview crashed',
    })
  })

  it('is disabled in safe mode and unattended runs unless explicitly allowed', async () => {
    const preview = vi.fn(async () => previewResult())
    const safe = createBrowserPreviewTool({ preview, safeMode: () => true })
    await expect(safe.normalize!({ url: 'http://localhost:3000/' }, ctx)).rejects.toMatchObject({
      code: 'browser_preview.disabled',
    })
    await expect(safe.execute({ url: 'http://localhost:3000/' }, ctx)).rejects.toMatchObject({
      code: 'browser_preview.disabled',
    })

    const unattended = createBrowserPreviewTool({ preview, unattended: () => true })
    await expect(unattended.execute({ url: 'http://localhost:3000/' }, ctx)).rejects.toMatchObject({
      code: 'browser_preview.unattended_disabled',
    })

    const allowed = createBrowserPreviewTool({
      preview,
      unattended: () => true,
      allowUnattended: true,
    })
    await expect(allowed.execute({ url: 'http://localhost:3000/' }, ctx)).resolves.toBeDefined()
    expect(preview).toHaveBeenCalledTimes(1)
  })
})
