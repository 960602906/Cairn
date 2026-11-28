import { describe, expect, it } from 'vitest'
import { checkFile } from './check-v8-ignore.mjs'

const file = 'fake.ts'

describe('checkFile', () => {
  it('accepts directives with a same-line reason and balanced pairs', () => {
    expect(
      checkFile(
        file,
        [
          '/* v8 ignore next -- 防御分支 */',
          '/* v8 ignore next 3 -- 闭合联合已全覆盖 */',
          '/* v8 ignore start -- 平台分支 */',
          '/* v8 ignore stop */',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('requires every next/start directive to carry a reason', () => {
    expect(checkFile(file, '/* v8 ignore next */')).toEqual([
      'fake.ts:1: v8 ignore next 缺少同一行的「-- 理由」',
    ])
    expect(checkFile(file, '/* v8 ignore start */')).toEqual([
      'fake.ts:1: v8 ignore start 缺少同一行的「-- 理由」',
      'fake.ts: v8 ignore start 没有配对的 stop',
    ])
  })

  it('accepts next with a count as long as the reason follows', () => {
    expect(checkFile(file, '/* v8 ignore next 2 -- 注释 */')).toEqual([])
    expect(checkFile(file, '/* v8 ignore next 2 */')).toEqual([
      'fake.ts:1: v8 ignore next 2 缺少同一行的「-- 理由」',
    ])
  })

  it('requires start and stop to be balanced', () => {
    expect(checkFile(file, '/* v8 ignore start -- 开 */')).toEqual([
      'fake.ts: v8 ignore start 没有配对的 stop',
    ])
    expect(checkFile(file, '/* v8 ignore stop */')).toEqual([
      'fake.ts:1: v8 ignore stop 出现在配对 start 之前',
    ])
  })
})
