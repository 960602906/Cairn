import { describe, expect, it } from 'vitest'
import {
  computePluginTrustState,
  isPluginActive,
  pluginNamespaceAgent,
  pluginNamespaceCommand,
  pluginNamespaceSkill,
  pluginShortName,
  validatePluginManifest,
  validatePluginRelativePath,
} from './plugin-bundle.js'

describe('plugin-bundle pure helpers (ADR-0072, M16-01)', () => {
  it('validates manifest schema and rejects path traversal or invalid IDs', () => {
    expect(validatePluginRelativePath('./skills')).toBe('skills')
    expect(validatePluginRelativePath('../escape')).toBeUndefined()
    expect(validatePluginRelativePath('/etc/passwd')).toBeUndefined()
    expect(validatePluginRelativePath('C:\\evil')).toBeUndefined()
    expect(validatePluginRelativePath('')).toBeUndefined()
    expect(validatePluginRelativePath('bad\0path')).toBeUndefined()
    expect(validatePluginRelativePath('\\rooted')).toBeUndefined()
    expect(validatePluginRelativePath('.')).toBeUndefined()
    expect(validatePluginRelativePath('a\\b')).toBe('a/b')

    const ok = validatePluginManifest({
      schemaVersion: 1,
      id: 'acme.frontend-kit',
      version: '1.0.0',
      name: 'Frontend Kit',
      contributes: { skills: './skills', hooks: './hooks.json' },
    })
    expect(ok.ok).toBe(true)

    const badPath = validatePluginManifest({
      schemaVersion: 1,
      id: 'acme.frontend-kit',
      version: '1.0.0',
      name: 'Frontend Kit',
      contributes: { hooks: '../hooks.json' },
    })
    expect(badPath.ok).toBe(false)

    const badId = validatePluginManifest({
      schemaVersion: 1,
      id: 'INVALID ID!',
      version: '1.0.0',
      name: 'Bad',
    })
    expect(badId.ok).toBe(false)
    expect(validatePluginManifest(null).ok).toBe(false)
    expect(validatePluginManifest({}).ok).toBe(false)
  })

  it('namespaces plugin assets and computes trust & active states', () => {
    expect(pluginNamespaceSkill('acme.kit', 'lint')).toBe('plugin:acme.kit:lint')
    expect(pluginNamespaceCommand('acme.kit', 'review')).toBe('kit:review')
    expect(pluginNamespaceAgent('acme.kit', 'auditor')).toBe('plugin:acme.kit:auditor')
    expect(pluginShortName('acme.kit')).toBe('kit')
    expect(pluginShortName('solo')).toBe('solo')

    const h1 = 'a'.repeat(64)
    const h2 = 'b'.repeat(64)
    expect(
      computePluginTrustState({
        hasExecutable: false,
        currentSha256: h1,
        storedTrustState: 'untrusted',
      }),
    ).toBe('text_only')
    expect(
      computePluginTrustState({
        hasExecutable: true,
        currentSha256: h1,
        storedTrustState: 'untrusted',
      }),
    ).toBe('untrusted')
    expect(
      computePluginTrustState({
        hasExecutable: true,
        currentSha256: h1,
        storedTrustState: 'trusted',
        storedTrustedSha256: h1,
      }),
    ).toBe('trusted')
    expect(
      computePluginTrustState({
        hasExecutable: true,
        currentSha256: h2,
        storedTrustState: 'trusted',
        storedTrustedSha256: h1,
      }),
    ).toBe('hash_changed')

    expect(isPluginActive({ enabledGlobal: true, safeMode: true })).toBe(false)
    expect(isPluginActive({ enabledGlobal: true, projectOverride: false, safeMode: false })).toBe(
      false,
    )
    expect(isPluginActive({ enabledGlobal: false, projectOverride: true, safeMode: false })).toBe(
      true,
    )
  })
})
