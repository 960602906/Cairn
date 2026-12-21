import { describe, expect, it } from 'vitest'
import {
  addHookToDocument,
  deleteHookFromDocument,
  formatHookId,
  hookConfigsFromDocument,
  parseHookFileDocument,
  parseHookId,
  serializeHookFileDocument,
  setHookEnabledInDocument,
  updateHookInDocument,
} from './hook-config-file.js'

describe('hook-config-file', () => {
  it('formats and parses stable hook ids', () => {
    expect(formatHookId('project', 3)).toBe('project:3')
    expect(parseHookId('global:2')).toEqual({ scope: 'global', index: 2 })
    expect(parseHookId(' project:1 ')).toEqual({ scope: 'project', index: 1 })
    expect(parseHookId('invalid')).toBeUndefined()
    expect(parseHookId('global:0')).toBeUndefined()
    expect(parseHookId('global:x')).toBeUndefined()
  })
  it('rejects non-array JSON documents', () => {
    expect(parseHookFileDocument(JSON.stringify({ notHooks: true }))).toMatchObject({
      shape: 'object',
      entries: [],
    })
    expect(parseHookFileDocument('{')).toBeUndefined()
  })

  it('labels invalid events and empty documents', () => {
    const doc = parseHookFileDocument(
      JSON.stringify([{ event: 'not-real', command: 'echo' }, { event: 'beforeToolCall' }]),
    )!
    expect(doc.entries[0]?.kind).toBe('skipped')
    if (doc.entries[0]?.kind === 'skipped') {
      expect(doc.entries[0].reason).toContain('invalid event')
    }
    expect(parseHookFileDocument('')).toEqual({ shape: 'array', entries: [] })
  })

  it('parses arrays and objects while preserving invalid entries', () => {
    const doc = parseHookFileDocument(
      JSON.stringify({
        hooks: [
          { event: 'afterToolCall', command: 'pnpm lint', matcher: 'write_file' },
          { event: 'beforeToolCall' },
        ],
      }),
    )
    expect(doc?.entries).toHaveLength(2)
    expect(doc?.entries[0]?.kind).toBe('valid')
    expect(doc?.entries[1]?.kind).toBe('skipped')
    expect(hookConfigsFromDocument(doc!)).toEqual([
      { event: 'afterToolCall', command: 'pnpm lint', matcher: 'write_file' },
    ])
  })

  it('serializes object-shaped hooks files with extra top-level keys', () => {
    const doc = parseHookFileDocument(
      JSON.stringify({ version: 1, hooks: [{ event: 'afterTurn', command: 'echo end' }] }),
    )!
    expect(doc.shape).toBe('object')
    expect(serializeHookFileDocument(doc)).toContain('"version": 1')
  })

  it('rejects enable/update on skipped entries and invalid patches', () => {
    const skippedDoc = parseHookFileDocument(JSON.stringify([{ event: 'beforeTurn' }]))!
    expect(setHookEnabledInDocument(skippedDoc, 1, false)).toBeUndefined()
    const validDoc = parseHookFileDocument(
      JSON.stringify([{ event: 'beforeTurn', command: 'echo start' }]),
    )!
    expect(updateHookInDocument(validDoc, 1, { command: '' })).toBeUndefined()
  })

  it('toggles enabled, updates fields, adds and deletes while preserving shape', () => {
    const original = parseHookFileDocument(
      JSON.stringify([{ event: 'beforeTurn', command: 'echo start' }, { bad: true }]),
    )!
    const disabled = setHookEnabledInDocument(original, 1, false)!
    expect(disabled.entries[0]?.kind).toBe('valid')
    expect(disabled.entries[0]?.kind === 'valid' && disabled.entries[0].config.enabled).toBe(false)
    expect(disabled.entries[1]?.kind).toBe('skipped')

    const updated = updateHookInDocument(disabled, 1, { command: 'echo begin' })!
    const added = addHookToDocument(updated, {
      event: 'afterTurn',
      command: 'node notify.js',
    })
    const removed = deleteHookFromDocument(added, 3)!
    expect(removed.entries).toHaveLength(2)
    const text = serializeHookFileDocument(removed)
    expect(JSON.parse(text.trim())).toEqual([
      { event: 'beforeTurn', command: 'echo begin', enabled: false },
      { bad: true },
    ])
    expect(updateHookInDocument(removed, 99, { command: 'missing' })).toBeUndefined()
    expect(deleteHookFromDocument(removed, 99)).toBeUndefined()
  })
})
