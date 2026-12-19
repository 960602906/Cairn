/**
 * M14 R-06 端到端测试：分层与按路径按需加载规则（含 `CLAUDE.md` 回退兼容）。
 *
 * 流程：
 * 1. 项目根目录只有 `CLAUDE.md`（无根 `AGENTS.md`），另有 `.cairn/rules/sub.md`（paths: ["sub/**"]）
 *    与 `sub/AGENTS.md`；
 * 2. 第 1 轮不触达 `sub/`：验证系统提示词自动回退加载了 `CLAUDE.md`，且未注入 `sub/` 规则；
 * 3. 第 2 轮调用 `read_file("sub/demo.txt")`：验证工具结果即时附带 `<cairn-applicable-rules>`
 *    并同时包含 `sub/AGENTS.md` 与 `.cairn/rules/sub.md`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import { chatRequests, createSession, runStatus, sendPrompt } from './session.js'

const MODEL = {
  contextWindow: 32_000,
  maxOutputTokens: 1_000,
  supportsTools: true,
  supportsParallelToolCalls: false,
  supportsReasoning: false,
}

async function configureProvider(window: Page, baseUrl: string) {
  await window.evaluate(
    async ([url, model]) => {
      const cairn = (
        globalThis as unknown as {
          cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
        }
      ).cairn
      await cairn.ready()
      await cairn.request('settings.update', {
        permissionMode: 'full-access',
        providers: [
          {
            id: 'local',
            kind: 'openai',
            displayName: 'Local',
            baseUrl: url,
            models: [{ id: 'e2e-model', ...model }],
          },
        ],
        defaultModel: { providerId: 'local', modelId: 'e2e-model' },
      })
    },
    [baseUrl, MODEL] as const,
  )
  await window.reload()
}

test('CLAUDE.md 自动回退加载且子目录与按路径规则在首次触达时即时注入', async ({
  launch,
  userData,
}) => {
  const mock = await startMockModel({
    reply: 'checked',
    toolCalls: [{ name: 'read_file', arguments: { path: 'sub/demo.txt' } }],
  })
  try {
    const project = path.join(userData, 'scoped-rules-project')
    mkdirSync(path.join(project, '.cairn/rules'), { recursive: true })
    mkdirSync(path.join(project, 'sub'), { recursive: true })
    writeFileSync(path.join(project, 'CLAUDE.md'), 'ROOT_CLAUDE_FALLBACK_RULE\n')
    writeFileSync(
      path.join(project, '.cairn/rules/sub.md'),
      '---\npaths:\n  - "sub/**"\n---\nPATH_SCOPED_SUB_RULE\n',
    )
    writeFileSync(path.join(project, 'sub/AGENTS.md'), 'SUBDIR_AGENTS_RULE\n')
    writeFileSync(path.join(project, 'sub/demo.txt'), 'hello demo\n')

    const { window } = await launch()
    await configureProvider(window, mock.baseUrl)
    await createSession(window, project, '规则测试')
    await sendPrompt(window, '读取 sub/demo.txt')
    await expect(runStatus(window)).toHaveText('空闲')

    const reqs = chatRequests(mock.requests)
    expect(reqs.length).toBeGreaterThanOrEqual(2)

    // 第 1 次模型请求（工具执行前）：系统提示词已回退加载 CLAUDE.md，且未提前灌入 sub 规则
    const firstMessages = (reqs[0]?.messages ?? []) as { role: string; content: unknown }[]
    const firstSystem = firstMessages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n')
    expect(firstSystem).toContain('ROOT_CLAUDE_FALLBACK_RULE')
    expect(firstSystem).not.toContain('PATH_SCOPED_SUB_RULE')
    expect(firstSystem).not.toContain('SUBDIR_AGENTS_RULE')

    // 第 2 次模型请求（read_file 返回后）：工具结果附带隔离规则块，含子目录与按路径规则
    const secondMessages = (reqs[1]?.messages ?? []) as { role: string; content: unknown }[]
    const toolContent = secondMessages
      .filter((m) => m.role === 'tool')
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n')
    expect(toolContent).toContain('<cairn-applicable-rules')
    expect(toolContent).toContain('SUBDIR_AGENTS_RULE')
    expect(toolContent).toContain('PATH_SCOPED_SUB_RULE')
  } finally {
    await mock.close()
  }
})
