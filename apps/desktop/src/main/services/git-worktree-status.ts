/**
 * 只读 Git 工作区未提交状态解析与文件清单构建（ADR-0060）：
 * - 基于 `git status --porcelain=v1 -z -uall` 列出所有已暂存、未暂存与未跟踪文件；
 * - 有改动时按 `git diff HEAD --numstat -z`（无 HEAD 时退回 `--cached` 与工作区合并）补齐增删行数；
 * - 未跟踪小文本文件在仓库边界内计算行数并识别二进制，供侧栏「改动」列表、文件树染色与文件 Diff 共用。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { GitRunner } from '@cairn/checkpoint'
import type {
  FileChangeKind,
  GitChangedFile,
  GitWorkingFile,
  GitWorkingFileCode,
  GitWorkingStatusResult,
  GitWorkingSummary,
} from '@cairn/protocol'

/** 未跟踪文本文件行数统计的上限，避免海量生成物拖慢侧栏刷新。 */
const MAX_UNTRACKED_STAT_FILES = 32
const MAX_UNTRACKED_STAT_BYTES = 256 * 1024

const UNMERGED_XY: ReadonlySet<string> = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

export const EMPTY_WORKING_SUMMARY: GitWorkingSummary = {
  staged: 0,
  unstaged: 0,
  untracked: 0,
  total: 0,
}

export interface RawPorcelainEntry {
  readonly xy: string
  readonly path: string
  readonly oldPath?: string | undefined
}

export function sameOrInsideRepo(root: string, candidate: string): boolean {
  const rel = path.relative(
    process.platform === 'win32' ? root.toLowerCase() : root,
    process.platform === 'win32' ? candidate.toLowerCase() : candidate,
  )
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function parsePorcelainEntries(stdout: string): {
  readonly summary: GitWorkingSummary
  readonly entries: RawPorcelainEntry[]
} {
  let staged = 0
  let unstaged = 0
  let untracked = 0
  let total = 0
  const entries: RawPorcelainEntry[] = []
  const tokens = stdout.split('\0')

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token.length < 4) continue
    const xy = token.slice(0, 2)
    if (xy === '!!') continue
    const x = xy[0]!
    const y = xy[1]!
    const filePath = token.slice(3)
    let oldPath: string | undefined
    // 重命名或复制在 `-z` 模式下紧跟一个原路径字段。
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = tokens[i + 1] || undefined
      i += 1
    }
    if (xy === '??') {
      untracked += 1
      total += 1
    } else {
      if (x !== ' ') staged += 1
      if (y !== ' ') unstaged += 1
      total += 1
    }
    entries.push({
      xy,
      path: filePath,
      ...(oldPath !== undefined ? { oldPath } : {}),
    })
  }

  return {
    summary: { staged, unstaged, untracked, total },
    entries,
  }
}

export function parseWorkingPorcelain(stdout: string): GitWorkingSummary {
  return parsePorcelainEntries(stdout).summary
}

export interface NumstatEntry {
  added: number
  removed: number
  binary: boolean
}

export function collectNumstatInto(
  raw: string,
  statsByPath: Map<string, NumstatEntry>,
  accumulate = false,
): void {
  const parts = raw.split('\0')
  for (let i = 0; i < parts.length; i += 1) {
    const line = parts[i]!
    if (!line) continue
    const tab1 = line.indexOf('\t')
    const tab2 = tab1 === -1 ? -1 : line.indexOf('\t', tab1 + 1)
    if (tab1 === -1 || tab2 === -1) continue
    const addStr = line.slice(0, tab1)
    const delStr = line.slice(tab1 + 1, tab2)
    let filePath = line.slice(tab2 + 1)
    // 重命名在 numstat -z 下路径为空，紧跟 oldPath 与 newPath 两个 NUL 项。
    if (filePath === '' && i + 2 < parts.length) {
      filePath = parts[i + 2]!
      i += 2
    }
    const binary = addStr === '-' || delStr === '-'
    const added = binary ? 0 : Number.parseInt(addStr, 10) || 0
    const removed = binary ? 0 : Number.parseInt(delStr, 10) || 0
    const prev = accumulate ? statsByPath.get(filePath) : undefined
    if (prev) {
      const mergedBinary = prev.binary || binary
      statsByPath.set(filePath, {
        added: mergedBinary ? 0 : prev.added + added,
        removed: mergedBinary ? 0 : prev.removed + removed,
        binary: mergedBinary,
      })
    } else {
      statsByPath.set(filePath, { added, removed, binary })
    }
  }
}

