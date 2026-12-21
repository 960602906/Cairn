import { toFolderVirtualPath } from '@cairn/protocol'
import { describe, expect, it } from 'vitest'
import { mentionDisplayPath } from './mention-display.js'

describe('mentionDisplayPath', () => {
  it('shows folder files as folder/relative and keeps normal paths', () => {
    expect(mentionDisplayPath('src/a.ts')).toBe('src/a.ts')
    expect(mentionDisplayPath(toFolderVirtualPath('/work/extra'))).toBe('extra')
    expect(mentionDisplayPath(toFolderVirtualPath('/work/extra', 'src/a.ts'))).toBe(
      'extra/src/a.ts',
    )
  })
})
