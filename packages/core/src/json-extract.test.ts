import { describe, expect, it } from 'vitest'
import { extractBalancedJson, extractFencedBlocks, extractJsonValue } from './json-extract.js'

describe('extractJsonValue', () => {
  it('解析整段 JSON', () => {
    expect(extractJsonValue('{"summary":"ok","status":"completed"}')).toEqual({
      summary: 'ok',
      status: 'completed',
    })
  })

  it('从前置中文说明后的 fenced json 抽出对象', () => {
    const text = [
      '以下是只读分析的结构化结果：',
      '```json',
      '{"status":"completed","summary":"探索完成","output":{"method":"static","scope":"src","gradedFindings":{"blocking":[]}}}',
      '```',
      '如需细节请继续追问。',
    ].join('\n')
    expect(extractJsonValue(text)).toEqual({
      status: 'completed',
      summary: '探索完成',
      output: { method: 'static', scope: 'src', gradedFindings: { blocking: [] } },
    })
  })

  it('从前置说明后的裸 JSON 对象抽出', () => {
    const text =
      '审查完毕。以下是完整发现清单。\n' +
      '{"status":"completed","summary":"有阻塞项","output":{"verdict":"revise","findings":{"blocking":[{"message":"缺测","file":"a.ts"}]}}}'
    expect(extractJsonValue(text)).toMatchObject({
      status: 'completed',
      summary: '有阻塞项',
    })
  })

  it('空串与无 JSON 内容返回 undefined', () => {
    expect(extractJsonValue('')).toBeUndefined()
    expect(extractJsonValue('只有说明，没有结构。')).toBeUndefined()
  })
})

describe('extractFencedBlocks / extractBalancedJson', () => {
  it('收集多个围栏块', () => {
    expect(extractFencedBlocks('a\n```\n{"a":1}\n```\nb\n```json\n{"b":2}\n```')).toEqual([
      '{"a":1}',
      '{"b":2}',
    ])
  })

  it('忽略字符串内的括号与转义引号', () => {
    expect(extractBalancedJson('note {"path":"a{b}.ts","n":1} trailing')).toEqual({
      path: 'a{b}.ts',
      n: 1,
    })
    expect(extractBalancedJson('前置 {"msg":"say \\"hi\\"","ok":true}')).toEqual({
      msg: 'say "hi"',
      ok: true,
    })
  })

  it('围栏内非法整体时抢救平衡片段', () => {
    expect(
      extractJsonValue(
        '说明\n```json\nnot-json {"summary":"抢救","status":"completed"} trailing\n```',
      ),
    ).toEqual({ summary: '抢救', status: 'completed' })
  })
})
