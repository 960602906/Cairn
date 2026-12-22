import { describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import {
  CREATE_HOOK_TOOL,
  DELETE_HOOK_TOOL,
  LIST_HOOKS_TOOL,
  ToolError,
  UPDATE_HOOK_TOOL,
  type ToolContext,
} from '@cairn/core'
import { createHookTools, type HookAdminBridge } from './hook-tools.js'

const ctx = {} as ToolContext

const sampleList = () => ({
  hooks: [
    {
      hookId: 'global:1',
      source: 'global' as const,
      event: 'afterToolCall' as const,
      command: 'pnpm lint',
      loaded: true,
    },
  ],
  skipped: [{ hookId: 'global:2', source: 'global' as const, index: 2, reason: 'missing command' }],
  projectHooksLoaded: true,
})

function bridge(overrides: Partial<HookAdminBridge> = {}): HookAdminBridge {
  return {
    list: vi.fn(async () => sampleList()),
    create: vi.fn(async () => sampleList()),
    update: vi.fn(async () => sampleList()),
    delete: vi.fn(async () => sampleList()),
    ...overrides,
  }
}

describe('hook-tools', () => {
  it('lists hooks with optional project block reason omitted from JSON', async () => {
    const tools = createHookTools(bridge())
    const listTool = tools.find((tool) => tool.name === LIST_HOOKS_TOOL)!
    const result = await listTool.execute({}, ctx)
    if (result.content[0]?.type === 'text') {
      expect(result.content[0].text).toContain('pnpm lint')
      expect(result.content[0].text).not.toContain('projectHooksBlockedReason')
    }

    const blocked = createHookTools(
      bridge({
        list: async () => ({
          ...sampleList(),
          projectHooksLoaded: false,
          projectHooksBlockedReason: 'safe_mode' as const,
        }),
      }),
    ).find((tool) => tool.name === LIST_HOOKS_TOOL)!
    const blockedResult = await blocked.execute({}, ctx)
    if (blockedResult.content[0]?.type === 'text') {
      expect(blockedResult.content[0].text).toContain('safe_mode')
    }
  })

  it('creates, updates and deletes hooks', async () => {
    const api = bridge()
    const tools = createHookTools(api)
    await tools
      .find((tool) => tool.name === CREATE_HOOK_TOOL)!
      .execute({ source: 'global', event: 'beforeTurn', command: 'echo hi' }, ctx)
    expect(api.create).toHaveBeenCalled()
    await tools
      .find((tool) => tool.name === UPDATE_HOOK_TOOL)!
      .execute({ hookId: 'global:1', fingerprint: 'abc', command: 'echo ok' }, ctx)
    expect(api.update).toHaveBeenCalled()
    await tools
      .find((tool) => tool.name === DELETE_HOOK_TOOL)!
      .execute({ hookId: 'global:1', fingerprint: 'abc' }, ctx)
    expect(api.delete).toHaveBeenCalled()
  })

  it.each([
    ['hooks.stale', 'list_hooks again'],
    ['hooks.not_found', 'No hook with that id'],
    ['hooks.project_untrusted', 'not trusted'],
    ['hooks.safe_mode', 'Safe mode'],
    ['hooks.invalid', 'invalid'],
    ['hooks.unknown', 'Hook operation failed (hooks.unknown)'],
  ] as const)('maps RpcError %s for agents', async (code, hint) => {
    const create = vi.fn(async () => {
      throw new RpcError(code, code === 'hooks.unknown' ? {} : { detail: 'more info' })
    })
    const tool = createHookTools(bridge({ create })).find((tool) => tool.name === CREATE_HOOK_TOOL)!
    await expect(
      tool.execute({ source: 'global', event: 'beforeTurn', command: 'x' }, ctx),
    ).rejects.toMatchObject({
      code,
      message: expect.stringContaining(hint),
    })
  })

  it('uses Rpc hints when detail is omitted', async () => {
    const create = vi.fn(async () => {
      throw new RpcError('hooks.stale', {})
    })
    const tool = createHookTools(bridge({ create })).find((tool) => tool.name === CREATE_HOOK_TOOL)!
    await expect(
      tool.execute({ source: 'global', event: 'beforeTurn', command: 'x' }, ctx),
    ).rejects.toMatchObject({
      message: expect.not.stringContaining('Detail:'),
    })

    const emptyDetail = createHookTools(
      bridge({
        update: async () => {
          throw new RpcError('hooks.invalid', { detail: '' })
        },
      }),
    ).find((tool) => tool.name === UPDATE_HOOK_TOOL)!
    await expect(
      emptyDetail.execute({ hookId: 'global:1', fingerprint: 'x' }, ctx),
    ).rejects.toMatchObject({
      message: expect.not.stringContaining('Detail:'),
    })
  })

  it('passes ToolError through and wraps generic failures', async () => {
    const passthrough = createHookTools(
      bridge({
        update: async () => {
          throw new ToolError('custom', 'already a tool error')
        },
      }),
    ).find((tool) => tool.name === UPDATE_HOOK_TOOL)!
    await expect(
      passthrough.execute({ hookId: 'global:1', fingerprint: 'x' }, ctx),
    ).rejects.toBeInstanceOf(ToolError)

    const generic = createHookTools(
      bridge({
        delete: async () => {
          throw new Error('disk full')
        },
      }),
    ).find((tool) => tool.name === DELETE_HOOK_TOOL)!
    await expect(
      generic.execute({ hookId: 'global:1', fingerprint: 'x' }, ctx),
    ).rejects.toMatchObject({ message: 'disk full' })

    const nonError = createHookTools(
      bridge({
        list: async () => {
          throw 'boom'
        },
      }),
    ).find((tool) => tool.name === LIST_HOOKS_TOOL)!
    await expect(nonError.execute({}, ctx)).rejects.toMatchObject({
      message: 'Hook operation failed.',
    })
  })
})
