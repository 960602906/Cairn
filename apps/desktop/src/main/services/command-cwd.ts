import { resolve } from 'node:path'

/** 命令行 cwd 的路径比较（Windows 忽略大小写，与工作区其他路径规则一致）。 */
export function sameCommandCwd(a: string, b: string): boolean {
  return process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b)
}

/** 会话挂载的副目录能否作为后台命令 cwd。 */
export function isFolderCwd(folders: readonly { readonly path: string }[], cwd: string): boolean {
  return folders.some((folder) => sameCommandCwd(cwd, folder.path))
}
