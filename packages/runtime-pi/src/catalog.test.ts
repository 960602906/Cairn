import { describe, expect, it } from 'vitest'
import { lookupCatalogModel } from './catalog.js'

describe('lookupCatalogModel', () => {
  it('按模型 id 查询已知厂商的上下文与输出上限', () => {
    const sonnet = lookupCatalogModel('claude-sonnet-4-5-20250929', { kind: 'anthropic' })
    expect(sonnet).toMatchObject({
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
    })

    const deepseek = lookupCatalogModel('deepseek-flash', { template: 'deepseek' })
    expect(deepseek).toMatchObject({
      contextWindow: 1_000_000,
      maxOutputTokens: 384_000,
    })
  })

  it('带厂商前缀的聚合网关 id 也能剥离前缀命中真实规格', () => {
    const prefixed = lookupCatalogModel('anthropic/claude-sonnet-4-5-20250929', {
      kind: 'openai',
    })
    expect(prefixed).toMatchObject({
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
    })
    const withHint = lookupCatalogModel('anthropic/claude-sonnet-4-5-20250929', {
      template: 'anthropic',
      kind: 'anthropic',
    })
    expect(withHint).toMatchObject({
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
    })
  })

  it('未知的提示提供方回退到裸 id 查询', () => {
    expect(
      lookupCatalogModel('claude-sonnet-4-5-20250929', {
        template: 'not-a-provider',
        kind: 'also-not-a-provider',
      }),
    ).toMatchObject({
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
    })
  })

  it('未知模型或空 id 返回 undefined', () => {
    expect(lookupCatalogModel('')).toBeUndefined()
    expect(lookupCatalogModel('custom-unknown-model-xyz')).toBeUndefined()
    expect(lookupCatalogModel('custom/unknown-model-xyz', { template: 'unknown' })).toBeUndefined()
    // 命中带 prefix 的聚合目录项，以及未命中提示提供方后回退裸 id
    expect(
      lookupCatalogModel('claude-sonnet-4-5-20250929', { template: 'openrouter' }),
    ).toMatchObject({
      contextWindow: 200_000,
    })
  })
})
