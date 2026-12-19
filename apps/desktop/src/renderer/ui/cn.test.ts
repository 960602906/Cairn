import { describe, expect, it } from 'vitest'
import { cn } from './cn.js'

describe('cn 合并设计令牌', () => {
  it('发丝描边宽度不会被描边颜色覆盖', () => {
    expect(cn('border-t-hairline border-hair')).toBe('border-t-hairline border-hair')
    expect(cn('border-b-hairline border-hair')).toBe('border-b-hairline border-hair')
    expect(cn('border-hairline border-hair')).toBe('border-hairline border-hair')
    expect(cn('border-spinner border-current')).toBe('border-spinner border-current')
  })

  it('字号、圆角、阴影、环宽按令牌冲突合并', () => {
    expect(cn('text-caption', 'text-ui')).toBe('text-ui')
    expect(cn('rounded-micro', 'rounded-card')).toBe('rounded-card')
    expect(cn('shadow-focus', 'shadow-2')).toBe('shadow-2')
    expect(cn('ring-control', 'ring-1')).toBe('ring-1')
  })
})
