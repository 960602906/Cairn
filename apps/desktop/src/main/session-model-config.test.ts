import { describe, expect, it } from 'vitest'
import type { HostModelConfig } from '@cairn/protocol'
import { applySessionThinkingLevel } from './session-model-config.js'

const base: HostModelConfig = {
  kind: 'openai',
  baseUrl: 'https://example.com',
  profile: {
    id: 'reasoning-model',
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    supportsTools: true,
    supportsParallelToolCalls: true,
    supportsReasoning: true,
    thinkingLevel: 'low',
  },
}

describe('applySessionThinkingLevel', () => {
  it('keeps non-reasoning models unchanged', () => {
    const config: HostModelConfig = {
      ...base,
      profile: { ...base.profile, supportsReasoning: false, thinkingLevel: 'medium' },
    }
    expect(applySessionThinkingLevel(config, 'low')).toBe(config)
  })

  it('uses the session level when set', () => {
    const next = applySessionThinkingLevel(base, 'medium')
    expect(next.profile.thinkingLevel).toBe('medium')
  })

  it('defaults new sessions to high and ignores model profile thinkingLevel', () => {
    const next = applySessionThinkingLevel(base, undefined)
    expect(next.profile.thinkingLevel).toBe('high')
    expect(base.profile.thinkingLevel).toBe('low')
  })
})
