import { describe, expect, it } from 'vitest'
import { createSessionFileState, fileContentFingerprint } from './session-file-state.js'

describe('SessionFileState 分段读取覆盖', () => {
  it('同一内容指纹下连续或重叠的行范围覆盖整个文件后记为完整读取', () => {
    const state = createSessionFileState()
    const file = Buffer.from('a\nb\nc\nd\n')
    state.recordRange('/tmp/file.txt', file, 1, 2, 4)
    expect(state.get('/tmp/file.txt')).toBeUndefined()
    state.recordRange('/tmp/file.txt', file, 2, 2, 4)
    expect(state.get('/tmp/file.txt')).toBeUndefined()
    state.recordRange('/tmp/file.txt', file, 4, 4, 4)
    expect(state.get('/tmp/file.txt')).toBeUndefined()
    state.recordRange('/tmp/file.txt', file, 3, 3, 4)
    expect(state.get('/tmp/file.txt')).toBe(fileContentFingerprint(file))
  })

  it('内容或总行数变化时丢弃之前的读取范围', () => {
    const state = createSessionFileState()
    const before = Buffer.from('a\nb\nc\nd\n')
    const after = Buffer.from('a\nB\nc\nd\n')
    state.recordRange('/tmp/changed.txt', before, 1, 3, 4)
    state.recordRange('/tmp/changed.txt', after, 4, 4, 4)
    expect(state.get('/tmp/changed.txt')).toBeUndefined()
    state.recordRange('/tmp/changed.txt', after, 1, 3, 4)
    expect(state.get('/tmp/changed.txt')).toBe(fileContentFingerprint(after))

    state.recordRange('/tmp/resized.txt', before, 1, 2, 4)
    state.recordRange('/tmp/resized.txt', before, 3, 3, 3)
    expect(state.get('/tmp/resized.txt')).toBeUndefined()
  })

  it('完整记录后再写入新内容会清掉旧的读取范围', () => {
    const state = createSessionFileState()
    const before = Buffer.from('a\nb\n')
    const after = Buffer.from('a\nb\nc\n')
    state.recordRange('/tmp/written.txt', before, 1, 1, 2)
    state.record('/tmp/written.txt', after)
    expect(state.get('/tmp/written.txt')).toBe(fileContentFingerprint(after))
    state.recordRange('/tmp/written.txt', after, 2, 3, 3)
    expect(state.get('/tmp/written.txt')).toBe(fileContentFingerprint(after))
  })
})
