import { describe, expect, it } from 'vitest'
import type { AvailableComposerCommand, ComposerPromptReferences } from '../composer-shared.js'
import { prepareSlashCommandSend } from './prepare-slash-command.js'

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

describe('prepareSlashCommandSend', () => {
  it('uses the declared idle mode and forwards the raw command reference', () => {
    const prepared = prepareSlashCommandSend({
      command: command('project', 'plan'),
      args: 'src/a.ts',
      active: false,
      planMode: false,
      references,
      attachments: [],
    })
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
    const prepared = prepareSlashCommandSend({
      command: command('global', 'normal'),
      args: '',
      active: true,
      planMode: true,
      references,
      attachments: [],
    })
    expect(prepared.mode).toBe('plan')
    expect(prepared.notice).toBe('composer.command.modeIgnored')
    expect(prepared.references.commands).toEqual([{ name: 'review', args: '' }])
  })

  it('falls back to the current plan toggle when no mode is declared', () => {
    const prepared = prepareSlashCommandSend({
      command: command('project'),
      args: 'now',
      active: false,
      planMode: true,
      references,
      attachments: [],
    })
    expect(prepared.mode).toBe('plan')
    expect(prepared.notice).toBeUndefined()
  })

  it('falls back to normal when no mode is declared and plan mode is off', () => {
    const prepared = prepareSlashCommandSend({
      command: command('global'),
      args: '',
      active: false,
      planMode: false,
      references,
      attachments: [],
    })
    expect(prepared.mode).toBe('normal')
    expect(prepared.notice).toBeUndefined()
  })
})
