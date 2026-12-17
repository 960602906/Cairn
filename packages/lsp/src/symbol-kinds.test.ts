import { describe, expect, it } from 'vitest'
import { symbolKindBonus } from './symbol-kinds.js'

describe('symbolKindBonus', () => {
  it('prefers functions and structs over type parameters', () => {
    expect(symbolKindBonus(12)).toBeGreaterThan(symbolKindBonus(26))
    expect(symbolKindBonus(23)).toBeGreaterThan(symbolKindBonus(11))
    expect(symbolKindBonus(6)).toBe(45)
    expect(symbolKindBonus(9)).toBe(45)
    expect(symbolKindBonus(5)).toBe(15)
    expect(symbolKindBonus(10)).toBe(10)
    expect(symbolKindBonus(13)).toBe(0)
    expect(symbolKindBonus(999)).toBe(5)
  })
})
