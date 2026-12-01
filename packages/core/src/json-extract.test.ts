import { describe, expect, it } from 'vitest'
import {
  coerceEnvelopeRecord,
  coerceJsonNullFields,
  coerceMaybeJsonString,
  extractBalancedJson,
  extractFencedBlocks,
  extractJsonValue,
  looksLikeStructuredJson,
  peekJsonStringField,
  salvageStructuredEnvelope,
} from './json-extract.js'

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

describe('looksLikeStructuredJson / peekJsonStringField / coerceJsonNullFields', () => {
  it('识别流式信封开头与围栏', () => {
    expect(looksLikeStructuredJson('')).toBe(false)
    expect(looksLikeStructuredJson('{')).toBe(true)
    expect(looksLikeStructuredJson('{"status":')).toBe(true)
    expect(looksLikeStructuredJson('```json\n{"summary":"x"')).toBe(true)
    expect(looksLikeStructuredJson('```json\n')).toBe(true)
    expect(looksLikeStructuredJson('```json\nnote "summary": 1')).toBe(true)
    expect(looksLikeStructuredJson('{true,"summary":1}')).toBe(true)
    expect(looksLikeStructuredJson('{1}')).toBe(false)
    expect(looksLikeStructuredJson('说明后 {"summary":"x"')).toBe(true)
    expect(looksLikeStructuredJson('普通说明，没有结构')).toBe(false)
    expect(looksLikeStructuredJson('只有括号 {1,2}')).toBe(false)
  })

  it('窥探未闭合 JSON 里的 summary', () => {
    expect(
      peekJsonStringField('{"status":"completed","summary":"探索中","output":{', 'summary'),
    ).toBe('探索中')
    expect(peekJsonStringField('{"summary":"say \\"hi\\""}', 'summary')).toBe('say "hi"')
    expect(peekJsonStringField('{"other":1}', 'summary')).toBeUndefined()
    // 正则能抓到、但 JSON 字符串转义非法时回退原文
    expect(peekJsonStringField('{"summary":"\\u"}', 'summary')).toBe('\\u')
  })

  it('去掉可选字段上的 null', () => {
    expect(coerceJsonNullFields({ summary: 'ok', question: null, status: null })).toEqual({
      summary: 'ok',
    })
    expect(coerceJsonNullFields(['x'])).toEqual(['x'])
    expect(coerceJsonNullFields(null)).toBeNull()
  })

  it('还原字符串化的 output', () => {
    expect(coerceMaybeJsonString('not json')).toBe('not json')
    expect(coerceMaybeJsonString(12)).toBe(12)
    expect(coerceMaybeJsonString('{"a":1}')).toEqual({ a: 1 })
    // 整段 parse 失败时，用平衡括号抢救内嵌对象
    expect(coerceMaybeJsonString('{"a":1} trailing')).toEqual({ a: 1 })
    expect(coerceMaybeJsonString('{broken')).toBe('{broken')
    expect(
      coerceEnvelopeRecord({
        summary: 'ok',
        question: null,
        output: JSON.stringify({ verdict: 'revise', issues: [{ problem: 'x' }] }),
      }),
    ).toEqual({
      summary: 'ok',
      output: { verdict: 'revise', issues: [{ problem: 'x' }] },
    })
    expect(coerceEnvelopeRecord(['x'])).toEqual(['x'])
    expect(coerceEnvelopeRecord({ summary: 'plain', data: 'text' })).toEqual({
      summary: 'plain',
      data: 'text',
    })
  })

  it('从截断或局部未转义引号的结构化信封中抢救 summary 与 output', () => {
    const broken =
      '{"status":"completed","summary":"4 组测试中 7 个导入失败","output":{"command":"export PATH="/opt/bin"","totals":{"passed":1}}'
    expect(extractJsonValue(broken)).toBeUndefined()
    expect(salvageStructuredEnvelope(broken)).toEqual({
      status: 'completed',
      summary: '4 组测试中 7 个导入失败',
      output: '{"command":"export PATH="/opt/bin"","totals":{"passed":1}',
    })
    expect(
      salvageStructuredEnvelope('{"status":"completed","summary":"截断","output":{"a":1}'),
    ).toEqual({
      status: 'completed',
      summary: '截断',
      output: { a: 1 },
    })
    expect(
      salvageStructuredEnvelope(
        '```json\n{"status":"completed","summary":"围栏抢救","output":{bad\n```',
      ),
    ).toEqual({
      status: 'completed',
      summary: '围栏抢救',
      output: '{bad',
    })
    expect(
      salvageStructuredEnvelope('{"status":"completed","summary":"无输出","output":null,"broken":'),
    ).toEqual({
      status: 'completed',
      summary: '无输出',
    })
    expect(salvageStructuredEnvelope('{"other":1}')).toBeUndefined()
    expect(salvageStructuredEnvelope('普通文本')).toBeUndefined()
    expect(salvageStructuredEnvelope('{"status":"completed","output":{')).toBeUndefined()
    // 围栏包裹的信封：剥离 ```json 外层后仍能抢救。
    expect(
      salvageStructuredEnvelope(
        '```json\n{"status":"completed","summary":"围栏","output":{"a":1}}\n```',
      ),
    ).toEqual({ status: 'completed', summary: '围栏', output: { a: 1 } })
    // 看起来像结构化 JSON，但没有 status/output 等关键字段时不抢救。
    expect(salvageStructuredEnvelope('{"summary":"只有摘要"}')).toBeUndefined()
    // 只有 verdict 等关键字段、没有 output/status 时仍保留 summary。
    expect(salvageStructuredEnvelope('{"summary":"审查","verdict":"revise"')).toEqual({
      summary: '审查',
    })
    // output 后直接结束或只剩 `}`：抢救 summary，但不带 output。
    expect(salvageStructuredEnvelope('{"status":"completed","summary":"空输出","output":')).toEqual(
      { status: 'completed', summary: '空输出' },
    )
    expect(
      salvageStructuredEnvelope('{"status":"completed","summary":"空输出","output": }'),
    ).toEqual({ status: 'completed', summary: '空输出' })
    expect(peekJsonStringField('{"summary":"第一行\n第二行"}', 'summary')).toBe('第一行\n第二行')
  })
})
