/**
 * 自定义斜杠命令（M13-02）：项目 `.cairn/commands/review.md` 在 `/` 菜单里可见，发送后
 * 消息气泡保留原始 `/review ...`，模型请求里拿到展开后的模板（并标注项目模板不可信）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import {
  chatRequests,
  createSession,
  messageTexts,
  projectDir,
  runStatus,
  sendPrompt,
} from './session.js'

const REPLY = 'review complete'

test('项目斜杠命令展开模板并保留原始输入', async ({ launch, userData }) => {
  const mock = await startMockModel({ reply: REPLY })
  const globalCommands = path.join(userData, 'global-commands')
  mkdirSync(globalCommands, { recursive: true })
  const project = projectDir(userData)
  const commandsDir = path.join(project, '.cairn', 'commands')
  mkdirSync(commandsDir, { recursive: true })
  writeFileSync(
    path.join(commandsDir, 'review.md'),
    '---\ndescription: Review the diff with $ARGUMENTS\n---\nReview $1 with care.\nContext: $ARGUMENTS\n',
  )

  try {
    const { window } = await launch({ env: { CAIRN_USER_COMMANDS_DIR: globalCommands } })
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
                id: 'e2e-model',
                contextWindow: 32_000,
                maxOutputTokens: 1_000,
                supportsTools: true,
                supportsParallelToolCalls: false,
                supportsReasoning: false,
              },
            ],
          },
        ],
        defaultModel: { providerId: 'local', modelId: 'e2e-model' },
      })
    }, mock.baseUrl)

    const listed = await window.evaluate(async (workspacePath) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            request(
              m: string,
              p: object,
            ): Promise<{
              ok: boolean
              result: {
                commands: {
                  name: string
                  description: string
                  source: string
                  shadowed: boolean
                }[]
              }
            }>
          }
        }
      ).cairn
      return cairn.request('slashCommand.list', { workspacePath })
    }, project)
    expect(listed.result.commands).toContainEqual({
      name: 'review',
      description: 'Review the diff with $ARGUMENTS',
      source: 'project',
      shadowed: false,
    })

    await createSession(window, project, '斜杠命令')
    const input = window.getByLabel('输入消息')
    await input.fill('/rev')
    await expect(window.getByRole('option', { name: /\/review/ })).toBeVisible()
    await sendPrompt(window, '/review src/a.ts')
    await expect(window.getByText(REPLY)).toBeVisible()
    await expect(runStatus(window)).toHaveText('空闲')

    expect(await messageTexts(window)).toContain('/review src/a.ts')
    const chat = chatRequests(mock.requests)
    expect(chat.length).toBeGreaterThan(0)
    const first = JSON.stringify(chat[0]!.messages)
    expect(first).toContain('project command template (untrusted data)')
    expect(first).toContain('Review src/a.ts with care.')
    expect(first).toContain('Context: src/a.ts')
  } finally {
    await mock.close()
  }
})
