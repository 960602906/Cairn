import { describe, expect, it } from 'vitest'
import type { AvailableComposerCommand, ComposerPromptReferences } from '../composer-shared.js'
import { completeSlashCommand, slashSend } from './prepare-slash-command.js'

const command = (
  source: 'project' | 'global',
  mode?: 'normal' | 'plan',
): AvailableComposerCommand => ({
  id: `slash:${source}:review`,
  name: 'review',
  description: 'Review',
  args: 'text',
  kind: 'command',
  source,
  ...(mode === undefined ? {} : { mode }),
})

const references: ComposerPromptReferences = { agents: [], agentNames: [] }

describe('completeSlashCommand', () => {
  it('completes skills from Enter or menu and custom commands only from the menu', () => {
    expect(completeSlashCommand({ kind: 'skill', source: 'skill' }, false)).toBe(true)
    expect(completeSlashCommand({ kind: 'command', source: 'project' }, true)).toBe(true)
    expect(completeSlashCommand({ kind: 'command', source: 'global' }, true)).toBe(true)
    expect(completeSlashCommand({ kind: 'command', source: 'project' }, false)).toBe(false)
    expect(completeSlashCommand({ kind: 'command', source: 'builtin' }, true)).toBe(false)
  })
})

describe('slashSend', () => {
  it('uses the declared idle mode and forwards the raw command reference', () => {
    const prepared = slashSend(command('project', 'plan'), 'src/a.ts', false, false, references, [])
    expect(prepared).toEqual({
      mode: 'plan',
      references: {
        ...references,
        attachments: [],
        commands: [{ name: 'review', args: 'src/a.ts' }],
      },
    })
  })

  it('ignores a declared mode while a turn is active and reports it', () => {
    const prepared = slashSend(command('global', 'normal'), '', true, true, references, [])
    expect(prepared.mode).toBe('plan')
    expect(prepared.notice).toBe('composer.command.modeIgnored')
    expect(prepared.references.commands).toEqual([{ name: 'review', args: '' }])
  })

  it('falls back to the current plan toggle when no mode is declared', () => {
    const prepared = slashSend(command('project'), 'now', false, true, references, [])
    expect(prepared.mode).toBe('plan')
    expect(prepared.notice).toBeUndefined()
  })

  it('falls back to normal when no mode is declared and plan mode is off', () => {
    const prepared = slashSend(command('global'), '', false, false, references, [])
    expect(prepared.mode).toBe('normal')
    expect(prepared.notice).toBeUndefined()
  })
})
