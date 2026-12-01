import { describe, expect, it } from 'vitest'
import { extractThinkContent, ThinkStreamSplitter } from './think-tags.js'

function collectStream(chunks: readonly string[]): { reasoning: string; text: string } {
  const splitter = new ThinkStreamSplitter()
  let reasoning = ''
  let text = ''
  for (const chunk of chunks) {
    for (const part of splitter.push(chunk)) {
      if (part.kind === 'reasoning') reasoning += part.text
      else text += part.text
    }
  }
  for (const part of splitter.flush()) {
    if (part.kind === 'reasoning') reasoning += part.text
    else text += part.text
  }
  return { reasoning, text }
}

describe('extractThinkContent', () => {
  it('不含标签时原样返回（含前后空白）', () => {
    expect(extractThinkContent('  普通回答\n')).toEqual({
      reasoning: '',
      text: '  普通回答\n',
    })
  })

  it('提取成对的 <think>...</think> 并清理紧邻空白', () => {
    expect(extractThinkContent('\n  <think>\n先想一下\n</think>\n\n最终答复')).toEqual({
      reasoning: '先想一下',
      text: '最终答复',
    })
  })

  it('大小写不敏感且支持多个思考块', () => {
    expect(
      extractThinkContent('<THINK>一步</THINK>\n中间正文\n<Think>二步</Think>\n结尾正文'),
    ).toEqual({
      reasoning: '一步\n\n二步',
      text: '中间正文\n结尾正文',
    })
  })

  it('仅含思考块时正文为空字符串', () => {
    expect(extractThinkContent('<think>准备调用工具</think>\n  ')).toEqual({
      reasoning: '准备调用工具',
      text: '',
    })
  })

  it('未闭合的 <think> 全部归入 reasoning', () => {
    expect(extractThinkContent('<think>思考到一半被中止')).toEqual({
      reasoning: '思考到一半被中止',
      text: '',
    })
  })

  it('缺少开头 <think> 仅有 </think> 时，把前置内容归入 reasoning', () => {
    const raw =
      "Now agent persistence: `runAgentForSession` at 760.\n\nAlso `currentAgent` used for titles? Let's read 755–780.</think>"
    expect(extractThinkContent(raw)).toEqual({
      reasoning:
        "Now agent persistence: `runAgentForSession` at 760.\n\nAlso `currentAgent` used for titles? Let's read 755–780.",
      text: '',
    })
  })

  it('孤立 </think> 后还有正式回答时分离两部分', () => {
    expect(extractThinkContent('先读第 10 行。\n</think>\n\n已定位原因。')).toEqual({
      reasoning: '先读第 10 行。',
      text: '已定位原因。',
    })
  })

  it('先有完整代码块再出现孤立 </think> 仍能识别标签', () => {
    const raw = '分析：\n```ts\nconst x = 1\n```\n结束。</think>\n回答。'
    expect(extractThinkContent(raw)).toEqual({
      reasoning: '分析：\n```ts\nconst x = 1\n```\n结束。',
      text: '回答。',
    })
  })

  it('不误伤行内反引号与围栏代码块中的 <think> / </think>', () => {
    const inline = '在输出里看到 `</think>` 表示思考结束，不要用 `<think>` 包正文。'
    expect(extractThinkContent(inline)).toEqual({ reasoning: '', text: inline })

    const fenced = '示例：\n```xml\n<think>\n内部推理\n</think>\n回答\n```'
    expect(extractThinkContent(fenced)).toEqual({ reasoning: '', text: fenced })
  })

  it('重复闭合标签 </think> 不会吞掉已有正文', () => {
    expect(extractThinkContent('<think>思考</think>\n</think>\n正文')).toEqual({
      reasoning: '思考',
      text: '正文',
    })
  })
})

