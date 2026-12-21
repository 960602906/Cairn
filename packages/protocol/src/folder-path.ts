/**
 * 项目副目录的虚拟路径（多目录工作区）。
 *
 * 工具与界面里副目录文件用 `@folder/<编码后的绝对路径>/<相对路径>` 表示：
 * - 相对路径始终相对当前会话工作区（主目录或它的 worktree），副目录必须用绝对路径访问；
 * - 虚拟路径只用于内部标识与权限规则匹配，不把副目录内容伪装成主目录里的文件；
 * - 编码只用 encodeURIComponent，保留原始绝对路径，便于解析、校验与展示。
 */
const PREFIX = '@folder/'

export function toFolderVirtualPath(root: string, relative = ''): string {
  const rel = relative === '.' ? '' : relative.replace(/\\/g, '/').replace(/^\/+/, '')
  return `${PREFIX}${encodeURIComponent(root)}${rel === '' ? '' : `/${rel}`}`
}

export function isFolderVirtualPath(path: string): boolean {
  return path.startsWith(PREFIX)
}

/**
 * 解析副目录虚拟路径。`root` 是编码前的绝对路径，`relative` 是相对副目录的路径（根目录为 ''）。
 */
export function parseFolderVirtualPath(
  path: string,
): { readonly root: string; readonly relative: string } | undefined {
  if (!path.startsWith(PREFIX)) return undefined
  const rest = path.slice(PREFIX.length)
  const slash = rest.indexOf('/')
  const encoded = slash < 0 ? rest : rest.slice(0, slash)
  const relative = slash < 0 ? '' : rest.slice(slash + 1)
  if (encoded === '') return undefined
  try {
    const root = decodeURIComponent(encoded)
    if (root === '' || root.includes('\0')) return undefined
    if (relative.split('/').includes('..')) return undefined
    return { root, relative }
  } catch {
    return undefined
  }
}

/** 从副目录虚拟路径里取出文件夹名，用于文件树与 @ 搜索的显示。 */
export function folderNameOf(path: string): string | undefined {
  const parsed = parseFolderVirtualPath(path)
  if (!parsed) return undefined
  const parts = parsed.root.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts.at(-1) || parsed.root
}
