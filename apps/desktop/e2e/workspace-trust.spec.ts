/**
 * 项目信任模型（ADR-0068，M13-03）：未信任项目显示受限横幅并阻断 `.cairn/hooks.*` 与
 * `.cairn/agents/*.md`；确认信任后解除，工作空间菜单可撤销信任。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './app.js'
import { createSession, openSession } from './session.js'

interface TrustSnapshot {
  readonly trustState: string
  readonly effectiveTrusted: boolean
  readonly blockedByTrust: boolean
  readonly hooks: readonly { path: string; blockedByTrust: boolean }[]
  readonly agents: readonly { path: string; blockedByTrust: boolean }[]
}

test('项目默认受限，确认信任后解除并可撤销', async ({ launch, userData }) => {
  const { window } = await launch()
  const dir = path.join(userData, 'trust-demo')
  mkdirSync(path.join(dir, '.cairn', 'agents'), { recursive: true })
  writeFileSync(path.join(dir, '.cairn', 'hooks.json'), '{}')
  writeFileSync(path.join(dir, '.cairn', 'agents', 'reviewer.md'), '# Reviewer\n')

  await createSession(window, dir, '信任测试')

  const snapshot = async (): Promise<TrustSnapshot> =>
    window.evaluate(async (targetPath) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            request(
              method: string,
              params: object,
            ): Promise<{ result: { projects?: { projectId: string; path: string }[] } }>
          }
        }
      ).cairn
      const listed = await cairn.request('project.list', {})
      const project = listed.result.projects?.find((item) => item.path === targetPath)
      if (project === undefined) throw new Error('project not found')
      const status = await cairn.request('project.configStatus', {
        projectId: project.projectId,
      })
      return status.result as unknown as TrustSnapshot
    }, dir)

  const banner = window.getByTestId('project-trust-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('受限模式')
  await expect.poll(snapshot).toMatchObject({
    trustState: 'unknown',
    effectiveTrusted: false,
    blockedByTrust: true,
    hooks: [{ path: '.cairn/hooks.json', blockedByTrust: true }],
    agents: [{ path: '.cairn/agents/reviewer.md', blockedByTrust: true }],
  })

  await banner.getByRole('button', { name: '确认信任' }).click()
  await expect(banner).toBeHidden()
  await expect.poll(snapshot).toMatchObject({
    trustState: 'trusted',
    effectiveTrusted: true,
    blockedByTrust: false,
    hooks: [{ path: '.cairn/hooks.json', blockedByTrust: false }],
    agents: [{ path: '.cairn/agents/reviewer.md', blockedByTrust: false }],
  })

  const row = window
    .getByRole('button', { name: 'trust-demo 的会话' })
    .locator('xpath=ancestor::li')
  await row.getByRole('button', { name: '工作空间操作' }).click()
  await window.getByRole('menuitem', { name: '撤销项目信任' }).click()
  await expect(banner).toBeVisible()
  await expect.poll(snapshot).toMatchObject({
    trustState: 'untrusted',
    effectiveTrusted: false,
    blockedByTrust: true,
    hooks: [{ path: '.cairn/hooks.json', blockedByTrust: true }],
    agents: [{ path: '.cairn/agents/reviewer.md', blockedByTrust: true }],
  })

  await window.reload()
  await window.waitForLoadState('domcontentloaded')
  await openSession(window, '信任测试')
  await expect(window.getByTestId('project-trust-banner')).toBeVisible()
  await expect.poll(snapshot).toMatchObject({ trustState: 'untrusted', blockedByTrust: true })
})