describe('ThinkStreamSplitter', () => {
  it('按分片边界拆开 <think> / </think> 时也能实时分流', () => {
    const out = collectStream(['\n<th', 'ink>', '先查', '文件</t', 'hink>\n\n', '查到了。'])
    expect(out).toEqual({
      reasoning: '先查文件',
      text: '查到了。',
    })
  })

  it('普通正文开头的 <p> 等非标签立即流出不阻塞', () => {
    const splitter = new ThinkStreamSplitter()
    expect(splitter.push('<p>hello</p>')).toEqual([{ kind: 'text', text: '<p>hello</p>' }])
    expect(splitter.flush()).toEqual([])
  })

  it('跨分片的孤立 </think> 标签会被剥离而不输出到正文', () => {
    const out = collectStream(['Let us read `foo`.\n</thi', 'nk>\n\nDone.'])
    expect(out).toEqual({
      reasoning: '',
      text: 'Let us read `foo`.\nDone.',
    })
  })

  it('跨分片的行内反引号中的 </think> 原样保留', () => {
    const out = collectStream(['解释：`</thi', 'nk>` 是闭合标签'])
    expect(out).toEqual({
      reasoning: '',
      text: '解释：`</think>` 是闭合标签',
    })
  })

  it('代码块中的 <think> / </think> 原样保留', () => {
    const out = collectStream(['```xml\n<think>\nhi\n</think>\n```'])
    expect(out).toEqual({
      reasoning: '',
      text: '```xml\n<think>\nhi\n</think>\n```',
    })
  })

  it('同一分片里标签前有正文时先刷出正文再切换状态', () => {
    // 单个分片：正文 + 完整 <think>，覆盖 scan > 0 的开标签分支。
    expect(collectStream(['先说明。<think>再想</think>正文'])).toEqual({
      reasoning: '再想',
      text: '先说明。正文',
    })
    // 单个分片：正文 + 孤立 </think>，覆盖 scan > 0 的闭标签分支。
    expect(collectStream(['先读第 10 行。\n</think>\n\n已定位原因。'])).toEqual({
      reasoning: '',
      text: '先读第 10 行。\n已定位原因。',
    })
  })

  it('覆盖流式前导空白、波浪线代码块、句中 <think> 与未闭合 flush', () => {
    // 超过 32 字符的前导空白会直接作为正文刷出
    const longWs = ' '.repeat(40)
    expect(collectStream([longWs, 'hi'])).toEqual({ reasoning: '', text: `${longWs}hi` })
    // 短前导空白在 flush 时输出；前导空白后跟普通文字时一并输出
    expect(collectStream(['  '])).toEqual({ reasoning: '', text: '  ' })
    expect(collectStream(['  hi'])).toEqual({ reasoning: '', text: '  hi' })
    // 波浪线围栏保护
    expect(collectStream(['~~~\n<think>code</think>\n~~~'])).toEqual({
      reasoning: '',
      text: '~~~\n<think>code</think>\n~~~',
    })
    // 句中出现 <think> 以及跨分片的 <think>、未闭合时 flush 到 reasoning
    expect(collectStream(['先说明。<th', 'ink>再想', '一下'])).toEqual({
      reasoning: '再想一下',
      text: '先说明。',
    })
    // 开头就是 </think> 时直接剥离
    expect(collectStream(['</think>\n正文'])).toEqual({ reasoning: '', text: '正文' })
    // 带前导空白的正文中间出现 <think> 或 </think>（覆盖 scan > 0 分支）
    expect(collectStream(['  前置<think>内部</think>后续'])).toEqual({
      reasoning: '内部',
      text: '  前置后续',
    })
    expect(collectStream(['  前置</think>后续'])).toEqual({
      reasoning: '',
      text: '  前置后续',
    })
    // CRLF、4 空格缩进、info 含反引号、不匹配的 ~~~ 关闭、超长行、双空行重置未闭合反引号
    expect(extractThinkContent('第一行\r\n    <think>缩进</think>\r\n正文')).toEqual({
      reasoning: '缩进',
      text: '第一行\r\n    正文',
    })
    expect(extractThinkContent('```a`b```\n<think>非围栏</think>\n正文')).toEqual({
      reasoning: '非围栏',
      text: '```a`b```\n正文',
    })
    expect(extractThinkContent('```\n~~~\n<think>仍在围栏</think>\n```\n正文')).toEqual({
      reasoning: '',
      text: '```\n~~~\n<think>仍在围栏</think>\n```\n正文',
    })
    expect(extractThinkContent('`未闭合反引号\n\n<think>新段思考</think>\n正文')).toEqual({
      reasoning: '新段思考',
      text: '`未闭合反引号\n\n正文',
    })
    expect(extractThinkContent(`${'a'.repeat(270)}\n<think>长行后</think>\n答`)).toEqual({
      reasoning: '长行后',
      text: `${'a'.repeat(270)}\n答`,
    })
    expect(extractThinkContent('~~~<think>波浪线同行</think>')).toEqual({
      reasoning: '',
      text: '~~~<think>波浪线同行</think>',
    })
    // 空 delta 与重置后可复用
    const splitter = new ThinkStreamSplitter()
    expect(splitter.push('')).toEqual([])
    expect(splitter.push('<thi')).toEqual([])
    splitter.reset()
    expect(splitter.push('ok')).toEqual([{ kind: 'text', text: 'ok' }])
    expect(splitter.flush()).toEqual([])
  })

  it('提取并流式拆分 <thought> / <thinking> / <reasoning> 标签且要求成对匹配', () => {
    expect(
      extractThinkContent('<thought>\nLet us inspect i18n.\n</thought>权限边界测试通过。'),
    ).toEqual({
      reasoning: 'Let us inspect i18n.',
      text: '权限边界测试通过。',
    })
    expect(extractThinkContent('<thinking>提到 </think> 不提前结束</thinking>\n\n答复')).toEqual({
      reasoning: '提到 </think> 不提前结束',
      text: '答复',
    })
    expect(extractThinkContent('<reasoning>推理</reasoning>正文')).toEqual({
      reasoning: '推理',
      text: '正文',
    })
    expect(extractThinkContent('先想好。\n</thought>正式回复')).toEqual({
      reasoning: '先想好。',
      text: '正式回复',
    })
    expect(collectStream(['<thou', 'ght>\n内部', '</thou', 'ght>中文正文'])).toEqual({
      reasoning: '\n内部',
      text: '中文正文',
    })
    expect(collectStream(['<think', 'ing>a</thinking>b'])).toEqual({
      reasoning: 'a',
      text: 'b',
    })
    // 仅含空白字符的思考块与未闭合纯空白思考流均丢弃，不产生空思考
    expect(collectStream(['<think>\n  ', '</think>\n正文'])).toEqual({
      reasoning: '',
      text: '正文',
    })
    expect(collectStream(['<thought>\n  '])).toEqual({
      reasoning: '',
      text: '',
    })
  })
})
