import { describe, expect, it, vi } from 'vitest'
import type { ModelRef } from '@cairn/protocol'
import {
  createConfiguredSession,
  type CreateConfiguredSessionInput,
} from './new-session-actions.js'

const model: ModelRef = { providerId: 'p', modelId: 'm' }
const other: ModelRef = { providerId: 'p', modelId: 'other' }

const base = (patch: Partial<CreateConfiguredSessionInput> = {}): CreateConfiguredSessionInput => ({
  path: '/work',
  title: 'T',
  worktree: false,
  model,
  defaultModel: model,
  selectedTeamId: undefined,
  selectedAgent: undefined,
  createSession: vi.fn(async () => 's1'),
  setSessionModel: vi.fn(async () => true),
  setSessionTeam: vi.fn(async () => true),
  setSessionAgent: vi.fn(async () => true),
  sameModel: (a: ModelRef, b: ModelRef | undefined) =>
    a.providerId === b?.providerId && a.modelId === b.modelId,
  ...patch,
})

describe('createConfiguredSession', () => {
  it('returns undefined without applying configuration when creation fails', async () => {
    const input = base()
    vi.mocked(input.createSession).mockResolvedValueOnce(undefined)
    expect(await createConfiguredSession(input)).toBeUndefined()
    expect(input.createSession).toHaveBeenCalledWith('/work', 'T', undefined)
    expect(input.setSessionModel).not.toHaveBeenCalled()
  })

  it('switches the model, team and non-default agent in order', async () => {
    const input = base({
      model: other,
      worktree: true,
      selectedTeamId: 'team-1',
      selectedAgent: { agentId: 'user.reviewer', version: 3 },
    })
    expect(await createConfiguredSession(input)).toBe('s1')
    expect(input.createSession).toHaveBeenCalledWith('/work', 'T', { worktree: true })
    expect(input.setSessionModel).toHaveBeenCalledWith('s1', other)
    expect(input.setSessionTeam).toHaveBeenCalledWith('s1', 'team-1')
    expect(input.setSessionAgent).not.toHaveBeenCalled()
  })

  it('applies a selected non-default agent when no team is chosen', async () => {
    const input = base({ selectedAgent: { agentId: 'user.reviewer', version: 3 } })
    await createConfiguredSession(input)
    expect(input.setSessionAgent).toHaveBeenCalledWith('s1', {
      id: 'user.reviewer',
      version: 3,
    })
    const builtin = base({ selectedAgent: { agentId: 'builtin.coder', version: 1 } })
    await createConfiguredSession(builtin)
    expect(builtin.setSessionAgent).not.toHaveBeenCalled()
  })
})
