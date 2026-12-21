/** Agent / 设置页 Hooks 写管理 RPC（从 host-main.ts 拆出以控制文件规模）。 */
import { z } from 'zod'
import { HookAgentList, HookPatchInput, HookWriteInput } from '../hooks.js'

/** 主进程 → 宿主的 Hooks 管理 RPC（host 调用 main）。 */
export const hostHookAdminRequests = {
  'host.hooks.list': {
    params: z.object({}),
    result: HookAgentList,
  },
  'host.hooks.create': {
    params: HookWriteInput,
    result: HookAgentList,
  },
  'host.hooks.update': {
    params: HookPatchInput,
    result: HookAgentList,
  },
  'host.hooks.delete': {
    params: z.object({
      hookId: z.string().min(1).max(64),
      fingerprint: z.string().min(1).max(128),
    }),
    result: HookAgentList,
  },
} as const
