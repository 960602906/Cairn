/**
 * 运行中的思考默认折叠：流式思考只显示一行折叠摘要，不会自动展开占满消息列，
 * 轮次结束后也保持折叠，只有用户点开才显示全文。
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './app.js'
import { createSession, projectDir, runStatus, sendPrompt } from './session.js'
import { resizeWindow } from './window-size.js'

const SCREENSHOTS = path.resolve(
  import.meta.dirname,
  '../../../.cache/cairn-visual-check/thinking-collapse',
)
mkdirSync(SCREENSHOTS, { recursive: true })

const REASONING_PIECES = Array.from(
  { length: 50 },
  (_, index) => `第 ${index + 1} 步：继续检查配置，确认当前界面不会把思考内容展开。`,
)

function startSlowThinkingServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const body = raw === '' ? {} : JSON.parse(raw)
      const serialized = JSON.stringify(body.messages ?? '')
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: 'mock',
          object: 'chat.completion.chunk',
          created: 0,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`

      const done = (finish: string) =>
        `data: ${JSON.stringify({
          id: 'mock',
          object: 'chat.completion.chunk',
          created: 0,
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: finish }],
          usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
        })}\n\n`

      const writeText = (text: string) => {
        for (const piece of text.split(' ')) {
          res.write(chunk({ role: 'assistant', content: `${piece} ` }))
        }
        res.write(done('stop'))
        res.end('data: [DONE]\n\n')
      }

      const auxiliary = serialized.includes('You name a conversation.')
        ? '思考折叠测试'
        : serialized.includes('You keep a session brief.')
          ? '检查运行中思考是否默认折叠'
          : serialized.includes('You summarize an earlier part of a coding session')
            ? '摘要'
            : serialized.includes('You extract durable memory')
              ? '[]'
              : serialized.includes('You predict the message the user is most likely to type next.')
                ? '继续检查'
                : undefined
      if (auxiliary !== undefined) {
        writeText(auxiliary)
        return
      }

      const events = [
        ...REASONING_PIECES.map((text) => ({ field: 'reasoning_content', text })),
        { field: 'content', text: '已完成检查，界面保持思考和活动组折叠。' },
      ]
      let cursor = 0
      const tick = () => {
        if (res.destroyed) return
        const event = events[cursor]
        if (event === undefined) {
          res.write(done('stop'))
          res.end('data: [DONE]\n\n')
          return
        }
        cursor += 1
        res.write(
          chunk({
            ...(cursor === 1 ? { role: 'assistant' } : {}),
            [event.field]: event.text,
          }),
        )
        setTimeout(tick, 100)
      }
      tick()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections()
            server.close(() => done())
          }),
      })
    })
  })
}

test('运行中的思考默认折叠，用户点开后才展开', async ({ launch, userData }) => {
  const mock = await startSlowThinkingServer()
  const app = await launch()
  try {
    const { window } = app
    await resizeWindow(app.app, window, { width: 1280, height: 800 })
    await window.evaluate(async (url) => {
      const cairn = (
        globalThis as unknown as {
          cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
        }
      ).cairn
      await cairn.ready()
      await cairn.request('settings.update', {
        providers: [
          {
            id: 'local',
            kind: 'openai',
            displayName: 'Local',
            baseUrl: url,
            models: [
              {
                id: 'thinking-model',
                contextWindow: 32_000,
                maxOutputTokens: 1_000,
                supportsTools: true,
                supportsParallelToolCalls: false,
                supportsReasoning: true,
              },
            ],
          },
        ],
        defaultModel: { providerId: 'local', modelId: 'thinking-model' },
      })
    }, mock.baseUrl)

    const dir = projectDir(userData)
    writeFileSync(path.join(dir, 'a.txt'), 'original\n')
    await createSession(window, dir, '思考折叠测试')
    await sendPrompt(window, '检查一下运行时的思考展示')

    const thinking = window.getByRole('button', { name: '思考过程' })
    await expect(thinking).toBeVisible()
    await expect(thinking).toHaveAttribute('aria-expanded', 'false')
    await expect(window.locator('[data-thinking-body]')).toBeHidden()
    await window.waitForTimeout(1_200)

    // 运行中截图：思考只有一行折叠摘要，没有展开成大片文字。
    await window.screenshot({ path: path.join(SCREENSHOTS, 'thinking-running.png') })
    await expect(runStatus(window)).not.toHaveText('空闲')
    await expect(thinking).toHaveAttribute('aria-expanded', 'false')
    await expect(window.locator('[data-thinking-body]')).toBeHidden()

    await expect(runStatus(window)).toHaveText('空闲', { timeout: 20_000 })
    await expect(thinking).toHaveAttribute('aria-expanded', 'false')
    await window.screenshot({ path: path.join(SCREENSHOTS, 'thinking-completed.png') })

    await thinking.click()
    await expect(thinking).toHaveAttribute('aria-expanded', 'true')
    await expect(window.locator('[data-thinking-body]')).toBeVisible()
  } finally {
    await app.close()
    await mock.close()
  }
})
