/**
 * 读取项目根目录的 `AGENTS.md` 与兼容的 `CLAUDE.md`（M3-02，M14 R-03）。
 *
 * - 文件名不区分大小写；同时有标准大写与小写变体时优先标准大写。
 * - `claudeCompatMode`：
 *   - `'off'`：仅读 `AGENTS.md`；
 *   - `'fallback'`（默认）：优先 `AGENTS.md`，不存在或为空时回退读 `CLAUDE.md`；
 *   - `'merge'`：两者并存时依次拼接，共享 32 KB `AGENTS_MD_MAX_BYTES` 上限。
 * - 开关关闭时不碰磁盘。
 */
import { createHash } from 'node:crypto'
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { AGENTS_MD_MAX_BYTES, countLines, decodeAgentsMd } from '@cairn/core'
import type { ClaudeCompatMode } from '@cairn/protocol'

export interface LoadedAgentsMd {
  /** 放进系统提示词的正文（含截断说明，不含标题）。 */
  readonly text: string
  readonly sha256: string
  readonly bytes: number
  readonly truncated: boolean
  readonly lines: number
}

export interface RootRuleFileInfo {
  readonly relPath: string
  readonly bytes: number
  readonly lines: number
  readonly truncated: boolean
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown }).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

interface SingleRootFile extends LoadedAgentsMd {
  readonly fileName: string
}

function readRootNamedFile(
  root: string,
  canonicalName: string,
  maxBytes = AGENTS_MD_MAX_BYTES,
): SingleRootFile | undefined {
  let names: string[]
  try {
    names = readdirSync(root, { withFileTypes: true }).flatMap((entry) =>
      entry.isFile() || entry.isSymbolicLink() ? [entry.name] : [],
    )
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
  const lower = canonicalName.toLowerCase()
  const matches = names.filter((name) => name.toLowerCase() === lower).sort()
  const name = matches.find((item) => item === canonicalName) ?? matches[0]
  if (name === undefined) return undefined

  const file = join(root, name)
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(file)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
  if (!stat.isFile()) return undefined
  const total = stat.size
  const toRead = Math.min(total, maxBytes)
  const bytes = Buffer.alloc(toRead)
  const fd = openSync(file, 'r')
  try {
    let offset = 0
    while (offset < toRead) {
      const got = readSync(fd, bytes, offset, toRead - offset, offset)
      if (got === 0) break
      offset += got
    }
  } finally {
    closeSync(fd)
  }
  const decoded = decodeAgentsMd(bytes.subarray(0, toRead), total, maxBytes)
  if (!decoded) return undefined
  return {
    fileName: name,
    text: decoded.text,
    sha256: createHash('sha256').update(decoded.included).digest('hex'),
    bytes: total,
    truncated: decoded.truncated,
    lines: decoded.lines,
  }
}

/** 读项目根目录的 `AGENTS.md`（及按兼容策略读取 `CLAUDE.md`）。目录不存在时返回 undefined。 */
export function readAgentsMd(
  root: string,
  compatMode: ClaudeCompatMode = 'fallback',
): LoadedAgentsMd | undefined {
  const agents = readRootNamedFile(root, 'AGENTS.md')
  if (compatMode === 'off') return agents
  if (compatMode === 'fallback') return agents ?? readRootNamedFile(root, 'CLAUDE.md')

  // merge 模式：AGENTS.md 与 CLAUDE.md 并存时依次拼接并共享 32 KB 上限
  const claude = readRootNamedFile(root, 'CLAUDE.md')
  if (!agents) return claude
  if (!claude) return agents

  const combinedRaw = Buffer.from(`${agents.text}\n\n${claude.text}`, 'utf8')
  const totalBytes = agents.bytes + claude.bytes
  const decoded = decodeAgentsMd(combinedRaw, combinedRaw.length, AGENTS_MD_MAX_BYTES)!
  return {
    text: decoded.text,
    sha256: createHash('sha256').update(decoded.included).digest('hex'),
    bytes: totalBytes,
    truncated: agents.truncated || claude.truncated || decoded.truncated,
    lines: countLines(decoded.text),
  }
}

/** 项目关闭读取时不碰磁盘。读不到或文件是空的时返回 undefined。 */
export function loadProjectAgentsMd(
  project: {
    readonly path: string
    readonly readAgentsMd: boolean
    readonly claudeCompatMode?: ClaudeCompatMode
  },
  read: (root: string, compatMode?: ClaudeCompatMode) => LoadedAgentsMd | undefined = readAgentsMd,
): LoadedAgentsMd | undefined {
  if (!project.readAgentsMd) return undefined
  return read(project.path, project.claudeCompatMode ?? 'fallback')
}

/** 只读检查项目根目录会被加载的根指令文件清单（供设置页预览）。 */
export function inspectRootInstructions(
  root: string,
  options: { readonly readAgentsMd: boolean; readonly claudeCompatMode?: ClaudeCompatMode },
): RootRuleFileInfo[] {
  if (!options.readAgentsMd) return []
  const mode = options.claudeCompatMode ?? 'fallback'
  const agents = readRootNamedFile(root, 'AGENTS.md')
  const files: RootRuleFileInfo[] = []
  if (agents) {
    files.push({
      relPath: agents.fileName,
      bytes: agents.bytes,
      lines: agents.lines,
      truncated: agents.truncated,
    })
  }
  if (mode === 'off') return files
  if (mode === 'fallback' && agents) return files
  const claude = readRootNamedFile(root, 'CLAUDE.md')
  if (claude) {
    files.push({
      relPath: claude.fileName,
      bytes: claude.bytes,
      lines: claude.lines,
      truncated: claude.truncated,
    })
  }
  return files
}
