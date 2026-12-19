import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@cairn/protocol'
import { isSidebarSession } from './session-sidebar.js'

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
})
