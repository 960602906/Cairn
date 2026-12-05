/**
 * 沙箱路径解析：`realpath` 成功时返回规范化路径，失败时抛出 `SetupFailed`。
 * 失败必须显式报错，不能回退到未沙箱化的路径。
 */
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import nodePath from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveSandboxDirectory } from './paths.js'
import { SandboxError, SandboxErrorCode } from './types.js'

const roots: string[] = []

async function makeTempDir(): Promise<string> {
  const root = await mkdtemp(nodePath.join(tmpdir(), 'cairn-paths-test-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('resolveSandboxDirectory', () => {
  it('returns the real path and follows symlinks', async () => {
    const root = await makeTempDir()
    const workspace = nodePath.join(root, 'ws')
    const link = nodePath.join(root, 'ws-link')
    await mkdir(workspace)
    await symlink(workspace, link)
    const expected = await realpath(workspace)

    await expect(resolveSandboxDirectory(workspace, 'workspace')).resolves.toBe(expected)
    await expect(resolveSandboxDirectory(link, 'workspace')).resolves.toBe(expected)
  })

  it('throws SetupFailed with the label and cause when the directory is missing', async () => {
    const root = await makeTempDir()
    const missing = nodePath.join(root, 'missing')

    const error = await resolveSandboxDirectory(missing, 'workspace').catch((cause) => cause)
    expect(error).toBeInstanceOf(SandboxError)
    expect(error).toMatchObject({
      code: SandboxErrorCode.SetupFailed,
      message: expect.stringContaining('Cannot resolve workspace directory'),
      params: {},
    })
    expect(error.cause).toBeInstanceOf(Error)
  })
})
