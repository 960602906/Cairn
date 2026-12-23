import { describe, expect, it } from 'vitest'
import type { BackgroundCommand } from '@cairn/protocol'
import { groupCommands, RECENT_COMMAND_LIMIT, RECENT_COMMAND_WINDOW_MS } from './activity-data.js'

const base: BackgroundCommand = {
  commandId: 'cmd',
  sessionId: 's1',
  runId: 'r1',
  command: 'npm test',
  cwd: '/work/demo',
  startedAt: 1_000,
  status: 'exited',
}

describe('groupCommands', () => {
  it('splits running commands (including stopping) from finished ones and sorts them', () => {
    const groups = groupCommands(
      [
        { ...base, commandId: 'old', status: 'exited', startedAt: 100, endedAt: 200 },
        { ...base, commandId: 'new', status: 'exited', startedAt: 300, endedAt: 400 },
        { ...base, commandId: 'run-b', status: 'running', startedAt: 500 },
        { ...base, commandId: 'run-a', status: 'stopping', startedAt: 200 },
      ],
      1_000,
    )
    expect(groups.running.map((command) => command.commandId)).toEqual(['run-a', 'run-b'])
    expect(groups.finished.map((command) => command.commandId)).toEqual(['new', 'old'])
  })

  it('falls back to startedAt when a finished command has no endedAt', () => {
    const groups = groupCommands(
      [
        { ...base, commandId: 'a', status: 'exited', startedAt: 100 },
        { ...base, commandId: 'b', status: 'exited', startedAt: 300 },
      ],
      1_000,
    )
    expect(groups.finished.map((command) => command.commandId)).toEqual(['b', 'a'])
  })

  it('keeps at most five recent finished commands within the 24 hour window', () => {
    const now = 100 * 3_600_000
    const commands: BackgroundCommand[] = Array.from({ length: 8 }, (_, index) => ({
      ...base,
      commandId: `recent-${index}`,
      status: 'exited',
      startedAt: now - index * 60_000 - 10_000,
      endedAt: now - index * 60_000,
    }))
    commands.push(
      {
        ...base,
        commandId: 'old',
        status: 'exited',
        startedAt: now - RECENT_COMMAND_WINDOW_MS - 120_000,
        endedAt: now - RECENT_COMMAND_WINDOW_MS - 60_000,
      },
      { ...base, commandId: 'running', status: 'running', startedAt: now - 60_000 },
    )

    const groups = groupCommands(commands, now)
    expect(groups.running.map((command) => command.commandId)).toEqual(['running'])
    expect(groups.recentFinished).toHaveLength(RECENT_COMMAND_LIMIT)
    expect(groups.recentFinished.map((command) => command.commandId)).toEqual([
      'recent-0',
      'recent-1',
      'recent-2',
      'recent-3',
      'recent-4',
    ])
    expect(groups.finished.at(-1)?.commandId).toBe('old')
  })

  it('returns empty groups for no commands', () => {
    expect(groupCommands([], 1_000)).toEqual({ running: [], finished: [], recentFinished: [] })
  })
})
