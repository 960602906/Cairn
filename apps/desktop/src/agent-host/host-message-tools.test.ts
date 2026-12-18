import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import {
  createMessageClient,
  registerMessageTools,
  type MessageClient,
} from './host-message-tools.js'

const request = vi.fn()

function client() {
  request.mockReset()
  return createMessageClient({ request } as never)
}

describe('createMessageClient', () => {
  it('forwards send params and omits absent optional fields', async () => {
    const c = client()
    request.mockResolvedValue({ messageId: 'msg-1' })
    await expect(c.send({ toSessionId: 's2', kind: 'note', content: 'hello' })).resolves.toEqual({
      messageId: 'msg-1',
    })
    expect(request).toHaveBeenCalledWith('host.messages.send', {
      toSessionId: 's2',
      kind: 'note',
      content: 'hello',
    })

    request.mockResolvedValue({ messageId: 'msg-2' })
    await c.send({
      toSessionId: 's2',
      kind: 'request',
      title: '帮我修一下',
      content: '请修复',
      replyToMessageId: 'msg-1',
    })
    expect(request).toHaveBeenLastCalledWith('host.messages.send', {
      toSessionId: 's2',
      kind: 'request',
      title: '帮我修一下',
      content: '请修复',
      replyToMessageId: 'msg-1',
    })
  })

  it('turns rejection codes into readable tool errors', async () => {
    const c = client()
    const send = (code: string) => {
      request.mockRejectedValueOnce(new RpcError(code, {}))
      return c
        .send({ toSessionId: 's2', kind: 'note', content: 'hi' })
        .catch((error: { code: string; message: string; params: Record<string, unknown> }) => error)
    }
    await expect(send('session_message.target_not_found')).resolves.toMatchObject({
      code: 'tool.execution_failed',
      message: expect.stringContaining('does not exist or is archived'),
      params: { code: 'session_message.target_not_found' },
    })
    await expect(send('session_message.cross_project')).resolves.toMatchObject({
      message: expect.stringContaining('another project'),
    })
    await expect(send('session_message.self_send')).resolves.toMatchObject({
      message: expect.stringContaining('your own session'),
    })
    await expect(send('run.unsupported')).resolves.toMatchObject({
      message: expect.stringContaining('run.unsupported'),
    })
    request.mockRejectedValueOnce(new Error('socket closed'))
    await expect(c.send({ toSessionId: 's2', kind: 'note', content: 'hi' })).rejects.toThrow(
      'socket closed',
    )
  })

  it('forwards targets, inbox and read requests', async () => {
    const c = client()
    request.mockResolvedValueOnce({ targets: [{ sessionId: 's2', title: '会话二' }] })
    await expect(c.targets()).resolves.toEqual({
      targets: [{ sessionId: 's2', title: '会话二' }],
    })
    expect(request).toHaveBeenCalledWith('host.messages.targets', {})

    request.mockResolvedValueOnce({ messages: [], hasMore: false })
    await expect(c.inbox()).resolves.toEqual({ messages: [], hasMore: false })
    expect(request).toHaveBeenCalledWith('host.messages.inbox', {})

    request.mockResolvedValueOnce({})
    await c.markRead(['msg-1', 'msg-2'])
    expect(request).toHaveBeenLastCalledWith('host.messages.read', {
      messageIds: ['msg-1', 'msg-2'],
    })
  })
})

