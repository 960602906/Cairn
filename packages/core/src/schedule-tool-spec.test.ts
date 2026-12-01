import { describe, expect, it } from 'vitest'
import { ToolError } from './tools.js'
import { parseScheduleToolSpec } from './schedule-tool-spec.js'

describe('parseScheduleToolSpec', () => {
  it('accepts cron with kind and expression', () => {
    expect(
      parseScheduleToolSpec({ kind: 'cron', expression: '0 9 * * 1-5' }, 'schedule_create'),
    ).toEqual({
      kind: 'cron',
      expression: '0 9 * * 1-5',
    })
  })

  it('accepts cron with extra unknown keys', () => {
    expect(
      parseScheduleToolSpec(
        { kind: 'cron', expression: '0 9 * * *', cron: 'legacy', foo: 1 },
        'schedule_create',
      ),
    ).toEqual({ kind: 'cron', expression: '0 9 * * *' })
  })

  it('rejects expression without kind', () => {
    expect(() => parseScheduleToolSpec({ expression: '0 9 * * *' }, 'schedule_create')).toThrow(
      /kind/i,
    )
  })

  it('rejects bare cron field without kind', () => {
    expect(() => parseScheduleToolSpec({ cron: '0 9 * * 1-5' }, 'schedule_create')).toThrow(
      ToolError,
    )
    try {
      parseScheduleToolSpec({ cron: '0 9 * * 1-5' }, 'schedule_create')
    } catch (error) {
      expect(error).toMatchObject({ message: expect.stringMatching(/kind/i) })
    }
  })

  it('rejects missing expression for cron', () => {
    expect(() => parseScheduleToolSpec({ kind: 'cron' }, 'schedule_create')).toThrow(/expression/i)
  })

  it('accepts once with at', () => {
    expect(
      parseScheduleToolSpec({ kind: 'once', at: 1_735_689_600_000 }, 'schedule_create'),
    ).toEqual({
      kind: 'once',
      at: 1_735_689_600_000,
    })
  })

  it('rejects invalid once at', () => {
    expect(() => parseScheduleToolSpec({ kind: 'once', at: 0 }, 'schedule_create')).toThrow(/once/i)
    expect(() => parseScheduleToolSpec({ kind: 'once', at: 1.5 }, 'schedule_create')).toThrow(
      /once/i,
    )
  })

  it('rejects non-object and unknown kind', () => {
    expect(() => parseScheduleToolSpec(null, 'schedule_create')).toThrow(ToolError)
    expect(() => parseScheduleToolSpec({}, 'schedule_create')).toThrow(/kind/i)
    expect(() => parseScheduleToolSpec({ kind: 'weekly' }, 'schedule_create')).toThrow(/kind/i)
    expect(() =>
      parseScheduleToolSpec({ kind: 'cron', expression: '   ' }, 'schedule_create'),
    ).toThrow(/expression/i)
    expect(() =>
      parseScheduleToolSpec({ kind: 'cron', expression: 42 }, 'schedule_create'),
    ).toThrow(/expression/i)
    expect(() => parseScheduleToolSpec({ kind: 'once', at: '1' }, 'schedule_create')).toThrow(
      /once/i,
    )
  })
})
