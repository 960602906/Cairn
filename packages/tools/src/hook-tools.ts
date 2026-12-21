/**
 * 用户生命周期 Hooks 管理工具（`list_hooks` / `create_hook` / `update_hook` / `delete_hook`）。
 *
 * 读写走主进程专用接口，不经过 `write_file`。查看为只读；写工具需审批且不在无人值守根运行注册。
 */
import {
  CREATE_HOOK_TOOL,
  DELETE_HOOK_TOOL,
  LIST_HOOKS_TOOL,
  ToolError,
  ToolErrorCode,
  UPDATE_HOOK_TOOL,
  type ToolDefinition,
  type ToolOutput,
} from '@cairn/core'
import {
  RpcError,
  type HookAgentList,
  type HookPatchInput,
  type HookWriteInput,
} from '@cairn/protocol'

export interface HookAdminBridge {
  list(): Promise<HookAgentList>
  create(input: HookWriteInput): Promise<HookAgentList>
  update(input: HookPatchInput): Promise<HookAgentList>
  delete(input: { hookId: string; fingerprint: string }): Promise<HookAgentList>
}

const scopeSchema = {
  type: 'string',
  enum: ['global', 'project'],
  description:
    'global = app data hooks.json; project = .cairn/hooks.json in the current workspace.',
} as const

const eventSchema = {
  type: 'string',
  enum: ['beforeToolCall', 'afterToolCall', 'beforeTurn', 'afterTurn'],
} as const

const hookErrorHint = (code: string, fallback: string): string => {
  switch (code) {
    case 'hooks.stale':
      return 'The hooks file changed after you read it. Call list_hooks again, then retry with a fresh hookId and fingerprint.'
    case 'hooks.not_found':
      return 'No hook with that id. Call list_hooks to list current hooks.'
    case 'hooks.project_untrusted':
      return 'The project is not trusted. Project hooks can be listed but not modified until the user trusts the project.'
    case 'hooks.safe_mode':
      return 'Safe mode is on. Project hooks cannot be modified.'
    case 'hooks.invalid':
      return 'The hook definition is invalid. Fix the field reported in the error, then retry.'
    default:
      return fallback
  }
}

const toToolError = (error: unknown): ToolError => {
  if (error instanceof RpcError) {
    const detail = error.params?.['detail']
    const code = error.code
    const message =
      typeof detail === 'string' && detail !== ''
        ? `${hookErrorHint(code, `Hook operation failed (${code}).`)} Detail: ${detail}`
        : hookErrorHint(code, `Hook operation failed (${code}).`)
    return new ToolError(code, message, error.params ?? {})
  }
  if (error instanceof ToolError) return error
  return new ToolError(
    ToolErrorCode.ExecutionFailed,
    error instanceof Error ? error.message : 'Hook operation failed.',
  )
}

const run = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action()
  } catch (error) {
    throw toToolError(error)
  }
}

const textOutput = (text: string): ToolOutput => ({
  content: [{ type: 'text', text }],
})

const summarize = (list: HookAgentList): string =>
  JSON.stringify(
    {
      hooks: list.hooks,
      skipped: list.skipped,
      projectHooksLoaded: list.projectHooksLoaded,
      ...(list.projectHooksBlockedReason
        ? { projectHooksBlockedReason: list.projectHooksBlockedReason }
        : {}),
    },
    null,
    2,
  )

export function createHookTools(bridge: HookAdminBridge): readonly ToolDefinition[] {
  const listTool: ToolDefinition = {
    name: LIST_HOOKS_TOOL,
    description:
      'List global and project lifecycle hooks (before/after tool calls and turns). Includes skipped invalid entries and whether project hooks are loaded.',
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async (_input, _ctx) => textOutput(summarize(await run(() => bridge.list()))),
  }

  const createTool: ToolDefinition = {
    name: CREATE_HOOK_TOOL,
    description:
      'Add a lifecycle hook to global or project hooks.json. Requires event and command.',
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        source: scopeSchema,
        event: eventSchema,
        command: { type: 'string', minLength: 1, maxLength: 8000 },
        matcher: { type: 'string', maxLength: 1000 },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
        allowUnattended: { type: 'boolean' },
        enabled: { type: 'boolean' },
      },
      required: ['source', 'event', 'command'],
      additionalProperties: false,
    },
    execute: async (input, _ctx) =>
      textOutput(summarize(await run(() => bridge.create(input as HookWriteInput)))),
  }

  const updateTool: ToolDefinition = {
    name: UPDATE_HOOK_TOOL,
    description:
      'Update one hook by hookId and fingerprint from list_hooks. Omitted fields stay unchanged.',
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        hookId: { type: 'string' },
        fingerprint: { type: 'string' },
        event: eventSchema,
        command: { type: 'string', minLength: 1, maxLength: 8000 },
        matcher: { type: 'string', maxLength: 1000 },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
        allowUnattended: { type: 'boolean' },
        enabled: { type: 'boolean' },
      },
      required: ['hookId', 'fingerprint'],
      additionalProperties: false,
    },
    execute: async (input, _ctx) =>
      textOutput(summarize(await run(() => bridge.update(input as HookPatchInput)))),
  }

  const deleteTool: ToolDefinition = {
    name: DELETE_HOOK_TOOL,
    description: 'Remove one hook by hookId and fingerprint from list_hooks.',
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    inputSchema: {
      type: 'object',
      properties: {
        hookId: { type: 'string' },
        fingerprint: { type: 'string' },
      },
      required: ['hookId', 'fingerprint'],
      additionalProperties: false,
    },
    execute: async (input, _ctx) =>
      textOutput(
        summarize(await run(() => bridge.delete(input as { hookId: string; fingerprint: string }))),
      ),
  }

  return [listTool, createTool, updateTool, deleteTool]
}
