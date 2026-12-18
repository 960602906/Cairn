import { describe, expect, it } from 'vitest'
import {
  isRepetitionLoopErrorMessage,
  isRepetitionLoopInText,
  sanitizeRepetitionLoopContent,
  sanitizeRepetitionLoopText,
  textFromContentParts,
} from './repetition-loop.js'

describe('isRepetitionLoopErrorMessage', () => {
  it('识别代理停止循环时的说明', () => {
    expect(
      isRepetitionLoopErrorMessage(
        '502 WorkBuddy: 这条回复已停止：模型的正文陷入了循环，最近 8192 个字符一直不间断地重复相同内容',
      ),
    ).toBe(true)
    expect(isRepetitionLoopErrorMessage('repetition loop detected in model output')).toBe(true)
  })

  it('普通 502 不误判', () => {
    expect(isRepetitionLoopErrorMessage('502 Bad Gateway')).toBe(false)
  })
})

describe('isRepetitionLoopInText', () => {
  it('识别同一句反复出现', () => {
    const sentence = 'Run lint again.'
    expect(isRepetitionLoopInText(sentence.repeat(30))).toBe(true)
    expect(isRepetitionLoopInText(`${sentence.repeat(3)}\n正常结尾`)).toBe(false)
    expect(isRepetitionLoopInText('short')).toBe(false)
  })

  it('不把长串单字符流式负载当作循环（M4-13 并发 perf 夹具）', () => {
    expect(isRepetitionLoopInText('x'.repeat(3000))).toBe(false)
    expect(isRepetitionLoopInText('a'.repeat(8192))).toBe(false)
  })

  it('ignores whitespace-only repeating suffix units', () => {
    expect(isRepetitionLoopInText(' '.repeat(4_000))).toBe(false)
  })

  it('仍识别短语的周期重复', () => {
    expect(isRepetitionLoopInText('Run the two fixed tests.'.repeat(40))).toBe(true)
    expect(isRepetitionLoopInText('A.'.repeat(500))).toBe(true)
  })
})

describe('sanitizeRepetitionLoopText', () => {
  it('循环时清空，否则保留', () => {
    const loop = 'Run the two fixed tests.'.repeat(40)
    expect(sanitizeRepetitionLoopText(loop)).toBe('')
    expect(sanitizeRepetitionLoopText('一次正常的回复')).toBe('一次正常的回复')
  })
})

describe('textFromContentParts', () => {
  it('concatenates text parts only', () => {
    expect(
      textFromContentParts([
        { type: 'text', text: 'hello ' },
        { type: 'image', blobRef: 'blob-1', mimeType: 'image/png' },
        { type: 'text', text: 'world' },
      ]),
    ).toBe('hello world')
  })
})

describe('sanitizeRepetitionLoopContent', () => {
  it('去掉循环文本块，保留其他类型', () => {
    const loop = [{ type: 'text' as const, text: 'A.'.repeat(500) }]
    expect(sanitizeRepetitionLoopContent(loop)).toEqual([])
    expect(
      sanitizeRepetitionLoopContent([
        { type: 'text', text: '说明' },
        { type: 'image', blobRef: 'blob-1', mimeType: 'image/png' },
      ]),
    ).toEqual([
      { type: 'text', text: '说明' },
      { type: 'image', blobRef: 'blob-1', mimeType: 'image/png' },
    ])
    expect(
      sanitizeRepetitionLoopContent([
        { type: 'text', text: 'intro' },
        { type: 'text', text: 'A.'.repeat(500) },
      ]),
    ).toEqual([{ type: 'text', text: 'intro' }])
  })
})
