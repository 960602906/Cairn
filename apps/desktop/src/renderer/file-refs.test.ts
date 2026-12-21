import { describe, expect, it } from 'vitest'
import { fileRefCandidates, parseLocalFileHref } from './file-refs.js'

describe('parseLocalFileHref', () => {
  it('recognises relative, absolute and Windows file paths', () => {
    expect(parseLocalFileHref('src/a.ts')).toEqual({ path: 'src/a.ts' })
    expect(parseLocalFileHref('./src/a.ts')).toEqual({ path: 'src/a.ts' })
    expect(parseLocalFileHref('.\\src\\a.ts')).toEqual({ path: 'src/a.ts' })
    expect(parseLocalFileHref('/Users/me/repo/shot.png')).toEqual({
      path: '/Users/me/repo/shot.png',
    })
    expect(parseLocalFileHref('C:\\work\\shot.png')).toEqual({ path: 'C:/work/shot.png' })
    expect(parseLocalFileHref('.cache/model-picker-shots/partial.png')).toEqual({
      path: '.cache/model-picker-shots/partial.png',
    })
  })

  it('strips file://, query strings and fragments, keeping line numbers', () => {
    expect(parseLocalFileHref('file:///Users/me/repo/shot.png')).toEqual({
      path: '/Users/me/repo/shot.png',
    })
    expect(parseLocalFileHref('file://localhost/Users/me/repo/shot.png')).toEqual({
      path: '/Users/me/repo/shot.png',
    })
    expect(parseLocalFileHref('file://C:/work/shot.png')).toEqual({ path: 'C:/work/shot.png' })
    expect(parseLocalFileHref('file:///C:/work/shot.png')).toEqual({ path: 'C:/work/shot.png' })
    expect(parseLocalFileHref('src/a.ts?raw=1')).toEqual({ path: 'src/a.ts' })
    expect(parseLocalFileHref('src/a.ts#section')).toEqual({ path: 'src/a.ts' })
    expect(parseLocalFileHref('src/a.ts:12-30')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseLocalFileHref('src/a.ts#L12')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseLocalFileHref('src/a.ts#l12-L30')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseLocalFileHref('src/a.ts?raw=1#L7')).toEqual({ path: 'src/a.ts', line: 7 })
    expect(parseLocalFileHref('Dockerfile#L3')).toEqual({ path: 'Dockerfile', line: 3 })
    expect(parseLocalFileHref('src/a.ts:5#L9')).toEqual({ path: 'src/a.ts', line: 5 })
  })

  it('decodes percent-encoded paths and tolerates malformed percent escapes', () => {
    expect(parseLocalFileHref('src/a%2Ets')).toEqual({ path: 'src/a.ts' })
    expect(parseLocalFileHref('.cache/model%2Dpicker%2Fshot.png')).toEqual({
      path: '.cache/model-picker/shot.png',
    })
    expect(parseLocalFileHref('src/100%.png')).toEqual({ path: 'src/100%.png' })
  })

  it('rejects external protocols, anchors, empty and unsafe paths', () => {
    expect(parseLocalFileHref(undefined)).toBeUndefined()
    expect(parseLocalFileHref('')).toBeUndefined()
    expect(parseLocalFileHref('   ')).toBeUndefined()
    expect(parseLocalFileHref('#L12')).toBeUndefined()
    expect(parseLocalFileHref('#cairn-file=src%2Fa.ts')).toBeUndefined()
    expect(parseLocalFileHref('https://example.com/a.png')).toBeUndefined()
    expect(parseLocalFileHref('http://example.com/a.png')).toBeUndefined()
    expect(parseLocalFileHref('mailto:someone@example.com')).toBeUndefined()
    expect(parseLocalFileHref('javascript:alert(1)')).toBeUndefined()
    expect(parseLocalFileHref('//example.com/a.png')).toBeUndefined()
    expect(parseLocalFileHref('../outside.png')).toBeUndefined()
    expect(parseLocalFileHref('src/a%20b.ts')).toBeUndefined()
    expect(parseLocalFileHref('src/a.ts#L0')).toBeUndefined()
    expect(parseLocalFileHref('file://')).toBeUndefined()
    expect(parseLocalFileHref('README')).toBeUndefined()
  })
})

describe('fileRefCandidates with Markdown links', () => {
  it('collects link destinations using the same local-file rules', () => {
    expect(
      fileRefCandidates(
        '[model-picker-partial-recent-light.png](.cache/model-picker-shots/model-picker-partial-recent-light.png)',
      ),
    ).toEqual([
      'model-picker-partial-recent-light.png',
      '.cache/model-picker-shots/model-picker-partial-recent-light.png',
    ])
    expect(fileRefCandidates('[shot](.cache/model%2Dpicker%2Fshot.png?raw=1#L7)')).toEqual([
      '.cache/model-picker/shot.png',
    ])
    expect(fileRefCandidates('[shot](file:///Users/me/repo/shot.png)')).toEqual([
      '/Users/me/repo/shot.png',
    ])
    expect(fileRefCandidates('[a](src/a.ts?raw=1#L12)')).toEqual(['src/a.ts'])
    expect(fileRefCandidates('[a](<src/a.ts>)')).toEqual(['src/a.ts'])
    expect(fileRefCandidates('[a](src/a.ts "标题")')).toEqual(['src/a.ts'])
    expect(fileRefCandidates('[a](https://example.com/a.png)')).toEqual([])
  })

  it('collects reference-style link definitions', () => {
    expect(fileRefCandidates('[截图][shot]\n\n[shot]: .cache/model%2Dpicker/shot.png')).toEqual([
      '.cache/model-picker/shot.png',
    ])
    expect(fileRefCandidates('[shot][s]\n\n[s]: <src/a.ts>')).toEqual(['src/a.ts'])
    expect(fileRefCandidates('[shot][s]\n\n[s]: src/missing')).toEqual([])
  })

  it('uses the fallback detection for definitions without a resolvable target', () => {
    // `[id]: path` 里路径不是文件时不会变成候选；图片仍保持原有正文扫描行为。
    expect(fileRefCandidates('[pic](.cache/shot.png)')).toEqual(['.cache/shot.png'])
    expect(fileRefCandidates('![pic](.cache/shot.png)')).toEqual(['.cache/shot.png'])
    expect(
      fileRefCandidates('`[a](src/a.ts)` 和 ```ts\n[a](src/b.ts)\n``` 和 [link](src/c.ts)'),
    ).toEqual(['src/c.ts'])
  })

  it('handles malformed or unusual link destinations without throwing', () => {
    expect(fileRefCandidates('[a](')).toEqual([])
    expect(fileRefCandidates('[a](<unclosed')).toEqual([])
    expect(fileRefCandidates('[a](   ')).toEqual([])
    expect(fileRefCandidates('[a]( )')).toEqual([])
    expect(fileRefCandidates('[a](src/a.ts')).toEqual(['src/a.ts'])
    expect(fileRefCandidates('[a](src/a(1).png)')).toEqual([])
    expect(fileRefCandidates('[a](src/a(b).png')).toEqual([])
    expect(fileRefCandidates('[a](src/a\\(1\\).png)')).toEqual([])
    expect(fileRefCandidates('[a](src/a.ts) [a](<src/b.ts>)')).toEqual(['src/a.ts', 'src/b.ts'])
    expect(fileRefCandidates('[x]: [a](src/a.ts)\n\n[a]: src/b.ts')).toEqual([
      'src/a.ts',
      'src/b.ts',
    ])
  })
})
