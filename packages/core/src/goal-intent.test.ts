import { describe, expect, it } from 'vitest'
import { normalizeGoalCondition, resolveGoalModeIntent } from './goal-intent.js'

describe('resolveGoalModeIntent', () => {
  it('starts a goal for verifiable completion conditions', () => {
    expect(resolveGoalModeIntent('测试全部通过')).toEqual({
      kind: 'start',
      condition: '测试全部通过',
    })
    expect(resolveGoalModeIntent('帮我把这批测试全部跑绿。')).toEqual({
      kind: 'start',
      condition: '把这批测试全部跑绿。',
    })
    expect(resolveGoalModeIntent('写一个文件')).toEqual({
      kind: 'start',
      condition: '写一个文件',
    })
    expect(resolveGoalModeIntent('完成重构')).toEqual({
      kind: 'start',
      condition: '完成重构',
    })
    expect(resolveGoalModeIntent('让 1 等于 2')).toEqual({
      kind: 'start',
      condition: '让 1 等于 2',
    })
    expect(resolveGoalModeIntent('Make all tests pass')).toEqual({
      kind: 'start',
      condition: 'Make all tests pass',
    })
  })

  it('recognizes additional verifiable completion phrases', () => {
    expect(resolveGoalModeIntent('lint clean')).toEqual({
      kind: 'start',
      condition: 'lint clean',
    })
    expect(resolveGoalModeIntent('直到测试全部通过')).toEqual({
      kind: 'start',
      condition: '直到测试全部通过',
    })
    expect(resolveGoalModeIntent('build succeeds')).toEqual({
      kind: 'start',
      condition: 'build succeeds',
    })
    expect(resolveGoalModeIntent('typecheck 必须通过')).toEqual({
      kind: 'start',
      condition: 'typecheck 必须通过',
    })
    expect(resolveGoalModeIntent('零错误再提交')).toEqual({
      kind: 'start',
      condition: '零错误再提交',
    })
    expect(resolveGoalModeIntent('怎么写文档？')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('写')).toEqual({ kind: 'skip' })
  })

  it('starts medium-length imperative tasks without explicit verifiable keywords', () => {
    expect(resolveGoalModeIntent('整理仓库目录')).toEqual({
      kind: 'start',
      condition: '整理仓库目录',
    })
  })

  it('skips very short task fragments without verifiable completion', () => {
    expect(resolveGoalModeIntent('修')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('go')).toEqual({ kind: 'skip' })
  })

  it('skips questions, greetings, and empty input', () => {
    expect(resolveGoalModeIntent('')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('   ')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('你好')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('什么是闭包？')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('怎么写单元测试')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('解释一下这段代码')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('What is a closure?')).toEqual({ kind: 'skip' })
    expect(resolveGoalModeIntent('How does this work?')).toEqual({ kind: 'skip' })
  })

  it('keeps the normalized condition within the protocol limit', () => {
    const long = `测试全部通过${'x'.repeat(5_000)}`
    const intent = resolveGoalModeIntent(long)
    expect(intent.kind).toBe('start')
    if (intent.kind === 'start') expect(intent.condition.length).toBe(4_000)
  })
})

describe('normalizeGoalCondition', () => {
  it('truncates very long conditions to the protocol limit', () => {
    expect(normalizeGoalCondition('完成'.repeat(3_000)).length).toBe(4_000)
  })

  it('strips polite prefixes and collapses whitespace', () => {
    expect(normalizeGoalCondition('  请帮我  测试全部通过  ')).toBe('测试全部通过')
    expect(normalizeGoalCondition('帮我把测试跑绿')).toBe('把测试跑绿')
    expect(normalizeGoalCondition('请帮我')).toBe('请帮我')
    expect(resolveGoalModeIntent('请帮我')).toEqual({ kind: 'skip' })
  })
})
