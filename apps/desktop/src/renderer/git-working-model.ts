/**
 * 工作区未提交改动的纯数据模型与状态着色映射（ADR-0060）：
 * - 按 VS Code 源代码管理面板的阅读习惯拆分「已暂存的更改」与「更改」两组；
 * - 支持扁平列表（文件名 + 弱化父目录）与压缩单子目录的目录树（如 `src/renderer` 合并为一级）两种结构；
 * - 统一提供状态短码（M / A / D / R / C / U / ?）的颜色令牌类名，供改动面板、文件树染色与文件标签共用。
 */
import type { GitWorkingFile, GitWorkingFileCode } from '@cairn/protocol'

export type GitWorkingLayout = 'list' | 'tree'

export interface WorkingFileSplit {
  readonly name: string
  readonly dir: string
}

export function splitRepoPath(repoPath: string): WorkingFileSplit {
  const slash = repoPath.lastIndexOf('/')
  if (slash === -1) return { name: repoPath, dir: '' }
  return {
    name: repoPath.slice(slash + 1),
    dir: repoPath.slice(0, slash),
  }
}

/**
 * 对应设计令牌（`tokens.css`）的文字着色：
 * - 新增 / 未跟踪 / 复制：`text-ok`（绿）
 * - 修改：`text-warn`（琥珀）
 * - 删除 / 冲突：`text-danger`（红）
 * - 重命名：`text-accent`（强调色）
 */
export function gitStatusToneClass(code: GitWorkingFileCode): string {
  switch (code) {
    case 'A':
    case '?':
    case 'C':
      return 'text-ok'
    case 'D':
    case 'U':
      return 'text-danger'
    case 'R':
      return 'text-accent'
    case 'M':
      return 'text-warn'
  }
}

/** VS Code 风格单字母显示：未跟踪 `?` 在徽章上展示为更易读的 `U`（Untracked），冲突展示为 `!`。 */
export function gitStatusDisplayLetter(code: GitWorkingFileCode): string {
  if (code === '?') return 'U'
  if (code === 'U') return '!'
  return code
}

export function filterWorkingFiles(
  files: readonly GitWorkingFile[],
  query: string,
): GitWorkingFile[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...files]
  return files.filter(
    (file) =>
      file.path.toLowerCase().includes(needle) ||
      (file.oldPath !== undefined && file.oldPath.toLowerCase().includes(needle)),
  )
}

export interface WorkingFileSections {
  readonly staged: GitWorkingFile[]
  readonly changes: GitWorkingFile[]
}

/**
 * 将工作区文件拆成「已暂存」与「更改」两组：
 * - 同时存在已暂存与未暂存改动（如 `MM`、`AM`）的文件在两组中都会出现，与 `git status` 和 VS Code 一致。
 */
export function partitionWorkingFiles(files: readonly GitWorkingFile[]): WorkingFileSections {
  const staged: GitWorkingFile[] = []
  const changes: GitWorkingFile[] = []
  for (const file of files) {
    if (file.staged) staged.push(file)
    if (file.unstaged || file.untracked || !file.staged) changes.push(file)
  }
  staged.sort((a, b) => a.path.localeCompare(b.path))
  changes.sort((a, b) => a.path.localeCompare(b.path))
  return { staged, changes }
}

export type WorkingTreeNode =
  | {
      readonly kind: 'dir'
      readonly path: string
      readonly label: string
      readonly children: WorkingTreeNode[]
    }
  | {
      readonly kind: 'file'
      readonly path: string
      readonly label: string
      readonly file: GitWorkingFile
    }

interface MutableDirNode {
  path: string
  label: string
  dirs: Map<string, MutableDirNode>
  files: GitWorkingFile[]
}

/**
 * 将一组变更文件构建为紧凑目录树：只有一个子目录且没有直接子文件的目录会自动合并为 `a/b/c`（VS Code Compact Folders）。
 */
export function buildCompactWorkingTree(files: readonly GitWorkingFile[]): WorkingTreeNode[] {
  const root: MutableDirNode = { path: '', label: '', dirs: new Map(), files: [] }

  for (const file of files) {
    const parts = file.path.split('/')
    let cursor = root
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i]!
      const nextPath = cursor.path === '' ? seg : `${cursor.path}/${seg}`
      let child = cursor.dirs.get(seg)
      if (!child) {
        child = { path: nextPath, label: seg, dirs: new Map(), files: [] }
        cursor.dirs.set(seg, child)
      }
      cursor = child
    }
    cursor.files.push(file)
  }

  const finalizeDir = (node: MutableDirNode): WorkingTreeNode[] => {
    const dirEntries = [...node.dirs.values()].sort((a, b) => a.label.localeCompare(b.label))
    const out: WorkingTreeNode[] = []

    for (const sub of dirEntries) {
      let current = sub
      let mergedLabel = sub.label
      while (current.dirs.size === 1 && current.files.length === 0) {
        const onlyChild = [...current.dirs.values()][0]!
        mergedLabel = `${mergedLabel}/${onlyChild.label}`
        current = onlyChild
      }
      out.push({
        kind: 'dir',
        path: current.path,
        label: mergedLabel,
        children: finalizeDir(current),
      })
    }

    const sortedFiles = [...node.files].sort((a, b) => a.path.localeCompare(b.path))
    for (const file of sortedFiles) {
      const { name } = splitRepoPath(file.path)
      out.push({
        kind: 'file',
        path: file.path,
        label: name,
        file,
      })
    }
    return out
  }

  return finalizeDir(root)
}