describe('registerMessageTools', () => {
  it('registers send_message with the target list from the main process', async () => {
    request.mockReset()
    const registry = createToolRegistry()
    const client: MessageClient = {
      targets: vi.fn(async () => ({ targets: [{ sessionId: 's2', title: '会话二' }] })),
      send: vi.fn(async () => ({ messageId: 'msg-1' })),
      inbox: vi.fn(async () => ({ messages: [], hasMore: false })),
      markRead: vi.fn(async () => undefined),
      get: vi.fn(async () => ({
        messageId: 'msg-9',
        content: 'hello',
      })),
    }
    const registered = await registerMessageTools({ registry, client, onError: vi.fn() })
    expect(registered.enabled).toBe(true)
    const tool = registry.get('send_message')!
    expect(tool.description).toContain('- s2: 会话二')
    const readTool = registry.get('read_message')!
    const result = await readTool.execute({ messageId: 'msg-9' }, {} as never)
    expect(
      result.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    ).toContain('hello')
  })

  it('skips registration when the main process has no message endpoints', async () => {
    const registry = createToolRegistry()
    const client: MessageClient = {
      targets: vi.fn(async () => {
        throw new RpcError('rpc.method_not_found', { method: 'host.messages.targets' })
      }),
      send: vi.fn(),
      inbox: vi.fn(),
      markRead: vi.fn(),
      get: vi.fn(),
    }
    const onError = vi.fn()
    const registered = await registerMessageTools({ registry, client, onError })
    expect(registered.enabled).toBe(false)
    expect(registry.get('send_message')).toBeUndefined()
    expect(onError).not.toHaveBeenCalled()
  })

  it('reports other target failures and still registers with an empty list', async () => {
    const registry = createToolRegistry()
    const failure = new Error('targets unavailable')
    const client: MessageClient = {
      targets: vi.fn(async () => {
        throw failure
      }),
      send: vi.fn(),
      inbox: vi.fn(),
      markRead: vi.fn(),
      get: vi.fn(),
    }
    const onError = vi.fn()
    const registered = await registerMessageTools({ registry, client, onError })
    expect(registered.enabled).toBe(true)
    expect(onError).toHaveBeenCalledWith(failure)
    expect(registry.get('send_message')?.description).toContain('No other sessions')
  })
})

describe('read_message tool', () => {
  it('reads a full message by id and maps ownership errors', async () => {
    request.mockReset()
    const c = client()
    request.mockResolvedValueOnce({
      messageId: 'msg-1',
      fromSessionId: 's2',
      title: '完整正文',
      content: 'x'.repeat(900),
    })
    await expect(c.get('msg-1')).resolves.toMatchObject({ content: 'x'.repeat(900) })
    expect(request).toHaveBeenCalledWith('host.messages.get', { messageId: 'msg-1' })

    request.mockRejectedValueOnce(new RpcError('session_message.not_found', {}))
    await expect(c.get('other')).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: expect.stringContaining('not addressed to this session'),
    })
    request.mockRejectedValueOnce(new Error('socket closed'))
    await expect(c.get('other')).rejects.toThrow('socket closed')
  })

  it('refreshes send_message targets without re-registering the tool', async () => {
    const registry = createToolRegistry()
    const targets = vi
      .fn()
      .mockResolvedValueOnce({ targets: [{ sessionId: 's2', title: '会话二' }] })
      .mockResolvedValueOnce({ targets: [{ sessionId: 's3', title: '会话三' }] })
    const client: MessageClient = {
      targets,
      send: vi.fn(),
      inbox: vi.fn(),
      markRead: vi.fn(),
      get: vi.fn(),
    }
    const registered = await registerMessageTools({ registry, client, onError: vi.fn() })
    const sendTool = registry.get('send_message')!
    expect(sendTool.description).toContain('- s2: 会话二')
    await registered.refreshTargets()
    expect(registry.get('send_message')).toBe(sendTool)
    expect(sendTool.description).toContain('- s3: 会话三')
    expect(sendTool.description).not.toContain('- s2:')
    const errors = vi.fn()
    const failingTargets = vi
      .fn()
      .mockResolvedValueOnce({ targets: [] })
      .mockRejectedValueOnce(new Error('gone'))
    const failing = await registerMessageTools({
      registry: createToolRegistry(),
      client: { ...client, targets: failingTargets },
      onError: errors,
    })
    await failing.refreshTargets()
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: 'gone' }))
  })
})
