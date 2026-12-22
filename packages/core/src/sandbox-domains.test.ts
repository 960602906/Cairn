import { describe, expect, it } from 'vitest'
import {
  domainMatchesPattern,
  isDomainAllowed,
  normalizeDomainPattern,
  resolveAllowedDomains,
  SANDBOX_DOMAIN_PRESETS,
} from './sandbox-domains.js'

describe('sandbox-domains (ADR-0071, M15-07)', () => {
  it('normalizes valid exact and wildcard domains and rejects wildcards, IPs, ports, and paths', () => {
    expect(normalizeDomainPattern('GitHub.com.')).toBe('github.com')
    expect(normalizeDomainPattern(' *.NPMJS.org ')).toBe('*.npmjs.org')

    expect(normalizeDomainPattern('*')).toBeUndefined()
    expect(normalizeDomainPattern('*.*')).toBeUndefined()
    expect(normalizeDomainPattern('*.com')).toBeUndefined()
    expect(normalizeDomainPattern('a.*.example.com')).toBeUndefined()
    expect(normalizeDomainPattern('127.0.0.1')).toBeUndefined()
    expect(normalizeDomainPattern('::1')).toBeUndefined()
    expect(normalizeDomainPattern('https://github.com')).toBeUndefined()
    expect(normalizeDomainPattern('github.com:443')).toBeUndefined()
    expect(normalizeDomainPattern('github.com/org')).toBeUndefined()
    expect(normalizeDomainPattern('localhost')).toBeUndefined()
    expect(normalizeDomainPattern('')).toBeUndefined()
  })

  it('matches domains strictly and prevents suffix spoofing', () => {
    expect(domainMatchesPattern('github.com', 'github.com')).toBe(true)
    expect(domainMatchesPattern('API.github.com', 'github.com')).toBe(false)
    expect(domainMatchesPattern('registry.npmjs.org', '*.npmjs.org')).toBe(true)
    expect(domainMatchesPattern('sub.a.npmjs.org', '*.npmjs.org')).toBe(true)
    // Suffix spoofing & bare domain must NOT match *.npmjs.org
    expect(domainMatchesPattern('evil-npmjs.org', '*.npmjs.org')).toBe(false)
    expect(domainMatchesPattern('npmjs.org', '*.npmjs.org')).toBe(false)
    expect(domainMatchesPattern('127.0.0.1', '*.npmjs.org')).toBe(false)
    expect(domainMatchesPattern('github.com', '*')).toBe(false)

    expect(isDomainAllowed('registry.npmjs.org', SANDBOX_DOMAIN_PRESETS.npm)).toBe(true)
    expect(isDomainAllowed('evil.com', SANDBOX_DOMAIN_PRESETS.npm)).toBe(false)
  })

  it('merges preset groups with custom domains and filters invalid entries', () => {
    const resolved = resolveAllowedDomains(['npm', 'github'], ['github.com', 'custom.dev', '*'])
    expect(resolved).toEqual([
      'registry.npmjs.org',
      '*.npmjs.org',
      'github.com',
      'api.github.com',
      'objects.githubusercontent.com',
      'custom.dev',
    ])
  })
})
