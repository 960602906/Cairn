import { describe, expect, it } from 'vitest'
import {
  MEMORY_EXTRACT_MAX_ITEMS,
  MEMORY_EXTRACT_SYSTEM_PROMPT,
  containsSensitivePersonalData,
  isNearDuplicate,
  memoryContentFingerprint,
  memoryExtractRequest,
  memoryExtractSystemPrompt,
  parseMemoryExtract,
} from './memory-extract.js'

const content = (items: readonly { scope: string; content: string }[]) => JSON.stringify(items)

describe('自动提取：提示词（M10-02）', () => {
  it('系统提示词要求 JSON、最多 3 条并禁止秘密', () => {
    expect(MEMORY_EXTRACT_SYSTEM_PROMPT).toContain('You extract durable memory')
    expect(MEMORY_EXTRACT_SYSTEM_PROMPT).toContain('at most 3')
    expect(MEMORY_EXTRACT_SYSTEM_PROMPT).toContain('Never include API keys')
    expect(memoryExtractSystemPrompt(true)).toContain('allowed sensitive personal attributes')
    expect(memoryExtractSystemPrompt(false)).not.toContain('allowed sensitive personal attributes')
  })

  it('请求带上这一轮与已有记忆，长文本会截断', () => {
    const request = memoryExtractRequest({
      userText: '  记住：提交信息用中文  ',
      assistantText: '好的',
      existing: [{ scope: 'project', content: '用 pnpm' }],
    })
    expect(request).toContain('User:\n记住：提交信息用中文')
    expect(request).toContain('Assistant:\n好的')
    expect(request).toContain('Known memory:\n- [project] 用 pnpm')

    expect(memoryExtractRequest({ userText: 'x'.repeat(3_000), assistantText: '' })).toContain('…')
    expect(memoryExtractRequest({ userText: 'a', assistantText: 'b' })).toContain(
      'Known memory:\n(none)',
    )
  })
})

