/**
 * Node 版的工作区路径解析（M1-06b 的 `resolveWorkspacePath` + `fs.realpath`）。
 */
import fs from 'node:fs/promises'
import nodePath from 'node:path'
import {
  PathErrorCode,
  pathStyleFor,
  resolveWorkspacePath,
  ToolError,
  type PathFileSystem,
  type PathResolution,
  type PathStyle,
  type ToolContext,
  type WorkspacePath,
} from '@cairn/core'
import { stripArtifactVirtualPrefix, toArtifactVirtualPath } from '@cairn/protocol'

export const PATH_STYLE: PathStyle = pathStyleFor(process.platform)

const isNotFound = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** 基于 `fs.realpath` 与 `fs.lstat` 的 `PathFileSystem`。 */
export const nodePathFileSystem: PathFileSystem = {
  async realpath(path) {
    try {
      return await fs.realpath(path)
    } catch (error) {
      if (isNotFound(error)) return undefined
      throw error
    }
  },
  async exists(path) {
    try {
      await fs.lstat(path)
      return true
    } catch (error) {
      if (isNotFound(error)) return false
      throw error
    }
  },
}

export interface PathResolverOptions {
  readonly style?: PathStyle
  /**
   * 技能目录（M3-07）。这些目录里的路径可以读，调用方应把结果标成只读。
   * 每次解析时读取，以便每轮换上当前启用的技能。
   */
  readonly readOnlyRoots?: () => readonly string[]
  /**
   * 会话独立产物目录（ADR-0059）：支持 `@artifacts` 与 `@artifacts/…` 虚拟前缀，或位于该目录下的绝对路径。
   */
  readonly artifactsDir?: string | (() => string | undefined)
  /**
   * 子运行写入子目录（如 `runs/<runId>`）：给出时子运行默认写入该子目录，读取根或其他子运行产物时标为只读。
   */
  readonly artifactWriteSubdir?: string | (() => string | undefined)
}

function toVirtualResolution(resolved: PathResolution, readOnly?: boolean): PathResolution {
  if (!resolved.ok) return resolved
  const rel = resolved.path.relative === '.' ? '' : resolved.path.relative
  return {
    ok: true,
    path: {
      absolute: resolved.path.absolute,
      relative: toArtifactVirtualPath(rel),
    },
    ...(readOnly ? { readOnly: true } : {}),
  }
}

