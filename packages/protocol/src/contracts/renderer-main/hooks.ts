import { z } from 'zod'
import { Id } from '../../common.js'
import { HookScope, HookSettingsView } from '../../hooks.js'

export {
  HookScope,
  HookSettingsEntry,
  HookSettingsGroup,
  HookSettingsView,
  HookAgentEntry,
  HookAgentSkipped,
  HookAgentList,
  HookWriteInput,
  HookPatchInput,
} from '../../hooks.js'

export const hooksRequests = {
  'hooks.list': {
    params: z.object({ sessionId: Id.optional() }),
    result: HookSettingsView,
  },
  'hooks.setEnabled': {
    params: z.object({
      sessionId: Id.optional(),
      hookId: z.string().min(1).max(64),
      fingerprint: z.string().min(1).max(128),
      enabled: z.boolean(),
    }),
    result: HookSettingsView,
  },
  'hooks.revealFile': {
    params: z.object({
      sessionId: Id.optional(),
      source: HookScope,
    }),
    result: z.object({}),
  },
} as const
