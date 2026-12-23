/**
 * Git 插件仓库安装：把锁定 ref 的仓库克隆到受管只读缓存目录（ADR-0072，M16-01）。
 */
import fsp from 'node:fs/promises'
import { existsSync, lstatSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { GitRunner } from '@cairn/checkpoint'
import { PluginGitSourceRefSchema, RpcError, type PluginGitSourceRef } from '@cairn/protocol'

export const PluginGitErrorCode = {
  InvalidSource: 'plugins.invalid_source',
  GitUnavailable: 'plugins.git_unavailable',
  CloneFailed: 'plugins.clone_failed',
} as const

/** 将插件 id 映射为安全的缓存目录名。 */
export function pluginCacheDirName(pluginId: string): string {
  return pluginId.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 80)
}

export function parsePluginGitSourceRef(sourceRef: string): PluginGitSourceRef {
  let raw: unknown
  try {
    raw = JSON.parse(sourceRef)
  } catch {
    const hash = sourceRef.indexOf('#')
    if (hash > 0) {
      return PluginGitSourceRefSchema.parse({
        repoUrl: sourceRef.slice(0, hash),
        ref: sourceRef.slice(hash + 1),
      })
    }
    throw new RpcError(PluginGitErrorCode.InvalidSource, { reason: 'invalid_git_source' })
  }
  const parsed = PluginGitSourceRefSchema.safeParse(raw)
  if (!parsed.success) {
    throw new RpcError(PluginGitErrorCode.InvalidSource, { reason: 'invalid_git_source' })
  }
  return parsed.data
}

export function pluginGitSourceRefOf(input: PluginGitSourceRef): string {
  return JSON.stringify(input)
}

function failureReason(stderr: string, exitCode: number): string {
  const line =
    stderr
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  return line === '' ? `git exited with ${exitCode}` : line.slice(0, 400)
}

/**
 * 克隆或更新 Git 插件到 `cacheRoot/<sanitizedPluginId>/repo`，返回插件根目录绝对路径。
 * 已存在时 fetch + checkout  pinned ref（非破坏性更新）。
 */
export async function materializePluginGitCheckout(input: {
  readonly git: GitRunner
  readonly cacheRoot: string
  readonly pluginId: string
  readonly source: PluginGitSourceRef
}): Promise<{ readonly checkoutDir: string; readonly pluginRoot: string }> {
  const cacheDir = path.join(input.cacheRoot, pluginCacheDirName(input.pluginId))
  const repoDir = path.join(cacheDir, 'repo')
  await fsp.mkdir(cacheDir, { recursive: true })

  const runGit = async (args: readonly string[], cwd: string) => {
    const result = await input.git.run(args, { cwd, allowFail: true })
    if (result.code !== 0) {
      throw new RpcError(PluginGitErrorCode.CloneFailed, {
        reason: failureReason(result.stderr, result.code),
      })
    }
    return result
  }

  const remoteUrl = input.source.repoUrl.trim()
  const ref = input.source.ref.trim()

  try {
    if (!existsSync(path.join(repoDir, '.git'))) {
      await fsp.mkdir(repoDir, { recursive: true })
      await runGit(['clone', '--', remoteUrl, '.'], repoDir)
    } else {
      await runGit(['fetch', '--prune', 'origin'], repoDir)
    }
    await runGit(['checkout', '--force', ref], repoDir)
    await runGit(['reset', '--hard', ref], repoDir)
  } catch (error) {
    if (error instanceof RpcError) throw error
    const code = (error as { code?: string }).code
    if (code === 'checkpoint.git_unavailable') {
      throw new RpcError(PluginGitErrorCode.GitUnavailable)
    }
    throw new RpcError(PluginGitErrorCode.CloneFailed, {
      reason: error instanceof Error ? error.message.slice(0, 400) : String(error),
    })
  }

  const pluginRoot = input.source.subpath
    ? path.join(repoDir, input.source.subpath.split('/').join(path.sep))
    : repoDir
  if (!existsSync(pluginRoot) || !lstatSync(pluginRoot).isDirectory()) {
    throw new RpcError(PluginGitErrorCode.InvalidSource, { reason: 'subpath_not_found' })
  }
  return { checkoutDir: cacheDir, pluginRoot }
}

/** 校验 `installPath` 位于 `cacheRoot` 下，返回受管顶层缓存目录（`<cacheRoot>/<entry>/`）。 */
export function managedPluginCacheEntryDir(
  cacheRoot: string,
  installPath: string,
): string | undefined {
  const root = path.resolve(cacheRoot)
  let cursor = path.resolve(installPath)
  if (cursor === root || !cursor.startsWith(`${root}${path.sep}`)) return undefined
  let parent = path.dirname(cursor)
  while (parent !== root) {
    cursor = parent
    parent = path.dirname(cursor)
  }
  return cursor
}

/** 安装校验通过后，将哈希缓存目录重命名为清单 `pluginId`（零孤儿目录）。 */
export function migratePluginCacheDir(
  cacheRoot: string,
  fromPluginId: string,
  toPluginId: string,
): void {
  const fromName = pluginCacheDirName(fromPluginId)
  const toName = pluginCacheDirName(toPluginId)
  if (fromName === toName) return
  const from = path.join(cacheRoot, fromName)
  const to = path.join(cacheRoot, toName)
  if (!existsSync(from)) return
  if (existsSync(to)) rmSync(to, { recursive: true, force: true })
  renameSync(from, to)
}

/** 按实际 `installPath` 删除受管缓存（目录直装与 Git 哈希目录均适用）。 */
export function removePluginCacheDir(cacheRoot: string, installPath: string): void {
  const entry = managedPluginCacheEntryDir(cacheRoot, installPath)
  if (!entry) return
  if (existsSync(entry)) rmSync(entry, { recursive: true, force: true })
}
