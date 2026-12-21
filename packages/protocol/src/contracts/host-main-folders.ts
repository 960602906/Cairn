/** `host.init` 里项目副目录相关的共享 schema（控制 host-main.ts 体积）。 */
import { z } from 'zod'

export const CheckpointRef = z.string().regex(/^refs\/cairn\/[A-Za-z0-9._/-]+$/)

/** 副目录绝对路径列表（多目录工作区）。 */
export const SecondaryRootsSchema = z.array(z.string().min(1))

/** 一个副目录的影子仓库位置；主目录仍用 `checkpoints.gitDir/ref`。 */
export const FolderCheckpointLocationSchema = z.object({
  path: z.string().min(1),
  gitDir: z.string().min(1),
  ref: CheckpointRef,
})
