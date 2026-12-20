import { describe, expect, it } from 'vitest'
import type { AgentDefinition } from '@cairn/protocol'
import type { HostSandboxConfig } from './host.js'
import { localDate, pinnedSkillBody, sandboxFor } from './host-utils.js'

const sandbox: HostSandboxConfig = {
  policy: { profile: 'workspace-write', network: 'internet' },
  capability: {
    available: true,
    supported: true,
    mechanism: 'seatbelt',
    networkIsolated: false,
    checks: {
      restrictedToken: false,
      lowIntegrity: false,
      jobObject: false,
      appContainer: false,
      seatbelt: true,
    },
  },
  unavailable: 'ask',
}

describe('host-utils（M13-04 拆分）', () => {
  it('forces read-only sandbox only for read-only agents', () => {
    expect(sandboxFor(undefined, undefined)).toBeUndefined()
    expect(sandboxFor(sandbox, { permissions: 'auto' } as AgentDefinition)).toBe(sandbox)
    expect(sandboxFor(sandbox, { permissions: 'read-only' } as AgentDefinition)?.policy).toEqual({
      profile: 'read-only',
      network: 'internet',
    })
  })

  it('truncates long pinned skill bodies and keeps short ones', () => {
    expect(pinnedSkillBody('short')).toBe('short')
    const long = 'x'.repeat(40_000)
    const result = pinnedSkillBody(long)
    expect(result.length).toBeLessThan(long.length)
    expect(result).toContain('[Truncated: this pinned skill is longer than 32 KB.')
  })

  it('formats local dates as YYYY-MM-DD', () => {
    expect(localDate(new Date(2026, 0, 5, 12).getTime())).toBe('2026-01-05')
  })
})