/** `ToolContext.resolvePath` 的 Node 实现。第二个参数可以是路径风格，或带只读根目录的选项。 */
export function createPathResolver(
  workspaceRoot: string,
  styleOrOptions: PathStyle | PathResolverOptions = PATH_STYLE,
): (input: string) => Promise<PathResolution> {
  const options = typeof styleOrOptions === 'string' ? { style: styleOrOptions } : styleOrOptions
  const style = options.style ?? PATH_STYLE
  const readOnlyRoots = options.readOnlyRoots ?? (() => [])
  const rawArtifactsDir = options.artifactsDir
  const getArtifactsDir = (): string | undefined =>
    typeof rawArtifactsDir === 'function' ? rawArtifactsDir() : rawArtifactsDir
  const rawWriteSubdir = options.artifactWriteSubdir
  const getWriteSubdir = (): string | undefined => {
    const val = typeof rawWriteSubdir === 'function' ? rawWriteSubdir() : rawWriteSubdir
    return val?.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  }
  const fsOptions = { style, fs: nodePathFileSystem }

  const resolveArtifactSubpath = async (dir: string, sub: string): Promise<PathResolution> => {
    const writeSubdir = getWriteSubdir()
    await fs.mkdir(dir, { recursive: true })
    if (!writeSubdir) {
      const resolved = await resolveWorkspacePath(dir, sub === '' ? '.' : sub, fsOptions)
      return toVirtualResolution(resolved)
    }
    // 子运行：`@artifacts` 根指向其专属子目录；`runs/…` 按所属运行区分读写；其余路径若父目录已存在而子目录不存在则只读读取父产物，否则落入子目录。
    if (sub === '') {
      await fs.mkdir(nodePath.join(dir, ...writeSubdir.split('/')), { recursive: true })
      const resolved = await resolveWorkspacePath(dir, writeSubdir, fsOptions)
      return toVirtualResolution(resolved)
    }
    const checkReadOnly = (rel: string) => rel !== writeSubdir && !rel.startsWith(`${writeSubdir}/`)
    // 先对根产物目录做一次词法与越界校验，拒绝 `@artifacts/../…` 逃逸。
    const baseCheck = await resolveWorkspacePath(dir, sub, fsOptions)
    if (!baseCheck.ok) return baseCheck
    if (sub === 'runs' || sub.startsWith('runs/')) {
      return toVirtualResolution(baseCheck, checkReadOnly(baseCheck.path.relative))
    }
    const childRoot = nodePath.join(dir, ...writeSubdir.split('/'))
    await fs.mkdir(childRoot, { recursive: true })
    const inChild = await resolveWorkspacePath(childRoot, sub, fsOptions)
    if (!inChild.ok) return inChild
    const childRel =
      inChild.path.relative === '.' ? writeSubdir : `${writeSubdir}/${inChild.path.relative}`
    const scopedCandidate = await resolveWorkspacePath(dir, childRel, fsOptions)
    if (!scopedCandidate.ok) return scopedCandidate
    const scopedExists = await nodePathFileSystem.exists(scopedCandidate.path.absolute)
    if (!scopedExists && (await nodePathFileSystem.exists(baseCheck.path.absolute))) {
      return toVirtualResolution(baseCheck, true)
    }
    return toVirtualResolution(scopedCandidate)
  }

  return async (input) => {
    const artifactSub = stripArtifactVirtualPrefix(input)
    if (artifactSub !== undefined) {
      const dir = getArtifactsDir()
      if (!dir) return { ok: false, code: PathErrorCode.OutsideWorkspace }
      return resolveArtifactSubpath(dir, artifactSub)
    }
    const primary = await resolveWorkspacePath(workspaceRoot, input, fsOptions)
    const roots = readOnlyRoots()
    if (primary.ok) {
      for (const root of roots) {
        const inside = await resolveWorkspacePath(root, primary.path.absolute, fsOptions)
        if (inside.ok) return { ok: true, path: primary.path, readOnly: true }
      }
      return primary
    }
    if (primary.code !== PathErrorCode.OutsideWorkspace) return primary
    const artifactsDir = getArtifactsDir()
    if (artifactsDir) {
      await fs.mkdir(artifactsDir, { recursive: true })
      const inArtifacts = await resolveWorkspacePath(artifactsDir, input, fsOptions)
      if (inArtifacts.ok) {
        const writeSubdir = getWriteSubdir()
        const rel = inArtifacts.path.relative
        const readOnly =
          writeSubdir !== undefined && rel !== writeSubdir && !rel.startsWith(`${writeSubdir}/`)
        return toVirtualResolution(inArtifacts, readOnly)
      }
    }
    for (const root of roots) {
      const extra = await resolveWorkspacePath(root, input, fsOptions)
      if (extra.ok) return { ok: true, path: extra.path, readOnly: true }
    }
    return primary
  }
}

/** 给模型的路径错误说明（英文）。 */
const PATH_MESSAGES: Readonly<Record<string, string>> = {
  'path.empty': 'The path is empty.',
  'path.invalid_character': 'The path contains characters that are not allowed.',
  'path.malformed': 'The path is malformed.',
  'path.drive_relative':
    'Drive-relative paths such as "C:foo" are not supported. Use a path relative to the workspace.',
  'path.device': 'Device paths and reserved device names are not allowed.',
  'path.outside_workspace':
    'The path is outside the workspace. Only files inside the workspace can be accessed.',
  'path.root_not_absolute': 'The workspace root is not an absolute path.',
  'path.root_not_found': 'The workspace folder does not exist.',
  'path.broken_link': 'The path goes through a symbolic link whose target does not exist.',
  'path.read_only':
    'The path is inside a skill directory and can only be read. Change the project files instead.',
}

function invalidPath(code: string, input: string): ToolError {
  return new ToolError(code, `${PATH_MESSAGES[code] ?? 'The path is invalid.'} (path: ${input})`, {
    path: input,
  })
}

/** 解析路径；失败时抛出 `ToolError`（错误码为 `path.*`，`params.path` 为模型给出的路径）。 */
export async function resolveOrThrow(ctx: ToolContext, input: string): Promise<WorkspacePath> {
  const result = await ctx.resolvePath(input)
  if (result.ok) return result.path
  throw invalidPath(result.code, input)
}

/**
 * 解析可写路径。技能目录里的路径（`readOnly`）拒绝，错误码 `path.read_only`。
 * 写文件和改文件用这个，读文件仍用 `resolveOrThrow`。
 */
export async function resolveWritableOrThrow(
  ctx: ToolContext,
  input: string,
): Promise<WorkspacePath> {
  const result = await ctx.resolvePath(input)
  if (!result.ok) throw invalidPath(result.code, input)
  if (result.readOnly) throw invalidPath('path.read_only', input)
  return result.path
}
