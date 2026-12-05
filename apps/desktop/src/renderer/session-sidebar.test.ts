import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@cairn/protocol'
import { isSidebarSession, pickProjectSession } from './session-sidebar.js'

const summary = (
  patch: Partial<SessionSummary> & Pick<SessionSummary, 'sessionId'>,
): SessionSummary => ({
  title: 't',
  projectPath: '/work/demo',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
  ...patch,
})

describe('session-sidebar', () => {
  it('hides auto-fix sessions from the sidebar list', () => {
    expect(isSidebarSession(summary({ sessionId: 's1', kind: 'auto-fix' }))).toBe(false)
    expect(isSidebarSession(summary({ sessionId: 's2', kind: 'scheduled' }))).toBe(true)
    expect(isSidebarSession(summary({ sessionId: 's3' }))).toBe(true)
  })

  it('picks a normal session in the project for hosting the auto-fix panel', () => {
    const sessions = [
      summary({ sessionId: 'fix', kind: 'auto-fix' }),
      summary({ sessionId: 'host', kind: 'normal' }),
      summary({ sessionId: 'other', projectPath: '/else', kind: 'normal' }),
    ]
    expect(pickProjectSession(sessions, '/work/demo')).toBe('host')
    expect(pickProjectSession(sessions, '/work/demo', { excludeSessionId: 'host' })).toBeUndefined()
    expect(
      pickProjectSession(
        [summary({ sessionId: 'archived', status: 'archived', kind: 'normal' })],
        '/work/demo',
      ),
    ).toBeUndefined()
  })
})
