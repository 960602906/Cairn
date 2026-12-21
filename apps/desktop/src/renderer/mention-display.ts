import { parseFolderVirtualPath } from '@cairn/protocol'
import { lastSegment } from './paths.js'

/** @ 候选的显示路径：副目录文件用“文件夹名/相对路径”，其余保持原样。 */
export function mentionDisplayPath(path: string): string {
  const folder = parseFolderVirtualPath(path)
  if (!folder) return path
  return folder.relative === ''
    ? lastSegment(folder.root)
    : `${lastSegment(folder.root)}/${folder.relative}`
}
