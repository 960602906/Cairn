import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import { readEvents, ofType } from './database.js'
import { chatRequests, createSession, projectDir, sendPrompt } from './session.js'

async function configureVisionModel(window: Page, baseUrl: string) {
  await window.evaluate(async (url) => {
    const cairn = (
      globalThis as unknown as {
        cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
      }
    ).cairn
    await cairn.ready()
    await cairn.request('settings.update', {
      permissionMode: 'auto',
      providers: [
        {
          id: 'local',
          kind: 'openai',
          displayName: 'Local',
          baseUrl: url,
          models: [
            {
              id: 'e2e-vision',
              contextWindow: 32_000,
              maxOutputTokens: 1_000,
              supportsTools: true,
              supportsParallelToolCalls: false,
              supportsReasoning: false,
              supportsVision: true,
            },
          ],
        },
      ],
      defaultModel: { providerId: 'local', modelId: 'e2e-vision' },
    })
  }, baseUrl)
  await window.reload()
}

test('本地浏览器预览采集控制台错误、DOM 与截图并存入 blob（M13-07）', async ({
  launch,
  userData,
}) => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(
      '<!doctype html><html><head><title>Preview fixture</title></head><body>' +
        '<h1>Hello preview</h1><p>Rendered DOM text</p>' +
        "<script>console.error('fixture console failure')</script>" +
        '</body></html>',
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address() as { port: number }
  const previewUrl = `http://127.0.0.1:${address.port}/`
  const mock = await startMockModel({
    reply: '预览完成',
    toolCallsByPrompt: {
      预览本地页面: [
        {
          name: 'browser_preview',
          arguments: { url: previewUrl, waitTimeoutMs: 5_000 },
        },
      ],
    },
  })
  const { window, close } = await launch()
  try {
    await configureVisionModel(window, mock.baseUrl)
    await createSession(window, projectDir(userData), '浏览器预览')
    await sendPrompt(window, '预览本地页面')
    await expect(window.getByText('预览完成')).toBeVisible({ timeout: 30_000 })

    // 模型第二轮请求收到了工具结果：DOM 文本、控制台错误与截图图片片段。
    const requests = chatRequests(mock.requests)
    expect(requests.length).toBeGreaterThanOrEqual(2)
    const followUp = JSON.stringify(requests[requests.length - 1]!.messages)
    expect(followUp).toContain('fixture console failure')
    expect(followUp).toContain('Rendered DOM text')
    expect(followUp).toContain('data:image/png;base64,')

    await close()
    const completed = ofType(readEvents(userData), 'tool.completed')
    const preview = completed.find(
      (event) =>
        Array.isArray(event.payload.output) &&
        event.payload.output.some((part) => (part as { type?: string }).type === 'image'),
    )
    expect(preview).toBeDefined()
    const output = preview!.payload.output as {
      type: string
      text?: string
      blobRef?: string
      mimeType?: string
      data?: string
    }[]
    const image = output.find((part) => part.type === 'image')
    expect(image?.blobRef).toMatch(/^[0-9a-f]{64}$/)
    expect(image?.mimeType).toMatch(/^image\/(png|jpeg)$/)
    expect(image?.data).toBeUndefined()
    expect(JSON.stringify(output)).toContain('fixture console failure')
    expect(JSON.stringify(output)).toContain('Rendered DOM text')
    const blob = image!.blobRef!
    expect(existsSync(path.join(userData, 'data', 'blobs', blob.slice(0, 2), blob))).toBe(true)
  } finally {
    await close()
    await mock.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
