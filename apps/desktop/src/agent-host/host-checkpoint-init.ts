/**
 * `host.init` 到宿主检查点的接线（多目录工作区）：主目录与副目录分别用应用数据目录中的影子仓库。
 */
import {
  createHostCheckpoints,
  type FolderCheckpointLocation,
  type HostCheckpoints,
  type OpenShadowRepo,
} from './checkpoints.js'

interface CheckpointInit {
  readonly gitDir: string
  readonly ref: string
  readonly secondary?:
    readonly { readonly path: string; readonly gitDir: string; readonly ref: string }[] | undefined
}

interface GitInit {
  readonly binary: string
  readonly env?: Readonly<Record<string, string>> | undefined
}

export interface HostCheckpointInitInput {
  readonly init: {
    readonly workspacePath: string
    readonly checkpoints?: CheckpointInit | undefined
    readonly git?: GitInit | undefined
  }
  readonly openCheckpoints?: OpenShadowRepo | undefined
  readonly getSecondaryCheckpoints?: (() => readonly FolderCheckpointLocation[]) | undefined
  readonly onError?: ((error: unknown) => void) | undefined
}

export function createHostCheckpointsForInit({
  init,
  openCheckpoints,
  getSecondaryCheckpoints,
  onError,
}: HostCheckpointInitInput): HostCheckpoints | undefined {
  if (!init.checkpoints || !openCheckpoints) return undefined
  return createHostCheckpoints({
    gitDir: init.checkpoints.gitDir,
    ref: init.checkpoints.ref,
    workTree: init.workspacePath,
    open: openCheckpoints,
    secondaryCheckpoints: () => getSecondaryCheckpoints?.() ?? [],
    ...(init.git
      ? { gitBinary: init.git.binary, ...(init.git.env ? { gitEnv: init.git.env } : {}) }
      : {}),
    ...(onError ? { onError } : {}),
  })
}
