import { describe, expect, it } from 'vitest'
import { lastSegment } from './paths.js'

describe('lastSegment', () => {
  it('returns the last segment for POSIX and Windows separators', () => {
    expect(lastSegment('src/components/App.tsx')).toBe('App.tsx')
    expect(lastSegment('C:\\work\\demo\\main.ts')).toBe('main.ts')
  })

  it('returns the original path when no segment remains', () => {
    expect(lastSegment('///')).toBe('///')
    expect(lastSegment('')).toBe('')
  })
})
