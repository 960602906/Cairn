import { describe, expect, it } from 'vitest'
import { MainForRenderer } from './contracts/renderer-main.js'
import {
  TERMINAL_DIMENSION_MAX,
  TERMINAL_DIMENSION_MIN,
  TERMINAL_SNAPSHOT_MAX,
  TERMINAL_WRITE_MAX,
  TerminalDataEvent,
  TerminalOpenInput,
  TerminalOpenResult,
  TerminalWriteInput,
} from './embedded-terminal.js'

describe('embedded terminal contracts (ADR-0063)', () => {
  it('bounds terminal dimensions and write size', () => {
    const open = { sessionId: 's1', cols: 80, rows: 24 }
    expect(TerminalOpenInput.parse(open)).toEqual(open)
    expect(TerminalOpenInput.safeParse({ ...open, cols: TERMINAL_DIMENSION_MIN - 1 }).success).toBe(
      false,
    )
    expect(TerminalOpenInput.safeParse({ ...open, rows: TERMINAL_DIMENSION_MAX + 1 }).success).toBe(
      false,
    )

    expect(TerminalWriteInput.parse({ terminalId: 't1', data: 'x' })).toEqual({
      terminalId: 't1',
      data: 'x',
    })
    expect(
      TerminalWriteInput.safeParse({
        terminalId: 't1',
        data: 'x'.repeat(TERMINAL_WRITE_MAX + 1),
      }).success,
    ).toBe(false)
  })

  it('bounds the reattach snapshot and data events', () => {
    const result = {
      terminalId: 't1',
      shell: '/bin/zsh',
      cwd: '/work',
      reattached: true,
      snapshot: '',
    }
    expect(TerminalOpenResult.parse(result)).toEqual(result)
    expect(
      TerminalOpenResult.safeParse({
        ...result,
        snapshot: 'x'.repeat(TERMINAL_SNAPSHOT_MAX + 1),
      }).success,
    ).toBe(false)
    expect(
      TerminalDataEvent.safeParse({
        terminalId: 't1',
        data: 'x'.repeat(TERMINAL_WRITE_MAX + 1),
      }).success,
    ).toBe(false)
  })

  it('registers requests and events on the renderer-main side', () => {
    expect(MainForRenderer.requests['terminal.info'].params.parse({})).toEqual({})
    expect(
      MainForRenderer.requests['terminal.open'].params.parse({
        sessionId: 's1',
        cols: 80,
        rows: 24,
      }),
    ).toEqual({ sessionId: 's1', cols: 80, rows: 24 })
    expect(MainForRenderer.events['terminal.data'].parse({ terminalId: 't1', data: 'hi' })).toEqual(
      { terminalId: 't1', data: 'hi' },
    )
    expect(
      MainForRenderer.events['terminal.exit'].parse({ terminalId: 't1', exitCode: 0 }),
    ).toEqual({ terminalId: 't1', exitCode: 0 })
  })
})
