import { describe, expect, it } from 'vitest'
import { IconRef, IconUrl } from './providers.js'

describe('providers icon schemas', () => {
  it('validates IconUrl and IconRef across https, data URLs, relative paths, and invalid values', () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgo='
    expect(IconUrl.safeParse('https://example.com/icon.png').success).toBe(true)
    expect(IconUrl.safeParse(dataUrl).success).toBe(true)
    expect(IconUrl.safeParse('http://insecure.example.com/icon.png').success).toBe(false)
    expect(IconUrl.safeParse('icons/acme.svg').success).toBe(false)

    expect(IconRef.safeParse('https://example.com/icon.png').success).toBe(true)
    expect(IconRef.safeParse(dataUrl).success).toBe(true)
    expect(IconRef.safeParse('icons/acme.svg').success).toBe(true)
    expect(IconRef.safeParse('/absolute/path.svg').success).toBe(false)
    expect(IconRef.safeParse('../escape.svg').success).toBe(false)
  })
})
