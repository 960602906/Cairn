/**
 * `host.init` 中的副目录挂载信息同步到宿主进程级状态。
 */
import type { FolderCheckpointLocation } from './checkpoints.js'

export interface HostFolderInitTarget {
  readonly setSecondaryRoots?: (roots: readonly string[]) => void
  readonly setSecondaryCheckpoints?: (roots: readonly FolderCheckpointLocation[]) => void
}

export function applyHostInitFolders(
  target: HostFolderInitTarget,
  init: {
    readonly secondaryRoots?: readonly string[] | undefined
    readonly checkpoints?:
      | {
          readonly secondary?:
            | readonly { readonly path: string; readonly gitDir: string; readonly ref: string }[]
            | undefined
        }
      | undefined
  },
): void {
  target.setSecondaryRoots?.(init.secondaryRoots ?? [])
  target.setSecondaryCheckpoints?.(
    (init.checkpoints?.secondary ?? []).map((folder) => ({
      path: folder.path,
      gitDir: folder.gitDir,
      ref: folder.ref,
    })),
  )
}