function classifyPorcelainCode(xy: string): {
  readonly code: GitWorkingFileCode
  readonly kind: FileChangeKind
  readonly staged: boolean
  readonly unstaged: boolean
  readonly untracked: boolean
} {
  if (xy === '??') {
    return { code: '?', kind: 'create', staged: false, unstaged: false, untracked: true }
  }
  const x = xy[0]!
  const y = xy[1]!
  const staged = x !== ' ' && x !== '?' && x !== '!'
  const unstaged = y !== ' ' && y !== '?' && y !== '!'
  if (UNMERGED_XY.has(xy)) {
    return { code: 'U', kind: 'modify', staged, unstaged, untracked: false }
  }
  if (x === 'D' || y === 'D') {
    return { code: 'D', kind: 'delete', staged, unstaged, untracked: false }
  }
  if (x === 'R' || y === 'R') {
    return { code: 'R', kind: 'modify', staged, unstaged, untracked: false }
  }
  if (x === 'C' || y === 'C') {
    return { code: 'C', kind: 'create', staged, unstaged, untracked: false }
  }
  if (x === 'A' || y === 'A') {
    return { code: 'A', kind: 'create', staged, unstaged, untracked: false }
  }
  return { code: 'M', kind: 'modify', staged, unstaged, untracked: false }
}

function countTextLines(buf: Buffer): { readonly added: number; readonly binary: boolean } {
  if (buf.subarray(0, 8000).includes(0)) return { added: 0, binary: true }
  if (buf.byteLength === 0) return { added: 0, binary: false }
  const text = buf.toString('utf8')
  let lines = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1
  }
  if (!text.endsWith('\n')) lines += 1
  return { added: lines, binary: false }
}

async function statUntrackedFile(root: string, relPath: string): Promise<NumstatEntry | undefined> {
  const candidate = path.resolve(root, ...relPath.split('/'))
  if (!sameOrInsideRepo(root, candidate)) return undefined
  try {
    const real = await fsp.realpath(candidate)
    if (!sameOrInsideRepo(root, real)) return undefined
    const stat = await fsp.stat(real)
    if (!stat.isFile() || stat.size > MAX_UNTRACKED_STAT_BYTES) return undefined
    const buf = await fsp.readFile(real)
    const { added, binary } = countTextLines(buf)
    return { added, removed: 0, binary }
  } catch {
    return undefined
  }
}

export async function readWorkingTreeStatus(
  git: GitRunner,
  root: string,
): Promise<GitWorkingStatusResult> {
  const [statusRes, headSym] = await Promise.all([
    git.run(['status', '--porcelain=v1', '-z', '-uall'], { cwd: root, allowFail: true }),
    git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root, allowFail: true }),
  ])

  if (statusRes.code !== 0) {
    return {
      isRepo: false,
      working: EMPTY_WORKING_SUMMARY,
      files: [],
    }
  }

  const currentBranch =
    headSym.code === 0 ? headSym.stdout.toString('utf8').trim() || undefined : undefined
  const { summary, entries } = parsePorcelainEntries(statusRes.stdout.toString('utf8'))

  if (entries.length === 0) {
    return {
      isRepo: true,
      ...(currentBranch ? { currentBranch } : {}),
      working: summary,
      files: [],
    }
  }

  const statsByPath = new Map<string, NumstatEntry>()
  const hasTracked = entries.some((entry) => entry.xy !== '??')
  if (hasTracked) {
    const numstatHead = await git.run(['diff', 'HEAD', '--numstat', '-z', '--'], {
      cwd: root,
      allowFail: true,
    })
    if (numstatHead.code === 0) {
      collectNumstatInto(numstatHead.stdout.toString('utf8'), statsByPath)
    } else {
      const [cachedRes, workRes] = await Promise.all([
        git.run(['diff', '--cached', '--numstat', '-z', '--'], { cwd: root, allowFail: true }),
        git.run(['diff', '--numstat', '-z', '--'], { cwd: root, allowFail: true }),
      ])
      if (cachedRes.code === 0) {
        collectNumstatInto(cachedRes.stdout.toString('utf8'), statsByPath, true)
      }
      if (workRes.code === 0) {
        collectNumstatInto(workRes.stdout.toString('utf8'), statsByPath, true)
      }
    }
  }

  const untrackedPaths = entries
    .filter((entry) => entry.xy === '??')
    .slice(0, MAX_UNTRACKED_STAT_FILES)
    .map((entry) => entry.path)
  if (untrackedPaths.length > 0) {
    const untrackedStats = await Promise.all(
      untrackedPaths.map(
        async (relPath) => [relPath, await statUntrackedFile(root, relPath)] as const,
      ),
    )
    for (const [relPath, stat] of untrackedStats) {
      if (stat) statsByPath.set(relPath, stat)
    }
  }

  const files: GitWorkingFile[] = entries.map((entry) => {
    const meta = classifyPorcelainCode(entry.xy)
    const stat = statsByPath.get(entry.path)
    return {
      path: entry.path,
      ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
      kind: meta.kind,
      code: meta.code,
      staged: meta.staged,
      unstaged: meta.unstaged,
      untracked: meta.untracked,
      added: stat?.added ?? 0,
      removed: stat?.removed ?? 0,
      ...(stat?.binary ? { binary: true } : {}),
    }
  })

  return {
    isRepo: true,
    ...(currentBranch ? { currentBranch } : {}),
    working: summary,
    files,
  }
}

export function workingFilesToChangedFiles(files: readonly GitWorkingFile[]): GitChangedFile[] {
  return files.map((file) => ({
    path: file.path,
    ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    kind: file.kind,
    added: file.added,
    removed: file.removed,
    ...(file.binary ? { binary: true } : {}),
  }))
}
