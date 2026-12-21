import { describe, expect, it } from 'vitest'
import type { TFunction } from '@cairn/i18n'
import { hookEntryDetail, hookEventLabel } from './hooks-settings-model.js'

const t = ((key: string, params?: Record<string, unknown>) =>
  params === undefined ? key : `${key}:${JSON.stringify(params)}`) as TFunction<'settings'>

describe('hooks-settings-model', () => {
  it('labels hook events and entry details', () => {
    expect(hookEventLabel('beforeToolCall', t)).toBe('hooks.event.beforeToolCall')
    expect(hookEventLabel('stop', t)).toBe('hooks.event.stop')
    expect(hookEventLabel('sessionStart', t)).toBe('hooks.event.sessionStart')
    expect(hookEventLabel(undefined, t)).toBe('')
    expect(
      hookEntryDetail(
        {
          hookId: 'global:1',
          source: 'global',
          index: 1,
          state: 'active',
          event: 'beforeToolCall',
          command: 'pnpm lint',
          matcher: 'run_command',
          timeoutMs: 5000,
          fingerprint: 'abc',
        },
        t,
      ),
    ).toContain('hooks.entry.matcher:')
    expect(
      hookEntryDetail(
        {
          hookId: 'global:2',
          source: 'global',
          index: 2,
          state: 'active',
          event: 'afterToolCall',
          command: 'pnpm format',
          fingerprint: 'def',
        },
        t,
      ),
    ).toContain('hooks.entry.matcherAny')
    expect(
      hookEntryDetail(
        {
          hookId: 'global:3',
          source: 'global',
          index: 3,
          state: 'active',
          event: 'beforeToolCall',
          command: 'deny.js',
          allowUnattended: true,
          fingerprint: 'g',
        },
        t,
      ),
    ).toContain('hooks.entry.allowUnattended')
    expect(
      hookEntryDetail(
        {
          hookId: 'global:4',
          source: 'global',
          index: 4,
          state: 'active',
          event: 'beforeTurn',
          command: 'start',
          fingerprint: 'h',
        },
        t,
      ),
    ).not.toContain('hooks.entry.noUnattended')
  })
})
