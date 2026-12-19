import { describe, expect, it } from 'vitest'
import { macSigningMain } from './mac-signing.mjs'

describe('mac-signing CLI', () => {
  it('exposes the verification entry point', () => {
    expect(typeof macSigningMain).toBe('function')
  })
})
