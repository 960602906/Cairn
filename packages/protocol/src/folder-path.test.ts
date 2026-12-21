import {
  folderNameOf,
  isFolderVirtualPath,
  parseFolderVirtualPath,
  toFolderVirtualPath,
} from './folder-path.js'
import { describe, expect, it } from 'vitest'

describe('folder virtual paths', () => {
  it('round-trips a folder root and relative path', () => {
    const virtual = toFolderVirtualPath('/work/extra', 'src/a.ts')
    expect(isFolderVirtualPath(virtual)).toBe(true)
    expect(parseFolderVirtualPath(virtual)).toEqual({
      root: '/work/extra',
      relative: 'src/a.ts',
    })
    expect(folderNameOf(virtual)).toBe('extra')
    expect(toFolderVirtualPath('/work/extra', '.')).toBe(toFolderVirtualPath('/work/extra'))
  })

  it('rejects malformed, empty and escaping paths', () => {
    expect(parseFolderVirtualPath('src/a.ts')).toBeUndefined()
    expect(parseFolderVirtualPath('@folder/')).toBeUndefined()
    expect(parseFolderVirtualPath('@folder/%E0%A4%A/a.ts')).toBeUndefined()
    expect(parseFolderVirtualPath('@folder/%2Fwork/../secret')).toBeUndefined()
    expect(parseFolderVirtualPath('@folder/%00/x')).toBeUndefined()
    expect(folderNameOf('src/a.ts')).toBeUndefined()
    expect(folderNameOf('@folder/%2F')).toBe('/')
  })
})
