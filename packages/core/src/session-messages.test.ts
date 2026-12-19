import { describe, expect, it, vi } from 'vitest'
import {
  INBOX_CONTENT_PREVIEW_MAX,
  INBOX_CONTEXT_MAX_MESSAGES,
  READ_MESSAGE_TOOL,
  SEND_MESSAGE_TOOL,
  createReadMessageTool,
  createSendMessageTool,
  formatInboxContext,
  type InboxMessagePreview,
  type ToolContext,
} from './index.js'

const ctx = {} as ToolContext

const message = (overrides: Partial<InboxMessagePreview> = {}): InboxMessagePreview => ({
  messageId: 'msg-1',
  fromSessionId: 's1',
  kind: 'request',
  content: '请修复 src/a.ts 的类型错误',
  createdAt: 100,
  ...overrides,
})

describe('formatInboxContext', () => {
  it('returns undefined for an empty inbox', () => {
    expect(formatInboxContext([])).toBeUndefined()
  })

  it('renders each message with sender, title and reply hints', () => {
    const text = formatInboxContext([
      message({ title: '帮我修一下' }),
      message({ messageId: 'msg-2', kind: 'note', content: '已合并' }),
    ])
    expect(text).toContain('[request] from session s1 — 帮我修一下')
    expect(text).toContain('messageId: msg-1')
    expect(text).toContain('reply with toSessionId=s1 and replyToMessageId=msg-1')
    expect(text).toContain('请修复 src/a.ts 的类型错误')
    expect(text).toContain('[note] from session s1 (messageId: msg-2)')
    expect(text).not.toContain('More unread messages')
  })

  it('truncates long content to the preview limit', () => {
    const long = 'x'.repeat(INBOX_CONTENT_PREVIEW_MAX + 50)
    const text = formatInboxContext([message({ content: long })])!
    expect(text).toContain('(truncated')
    expect(text).toContain('call read_message with messageId msg-1')
    expect(text).not.toContain('x'.repeat(INBOX_CONTENT_PREVIEW_MAX + 1))
  })

  it('caps the number of rendered messages and notes more', () => {
    const many = Array.from({ length: INBOX_CONTEXT_MAX_MESSAGES + 2 }, (_, index) =>
      message({ messageId: `msg-${index}` }),
    )
    const text = formatInboxContext(many)!
    expect(text.match(/messageId: msg-/g)).toHaveLength(INBOX_CONTEXT_MAX_MESSAGES)
    expect(text).toContain('More unread messages')
    expect(formatInboxContext([message()], true)).toContain('More unread messages')
  })

  it('uses a placeholder for an untitled message', () => {
    const text = formatInboxContext([message()])!
    expect(text).toContain('from session s1 (messageId: msg-1)')
  })

  it('renders system messages without a reply hint (ADR-0067 §6)', () => {
    const text = formatInboxContext([
      message({
        fromSessionId: undefined,
        title: 'Merge conflict in 1 file: src/a.ts',
        content: '请读取主工作区版本后重新编辑',
      }),
    ])!
    expect(text).toContain(
      '- [request] from the system merger — Merge conflict in 1 file: src/a.ts (messageId: msg-1)',
    )
    expect(text).toContain('请读取主工作区版本后重新编辑')
    expect(text).not.toContain('reply with')
  })
})

describe('send_message tool', () => {
  function harness(targets = [{ sessionId: 's2', title: '会话二' }]) {
    const send = vi.fn(async () => ({ messageId: 'msg-9' }))
    const tool = createSendMessageTool({ targets, send })
    return {
      tool,
      send,
      run: async (input: unknown) =>
        (await tool.execute(input, ctx)).content
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join(''),
    }
  }

  it('lists available target sessions in the description', () => {
    const { tool } = harness([
      { sessionId: 's2', title: '会话二' },
      { sessionId: 's3', title: '   ' },
    ])
    expect(tool.name).toBe(SEND_MESSAGE_TOOL)
    expect(tool.category).toBe('write')
    expect(tool.description).toContain('- s2: 会话二')
    expect(tool.description).toContain('- s3: (untitled)')
    expect(tool.description).toContain('complete, self-contained handoff')
    expect(harness([]).tool.description).toContain('No other sessions are currently open')
  })

  it('sends a validated message through the main process', async () => {
    const h = harness()
    const text = await h.run({
      toSessionId: '  s2  ',
      kind: 'request',
      title: ' 帮我修一下 ',
      content: '  请修复 src/a.ts  ',
      replyToMessageId: 'msg-1',
    })
    expect(h.send).toHaveBeenCalledWith({
      toSessionId: 's2',
      kind: 'request',
      title: '帮我修一下',
      content: '请修复 src/a.ts',
      replyToMessageId: 'msg-1',
    })
    expect(text).toContain('Sent message msg-9 to session s2')
  })

  it('rejects invalid input before calling the main process', async () => {
    const h = harness()
    await expect(
      h.run({ toSessionId: 's2', kind: 'request', content: '   ' }),
    ).rejects.toMatchObject({ code: 'tool.invalid_input' })
    await expect(
      h.run({ toSessionId: 's2', kind: 'shout', content: 'hello' }),
    ).rejects.toMatchObject({ code: 'tool.invalid_input' })
    await expect(h.run('not-an-object')).rejects.toThrow('input:')
    expect(h.send).not.toHaveBeenCalled()
  })

  it('propagates send failures from the main process', async () => {
    const tool = createSendMessageTool({
      targets: [],
      send: async () => {
        throw new Error('cross project')
      },
    })
    await expect(
      tool.execute({ toSessionId: 's9', kind: 'note', content: 'hi' }, ctx),
    ).rejects.toThrow('cross project')
  })

  it('refreshes the description when targets change', () => {
    let targets = [{ sessionId: 's2', title: '会话二' }]
    const tool = createSendMessageTool({
      get targets() {
        return targets
      },
      send: async () => ({ messageId: 'msg-1' }),
    })
    expect(tool.description).toContain('- s2: 会话二')
    targets = [{ sessionId: 's3', title: '会话三' }]
    expect(tool.description).toContain('- s3: 会话三')
  })
})

describe('read_message tool', () => {
  it('returns the full message text with sender metadata', async () => {
    const read = vi.fn(async () => ({
      messageId: 'msg-1',
      fromSessionId: 's2',
      title: '完整内容',
      content: 'x'.repeat(2000),
    }))
    const tool = createReadMessageTool({ read })
    expect(tool.name).toBe(READ_MESSAGE_TOOL)
    expect(tool.category).toBe('read')
    const output = await tool.execute({ messageId: ' msg-1 ' }, ctx)
    const text = output.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    expect(read).toHaveBeenCalledWith('msg-1')
    expect(text).toContain('Message msg-1 from s2 — 完整内容')
    expect(text).toContain('x'.repeat(2000))
  })

  it('labels system messages and rejects missing message ids', async () => {
    const tool = createReadMessageTool({
      read: async () => ({ messageId: 'sys-1', content: '系统报告' }),
    })
    const output = await tool.execute({ messageId: 'sys-1' }, ctx)
    expect(
      output.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    ).toContain('from the system merger')
    await expect(tool.execute({}, ctx)).rejects.toMatchObject({ code: 'tool.invalid_input' })
  })
})