describe('自动提取：解析与过滤（M10-02）', () => {
  it('解析数组、对象信封与单个对象', () => {
    expect(parseMemoryExtract(content([{ scope: 'project', content: '提交信息用中文' }]))).toEqual([
      { scope: 'project', content: '提交信息用中文' },
    ])
    expect(
      parseMemoryExtract(JSON.stringify({ memories: [{ scope: 'session', content: '先跑测试' }] })),
    ).toEqual([{ scope: 'session', content: '先跑测试' }])
    expect(
      parseMemoryExtract(JSON.stringify({ items: [{ scope: 'global', content: '回复用中文' }] })),
    ).toEqual([{ scope: 'global', content: '回复用中文' }])
    expect(parseMemoryExtract(JSON.stringify({ scope: 'project', content: '用 pnpm' }))).toEqual([
      { scope: 'project', content: '用 pnpm' },
    ])
  })

  it('解析失败或结构不对时返回空数组', () => {
    expect(parseMemoryExtract('not json')).toEqual([])
    expect(parseMemoryExtract('')).toEqual([])
    expect(parseMemoryExtract('42')).toEqual([])
    expect(parseMemoryExtract('{}')).toEqual([])
    expect(parseMemoryExtract(JSON.stringify({ memories: 'x' }))).toEqual([])
    expect(parseMemoryExtract(JSON.stringify([{ content: 1 }]))).toEqual([])
    expect(parseMemoryExtract(JSON.stringify([null, 'x', 1]))).toEqual([])
    expect(parseMemoryExtract(JSON.stringify([{ scope: 'project', content: '   ' }]))).toEqual([])
  })

  it('每轮最多 3 条，max 只能更小', () => {
    expect(MEMORY_EXTRACT_MAX_ITEMS).toBe(3)
    const many = content(
      Array.from({ length: 5 }, (_, index) => ({
        scope: 'project',
        content: `约定 ${index} 号内容各不相同`,
      })),
    )
    expect(parseMemoryExtract(many)).toHaveLength(3)
    expect(parseMemoryExtract(many, { max: 2 })).toHaveLength(2)
    expect(parseMemoryExtract(many, { max: 10 })).toHaveLength(3)
    expect(parseMemoryExtract(many, { max: 0 })).toEqual([])
    expect(parseMemoryExtract(many, { max: -1 })).toEqual([])
  })

  it('范围缺失或不被允许时退到最窄的允许范围', () => {
    expect(parseMemoryExtract(JSON.stringify([{ scope: 'team', content: '约定 A' }]))).toEqual([
      { scope: 'session', content: '约定 A' },
    ])
    expect(parseMemoryExtract(JSON.stringify([{ scope: 42, content: '约定 E' }]))).toEqual([
      { scope: 'session', content: '约定 E' },
    ])
    expect(
      parseMemoryExtract(JSON.stringify([{ scope: 'global', content: '约定 B' }]), {
        scopes: ['project', 'global'],
      }),
    ).toEqual([{ scope: 'global', content: '约定 B' }])
    expect(
      parseMemoryExtract(JSON.stringify([{ scope: 'global', content: '约定 C' }]), {
        scopes: ['project'],
      }),
    ).toEqual([{ scope: 'project', content: '约定 C' }])
    expect(
      parseMemoryExtract(content([{ scope: 'project', content: '约定 D' }]), { scopes: [] }),
    ).toEqual([])
  })

  it('丢弃密钥与调用方已知的真实密钥', () => {
    const items = content([
      { scope: 'project', content: 'token 是 sk-0123456789abcdef0123456789abcdef' },
      { scope: 'project', content: '请求头用 Bearer abc.DEF-123_456~xyz' },
      { scope: 'project', content: '密码 password=hunter2' },
      { scope: 'project', content: '用 abcdef1234567890 访问' },
      { scope: 'project', content: '提交信息用中文' },
    ])
    expect(parseMemoryExtract(items, { knownSecrets: ['abcdef1234567890'] })).toEqual([
      { scope: 'project', content: '提交信息用中文' },
    ])
    // 允许敏感属性也不会放行密钥。
    expect(
      parseMemoryExtract(items, { allowSensitive: true, knownSecrets: ['abcdef1234567890'] }),
    ).toEqual([{ scope: 'project', content: '提交信息用中文' }])
  })

  it('默认丢弃敏感个人属性，允许后保留', () => {
    const sensitive = [
      '联系邮箱 dev@example.com',
      '手机号 13800138000',
      '身份证 110101199001011234',
      '银行卡 6222 0202 0000 1234',
      '国际号码 +1 415 555 0132',
    ]
    const items = content([
      ...sensitive.map((item) => ({ scope: 'project', content: item })),
      { scope: 'project', content: '回复用中文' },
    ])
    expect(parseMemoryExtract(items)).toEqual([{ scope: 'project', content: '回复用中文' }])
    for (const item of sensitive) {
      expect(
        parseMemoryExtract(content([{ scope: 'project', content: item }]), {
          allowSensitive: true,
        }),
      ).toEqual([{ scope: 'project', content: item }])
    }
  })

  it('skips later near-duplicate corrections that target the same memory', () => {
    const existing = [
      {
        scope: 'project' as const,
        content: '团队约定提交信息统一使用中文来写提交说明',
        memoryId: 'm1',
      },
    ]
    const batch = content([
      {
        scope: 'project',
        content: '团队约定提交信息统一使用中文来写提交说明并保持一致',
      },
      {
        scope: 'project',
        content: '团队约定提交信息统一使用中文来写提交说明并保持格式一致',
      },
    ])
    expect(parseMemoryExtract(batch, { existing })).toEqual([
      {
        scope: 'project',
        content: '团队约定提交信息统一使用中文来写提交说明并保持一致',
        correctsMemoryId: 'm1',
      },
    ])
  })

  it('近重复且带 memoryId 时提议更正，完全相同指纹则跳过', () => {
    expect(
      parseMemoryExtract(content([{ scope: 'project', content: '提交信息用中文，统一格式' }]), {
        existing: [{ scope: 'project', content: '提交信息用中文', memoryId: 'm1' }],
      }),
    ).toEqual([{ scope: 'project', content: '提交信息用中文，统一格式', correctsMemoryId: 'm1' }])
    expect(
      parseMemoryExtract(content([{ scope: 'project', content: '提交信息用中文' }]), {
        existing: [{ scope: 'project', content: '提交信息用中文。', memoryId: 'm1' }],
      }),
    ).toEqual([])
  })

  it('跳过与已有记忆或同批重复的内容', () => {
    const items = content([
      { scope: 'project', content: '提交信息用中文' },
      { scope: 'session', content: '提交信息用中文。' },
      { scope: 'project', content: '提交信息用中文，不要用英文' },
      { scope: 'project', content: '每轮先跑单测' },
    ])
    expect(
      parseMemoryExtract(items, {
        existing: [{ scope: 'project', content: '提交信息用中文' }],
      }),
    ).toEqual([{ scope: 'project', content: '每轮先跑单测' }])
    // 没有已有记忆时，同批近似重复由 accepted 集合拦截。
    expect(parseMemoryExtract(items)).toEqual([
      { scope: 'project', content: '提交信息用中文' },
      { scope: 'project', content: '每轮先跑单测' },
    ])
  })

  it('超长内容直接跳过', () => {
    expect(parseMemoryExtract(content([{ scope: 'project', content: 'x'.repeat(2_001) }]))).toEqual(
      [],
    )
  })
})

describe('自动提取：辅助判断（M10-02）', () => {
  it('指纹忽略大小写与标点差异', () => {
    expect(memoryContentFingerprint('Hello, World!')).toBe(memoryContentFingerprint('hello world'))
  })

  it('近重复判断覆盖相同、包含与模糊匹配', () => {
    expect(isNearDuplicate('提交信息用中文', '提交信息用中文')).toBe(true)
    expect(isNearDuplicate('提交信息用中文', '提交信息用中文，不要英文')).toBe(true)
    expect(isNearDuplicate('用 pnpm', '用 npm')).toBe(false)
    expect(isNearDuplicate('', 'x')).toBe(false)
    expect(isNearDuplicate('每轮开始先跑单测再改代码', '每轮开始先跑单测然后再改代码')).toBe(true)
    expect(isNearDuplicate('项目使用 pnpm 管理依赖', '提交信息统一用中文')).toBe(false)
  })

  it('敏感个人属性识别', () => {
    expect(containsSensitivePersonalData('dev@example.com')).toBe(true)
    expect(containsSensitivePersonalData('13800138000')).toBe(true)
    expect(containsSensitivePersonalData('110101199001011234')).toBe(true)
    expect(containsSensitivePersonalData('6222 0202 0000 1234')).toBe(true)
    expect(containsSensitivePersonalData('+1 415 555 0132')).toBe(true)
    expect(containsSensitivePersonalData('提交信息用中文')).toBe(false)
    expect(containsSensitivePersonalData('版本 1.2.3')).toBe(false)
  })
})
