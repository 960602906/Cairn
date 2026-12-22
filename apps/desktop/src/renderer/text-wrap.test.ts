import { describe, expect, it } from 'vitest'
import { breakLongUnbrokenClass, preWrapBreakClass } from './text-wrap.js'
import { linkClass } from './link-styles.js'

describe('text wrap tokens', () => {
  it('breaks long unbroken strings in prose', () => {
    expect(breakLongUnbrokenClass).toContain('break-words')
    expect(breakLongUnbrokenClass).toContain('[overflow-wrap:anywhere]')
  })

  it('combines pre-wrap with long-string breaking', () => {
    expect(preWrapBreakClass).toContain('whitespace-pre-wrap')
    expect(preWrapBreakClass).toContain(breakLongUnbrokenClass)
  })

  it('applies the same breaking rules to shared link styling', () => {
    expect(linkClass).toContain('[overflow-wrap:anywhere]')
  })
})
