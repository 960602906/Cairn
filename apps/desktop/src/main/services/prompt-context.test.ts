import { describe, expect, it } from 'vitest'
import type { AgentSummary, SessionSummary, SkillCatalogEntry } from '@cairn/protocol'
import {
  AGENT_CONTEXT_HEADER,
  expandPromptAgents,
  expandPromptSessions,
  expandPromptSkills,
  SESSION_TARGET_CONTEXT_HEADER,
  SKILL_CONTEXT_HEADER,
} from './prompt-context.js'

describe('agent context header', () => {
  it('encourages delegation when the user @-mentions an agent', () => {
    expect(AGENT_CONTEXT_HEADER).toContain('prefer delegating')
  })
})

describe('expandPromptSessions', () => {
  it('keeps same-project targets, dedupes them and uses the stored title', () => {
    const available = [
      session('s1', '当前'),
      session('s2', '会话二'),
      session('s3', '   '),
      session('s4', '归档', { status: 'archived' }),
      session('s5', '别的项目', { projectPath: '/other' }),
    ]
    expect(
      expandPromptSessions(available, 's1', [
        { sessionId: 's2', title: '伪造标题' },
        { sessionId: 's2', title: '重复' },
        { sessionId: 's3', title: 'x' },
        { sessionId: 's4', title: 'x' },
        { sessionId: 's5', title: 'x' },
        { sessionId: 's1', title: 'x' },
        { sessionId: 'missing', title: 'x' },
      ]),
    ).toEqual({
      sessions: [
        { sessionId: 's2', title: '会话二' },
        { sessionId: 's3', title: 's3' },
      ],
      context:
        `${SESSION_TARGET_CONTEXT_HEADER}\n\n` +
        '<session id="s2" title="会话二"/>\n<session id="s3" title="s3"/>',
    })
  })

  it('returns no context when the current session is unknown or nothing matches', () => {
    const available = [session('s1', '当前')]
    expect(expandPromptSessions(available, 'unknown', [{ sessionId: 's1', title: 'x' }])).toEqual({
      sessions: [],
      context: undefined,
    })
    expect(expandPromptSessions(available, 's1', [])).toEqual({
      sessions: [],
      context: undefined,
    })
    expect(expandPromptSessions(available, 's1', [{ sessionId: 'missing', title: 'x' }])).toEqual({
      sessions: [],
      context: undefined,
    })
  })

  it('escapes attribute text', () => {
    const result = expandPromptSessions([session('s1', 'a'), session('s2', 'x"y')], 's1', [
      { sessionId: 's2', title: 'x' },
    ])
    expect(result.context).toContain('title="x&quot;y"')
  })
})

const skill = (name: string, body = `${name} body`): SkillCatalogEntry => ({
  name,
  description: `${name} description`,
  sha256: 'a'.repeat(64),
  source: 'user',
  pinned: false,
  root: `/skills/${name}`,
  body,
  hasScripts: false,
  files: [],
})

const agent = (agentId: string, archived = false): AgentSummary => ({
  agentId,
  name: { 'zh-CN': agentId, 'en-US': agentId },
  description: { 'zh-CN': '描述', 'en-US': 'Description' },
  source: 'user',
  archived,
  status: 'published',
  version: 1,
  hasDraft: false,
  modelMode: 'inherit',
  updatedAt: 1,
})

const session = (
  sessionId: string,
  title: string,
  extra: Partial<SessionSummary> = {},
): SessionSummary => ({
  sessionId,
  title,
  projectPath: '/w',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
  ...extra,
})

describe('agent context header', () => {
  it('asks for a complete handoff when the user @-mentions sessions', () => {
    expect(SESSION_TARGET_CONTEXT_HEADER).toContain('complete, self-contained handoff')
    expect(SESSION_TARGET_CONTEXT_HEADER).toContain('send_message')
  })
})

describe('expandPromptSkills', () => {
  it('keeps only known skills and wraps their bodies', () => {
    expect(
      expandPromptSkills(
        [skill('review'), skill('empty', '  ')],
        [{ name: ' review ' }, { name: 'missing' }, { name: 'review' }],
      ),
    ).toEqual({
      skills: [{ name: 'review' }],
      context: `${SKILL_CONTEXT_HEADER}\n\n<skill name="review">\nreview body\n</skill>`,
    })
  })

  it('has no context when nothing resolves or the body is empty', () => {
    expect(expandPromptSkills([], [{ name: 'review' }])).toEqual({ skills: [], context: undefined })
    expect(expandPromptSkills([skill('empty', '  ')], [{ name: 'empty' }])).toEqual({
      skills: [{ name: 'empty' }],
      context: undefined,
    })
    expect(expandPromptSkills([skill('review')], [])).toEqual({ skills: [], context: undefined })
    expect(expandPromptSkills([skill('review')], [{ name: '   ' }])).toEqual({
      skills: [],
      context: undefined,
    })
  })

  it('escapes attribute text', () => {
    const result = expandPromptSkills([skill('a"b')], [{ name: 'a"b' }])
    expect(result.context).toContain('name="a&quot;b"')
  })

  it('trims skill names before lookup', () => {
    expect(expandPromptSkills([skill('mcp-management')], [{ name: '  mcp-management  ' }])).toEqual(
      {
        skills: [{ name: 'mcp-management' }],
        context: expect.stringContaining('<skill name="mcp-management">'),
      },
    )
  })
})

describe('expandPromptAgents', () => {
  it('keeps available agents and builds a delegation hint', () => {
    expect(
      expandPromptAgents(
        [agent('user.review'), agent('user.gone', true)],
        [
          { agentId: 'user.review', name: '审查员' },
          { agentId: 'user.gone', name: '已归档' },
          { agentId: 'unknown', name: 'x' },
          { agentId: 'user.review', name: '审查员' },
        ],
      ),
    ).toEqual({
      agents: [{ agentId: 'user.review', name: '审查员' }],
      context: `${AGENT_CONTEXT_HEADER}\n\n<agent id="user.review" name="审查员"/>`,
    })
  })

  it('falls back to the id and ignores everything unknown', () => {
    expect(expandPromptAgents([agent('user.x')], [{ agentId: 'user.x', name: ' ' }])).toEqual({
      agents: [{ agentId: 'user.x', name: 'user.x' }],
      context: `${AGENT_CONTEXT_HEADER}\n\n<agent id="user.x" name="user.x"/>`,
    })
    expect(expandPromptAgents([], [{ agentId: 'user.x', name: 'x' }])).toEqual({
      agents: [],
      context: undefined,
    })
  })

  it('only keeps targets inside the delegation whitelist', () => {
    const available = [agent('builtin.explorer'), agent('builtin.coder')]
    const requested = [
      { agentId: 'builtin.explorer', name: '探索员' },
      { agentId: 'builtin.coder', name: '编程助手' },
    ]
    expect(
      expandPromptAgents(available, requested, {
        enabled: true,
        agentIds: ['builtin.explorer'],
      }),
    ).toEqual({
      agents: [{ agentId: 'builtin.explorer', name: '探索员' }],
      context: `${AGENT_CONTEXT_HEADER}\n\n<agent id="builtin.explorer" name="探索员"/>`,
    })
    // 委派关闭时一个都不展开，模型也就不会收到 “去调用 delegate” 的说明。
    expect(expandPromptAgents(available, requested, { enabled: false, agentIds: [] })).toEqual({
      agents: [],
      context: undefined,
    })
  })
})
