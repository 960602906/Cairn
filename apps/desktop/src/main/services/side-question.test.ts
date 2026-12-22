import { describe, expect, it } from 'vitest'
import { EventTypes, type ModelRef, type PersistedEvent } from '@cairn/protocol'
import {
  buildSideQuestionPrompt,
  buildSideQuestionSnapshot,
  SIDE_QUESTION_SNAPSHOT_MAX_CHARS,
} from './side-question.js'

const m1: ModelRef = { providerId: 'openai', modelId: 'gpt-4o' }
const m2: ModelRef = { providerId: 'anthropic', modelId: 'claude-sonnet' }

let seq = 0
function ev<T extends PersistedEvent['type']>(
  type: T,
  payload: Extract<PersistedEvent, { type: T }>['payload'],
  extra?: { runId?: string; parentRunId?: string; turnId?: string },
): PersistedEvent {
  seq += 1
  return {
    v: 1,
    seq,
    ts: seq * 100,
    sessionId: 's1',
    runId: extra?.runId ?? 'run-1',
    ...(extra?.parentRunId ? { parentRunId: extra.parentRunId } : {}),
    ...(extra?.turnId ? { turnId: extra.turnId } : {}),
    type,
    payload,
  } as PersistedEvent
}

describe('buildSideQuestionSnapshot & buildSideQuestionPrompt (M15-01)', () => {
  it('handles an empty session and uses fallbackModel', () => {
    const snap = buildSideQuestionSnapshot('s1', [], m1)
    expect(snap).toEqual({
      model: m1,
      runId: 's1',
      brief: '',
      compactionSummary: '',
      recentEntries: [],
    })
    const prompt = buildSideQuestionPrompt(snap, '  Where is auth?  ')
    expect(prompt).toContain('<session_snapshot>\n(empty session)\n</session_snapshot>')
    expect(prompt).toContain('Side question from user:\nWhere is auth?')
  })

  it('tracks model changes, brief, compaction, tool outputs/errors, skips child runs & rewound events, and strips images', () => {
    seq = 0
    const created = ev(EventTypes.SESSION_CREATED, {
      projectId: 'p1',
      projectPath: '/work',
      workspacePath: '/work',
      title: 'demo',
      model: m1,
    })
    const modelChanged = ev(EventTypes.SESSION_MODEL_CHANGED, { model: m2 })
    const brief = ev(EventTypes.SESSION_BRIEF_UPDATED, {
      content: '  Auth refactor in progress  ',
      editedBy: 'user',
    })
    const compact = ev(EventTypes.CONTEXT_COMPACTED, {
      coversTurns: ['t0', 't1'],
      summary: '  Migrated token parser  ',
      tokensBefore: 1000,
      tokensAfter: 200,
    })
    const rewoundUser = ev(EventTypes.MESSAGE_USER, {
      messageId: 'u-old',
      content: [{ type: 'text', text: 'SHOULD BE REWOUND' }],
    })
    const rewind = ev(EventTypes.CONVERSATION_REWOUND, {
      fromSeq: rewoundUser.seq,
      reason: 'delete',
    })
    const childMsg = ev(
      EventTypes.MESSAGE_ASSISTANT_COMPLETED,
      {
        messageId: 'a-child',
        content: [{ type: 'text', text: 'CHILD RUN NOISE' }],
        model: m2,
      },
      { runId: 'child-1', parentRunId: 'run-1' },
    )
    const userMsg = ev(EventTypes.MESSAGE_USER, {
      messageId: 'u1',
      content: [
        { type: 'image', blobRef: 'b1', mimeType: 'image/png' },
        { type: 'text', text: 'Fix login timeout' },
      ],
    })
    const emptyUser = ev(EventTypes.MESSAGE_USER, {
      messageId: 'u-empty',
      content: [{ type: 'text', text: '   ' }],
    })
    const tool1Req = ev(EventTypes.TOOL_REQUESTED, {
      toolCallId: 'tc-1',
      name: 'read_file',
      input: { path: 'src/auth.ts' },
    })
    const tool1Done = ev(EventTypes.TOOL_COMPLETED, {
      toolCallId: 'tc-1',
      output: [
        { type: 'image', blobRef: 'b2', mimeType: 'image/png' },
        { type: 'text', text: 'export function login() {}' },
      ],
      durationMs: 12,
    })
    const toolEmptyDone = ev(EventTypes.TOOL_COMPLETED, {
      toolCallId: 'tc-unknown',
      output: [{ type: 'text', text: '   ' }],
      durationMs: 1,
    })
    const toolFail = ev(EventTypes.TOOL_FAILED, {
      toolCallId: 'tc-missing-start',
      error: { code: 'ENOENT', params: { path: 'missing.ts' } },
    })
    const toolFailNoParams = ev(EventTypes.TOOL_FAILED, {
      toolCallId: 'tc-1',
      error: { code: 'EACCES' },
    })
    const assistantEmpty = ev(EventTypes.MESSAGE_ASSISTANT_COMPLETED, {
      messageId: 'a-empty',
      content: [{ type: 'text', text: '  ' }],
      model: m2,
    })
    const assistantMsg = ev(EventTypes.MESSAGE_ASSISTANT_COMPLETED, {
      messageId: 'a1',
      content: [{ type: 'text', text: 'Found login() in src/auth.ts.' }],
      model: m2,
    })
    const ignoredEvent = ev(EventTypes.SESSION_ARCHIVED, {})

    const snap = buildSideQuestionSnapshot('s1', [
      created,
      modelChanged,
      brief,
      compact,
      rewoundUser,
      rewind,
      childMsg,
      userMsg,
      emptyUser,
      tool1Req,
      tool1Done,
      toolEmptyDone,
      toolFail,
      toolFailNoParams,
      assistantEmpty,
      assistantMsg,
      ignoredEvent,
    ])

    expect(snap.model).toEqual(m2)
    expect(snap.brief).toBe('Auth refactor in progress')
    expect(snap.compactionSummary).toBe('Migrated token parser')
    expect(snap.recentEntries).toHaveLength(5)
    expect(snap.recentEntries.join('\n')).not.toContain('SHOULD BE REWOUND')
    expect(snap.recentEntries.join('\n')).not.toContain('CHILD RUN NOISE')
    expect(snap.recentEntries[0]).toContain('Fix login timeout')
    expect(snap.recentEntries[1]).toContain('Tool (read_file) result:')
    expect(snap.recentEntries[2]).toContain('Tool (tool) error [ENOENT]')
    expect(snap.recentEntries[3]).toBe('Tool (read_file) error [EACCES]')
    expect(snap.recentEntries[4]).toContain('Found login() in src/auth.ts.')

    const prompt = buildSideQuestionPrompt(snap, 'What file has login()?')
    expect(prompt).toContain('Session brief:\nAuth refactor in progress')
    expect(prompt).toContain('Earlier summary:\nMigrated token parser')
    expect(prompt).toContain('Recent activity:')
    expect(prompt).toContain('Side question from user:\nWhat file has login()?')
  })

  it('enforces the total character budget when there are many large entries', () => {
    seq = 0
    const events: PersistedEvent[] = [
      ev(EventTypes.SESSION_BRIEF_UPDATED, { content: 'B'.repeat(3_000), editedBy: 'user' }),
      ev(EventTypes.CONTEXT_COMPACTED, {
        coversTurns: ['t0', 't1'],
        summary: 'C'.repeat(3_000),
        tokensBefore: 5000,
        tokensAfter: 1000,
      }),
    ]
    for (let i = 0; i < 20; i += 1) {
      events.push(
        ev(EventTypes.MESSAGE_USER, {
          messageId: `u-${i}`,
          content: [{ type: 'text', text: `Msg-${i}-${'X'.repeat(2_000)}` }],
        }),
      )
    }
    const snap = buildSideQuestionSnapshot('s1', events, m1)
    const prompt = buildSideQuestionPrompt(snap, 'Summarize')
    expect(snap.recentEntries.length).toBeGreaterThan(0)
    expect(snap.recentEntries.length).toBeLessThan(16)
    expect(snap.recentEntries.at(-1)).toContain('Msg-19-')
    expect(prompt.length).toBeLessThanOrEqual(SIDE_QUESTION_SNAPSHOT_MAX_CHARS + 500)

    // Also cover a single entry larger than remaining budget & events without runId
    const customHuge: PersistedEvent = {
      ...ev(EventTypes.MESSAGE_USER, {
        messageId: 'u-huge',
        content: [{ type: 'text', text: 'Z'.repeat(20_000) }],
      }),
      runId: '',
    }
    const singleHuge = buildSideQuestionSnapshot('s-no-run', [
      ev(EventTypes.SESSION_BRIEF_UPDATED, { content: 'B'.repeat(3_000), editedBy: 'user' }),
      ev(EventTypes.CONTEXT_COMPACTED, {
        coversTurns: ['t0', 't1'],
        summary: 'C'.repeat(3_000),
      }),
      customHuge,
    ])
    expect(singleHuge.recentEntries).toHaveLength(1)
  })
})
