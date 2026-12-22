import { describe, expect, it } from 'vitest'
import type { PermissionRule } from '@cairn/protocol'
import { DEFAULT_PERMISSION_GUARDS } from './permission-guards.js'
import {
  explainPermission,
  inferToolCategory,
  validateRuleAssertions,
} from './permission-explain.js'
import { decidePermission, presetRules } from './permissions.js'
import type { PermissionRequest } from './tool-pipeline.js'

function req(
  name: string,
  category: 'read' | 'write' | 'execute' | 'network' | 'delegate',
  targets: { paths?: string[]; command?: string },
  trust: 'builtin' | 'third-party' = 'builtin',
): PermissionRequest {
  return {
    toolCallId: 'tc-test',
    definition: {
      name,
      category,
      trust,
      description: '',
      inputSchema: { type: 'object', properties: {} },
      source: { kind: 'builtin' },
      execute: async () => ({ content: [] }),
    },
    input: {},
    targets,
  }
}

describe('explainPermission & validateRuleAssertions (M15-03)', () => {
  it('matches decidePermission across rules, guards, defaults, third-party tools, and artifact writes', () => {
    const rules: PermissionRule[] = [
      ...presetRules('ask'),
      {
        id: 'allow-git-all',
        scope: 'global',
        effect: 'allow',
        match: { tool: 'run_command', command: ['git *'] },
        source: 'user',
      },
      {
        id: 'deny-force-push',
        scope: 'project',
        effect: 'deny',
        match: { tool: 'run_command', command: ['git push --force*'] },
        source: 'user',
      },
    ]

    const cases: PermissionRequest[] = [
      req('run_command', 'execute', { command: 'git status && git diff' }),
      req('run_command', 'execute', { command: 'git push --force origin main' }),
      req('run_command', 'execute', { command: 'rm -rf /' }),
      req('read_file', 'read', { paths: ['.env'] }),
      req('read_file', 'read', { paths: ['src/index.ts'] }),
      req('write_file', 'write', { paths: ['@artifacts/notes.md'] }),
      req('mcp_custom', 'read', {}, 'third-party'),
    ]

    for (const item of cases) {
      const canonical = decidePermission(item, rules, { guards: DEFAULT_PERMISSION_GUARDS })
      const explained = explainPermission(item, rules, { guards: DEFAULT_PERMISSION_GUARDS })
      expect(explained.finalDecision).toBe(canonical.decision)
    }

    // Compound command with deny rule overriding allow rule
    const forcePush = explainPermission(
      req('run_command', 'execute', { command: 'git push --force origin main' }),
      rules,
      { guards: DEFAULT_PERMISSION_GUARDS },
    )
    expect(forcePush.finalDecision).toBe('deny')
    expect(forcePush.winningSource).toBe('rule')
    expect(forcePush.matchedRules).toEqual([
      { id: 'allow-git-all', scope: 'global', source: 'user', effect: 'allow', suppressed: true },
      {
        id: 'deny-force-push',
        scope: 'project',
        source: 'user',
        effect: 'deny',
        suppressed: false,
      },
    ])

    // Blocked destructive command hits non-overridable guard
    const rmRoot = explainPermission(
      req('run_command', 'execute', { command: 'git status && rm -rf /' }),
      rules,
      { guards: DEFAULT_PERMISSION_GUARDS },
    )
    expect(rmRoot.finalDecision).toBe('deny')
    expect(rmRoot.winningSource).toBe('guard')
    expect(rmRoot.guard?.effect).toBe('deny')
    expect(rmRoot.parsedCommand?.segments).toEqual(['git status', 'rm -rf /'])

    // Specific user allow rule overrides overridable dangerous guard (git push)
    const explicitPushRules: PermissionRule[] = [
      {
        id: 'allow-git-push',
        scope: 'user' as never,
        effect: 'allow',
        match: { tool: 'run_command', command: ['git push origin main'] },
        source: 'user',
      },
    ]
    const explicitPush = explainPermission(
      req('run_command', 'execute', { command: 'git push origin main' }),
      [{ ...explicitPushRules[0]!, scope: 'project' }],
      { guards: DEFAULT_PERMISSION_GUARDS },
    )
    expect(explicitPush.finalDecision).toBe('allow')
    expect(explicitPush.winningSource).toBe('rule')
    expect(explicitPush.guard?.overriddenByRule).toBe(true)

    // Artifact write default & third-party default
    const artifact = explainPermission(
      req('write_file', 'write', { paths: ['@artifacts/plan.md'] }),
      presetRules('read-only'),
      { guards: DEFAULT_PERMISSION_GUARDS },
    )
    expect(artifact.finalDecision).toBe('allow')
    expect(artifact.winningSource).toBe('artifact-default')

    const thirdParty = explainPermission(req('mcp_x', 'read', {}, 'third-party'), [])
    expect(thirdParty.finalDecision).toBe('ask')
    expect(thirdParty.winningSource).toBe('third-party-default')
  })

  it('infers tool categories accurately', () => {
    expect(inferToolCategory('read_file')).toBe('read')
    expect(inferToolCategory('edit_file')).toBe('write')
    expect(inferToolCategory('run_command')).toBe('execute')
    expect(inferToolCategory('web_fetch')).toBe('network')
    expect(inferToolCategory('delegate')).toBe('delegate')
    expect(inferToolCategory('custom_tool')).toBe('execute')
  })

  it('validates shouldMatch / shouldNotMatch assertions and flags overly broad or shadowed rules', () => {
    const noAssertions: PermissionRule = {
      id: 'r0',
      scope: 'global',
      effect: 'allow',
      match: { tool: 'run_command', command: ['npm test'] },
      source: 'user',
    }
    expect(validateRuleAssertions(noAssertions, [])).toEqual([])

    // Overly broad wildcard `git *` fails shouldNotMatch('git push --force')
    const broadRule: PermissionRule = {
      id: 'r-broad',
      scope: 'global',
      effect: 'allow',
      match: { tool: 'run_command', command: ['git *'] },
      source: 'user',
      assertions: {
        shouldMatch: ['git status', 'git diff'],
        shouldNotMatch: ['git push --force', 'npm test'],
      },
    }
    const broadChecks = validateRuleAssertions(broadRule, [], {
      guards: DEFAULT_PERMISSION_GUARDS,
    })
    expect(broadChecks).toEqual([
      expect.objectContaining({ sample: 'git status', kind: 'shouldMatch', passed: true }),
      expect.objectContaining({ sample: 'git diff', kind: 'shouldMatch', passed: true }),
      expect.objectContaining({
        sample: 'git push --force',
        kind: 'shouldNotMatch',
        passed: false,
        matchedRule: true,
      }),
      expect.objectContaining({ sample: 'npm test', kind: 'shouldNotMatch', passed: true }),
    ])

    // Shadowed allow rule when a global deny rule also matches the path
    const allowEnv: PermissionRule = {
      id: 'r-allow-env',
      scope: 'project',
      effect: 'allow',
      match: { tool: ['edit_file'], path: ['src/**'] },
      source: 'user',
      assertions: {
        shouldMatch: ['src/secret.ts'],
      },
    }
    const denyAllSrc: PermissionRule = {
      id: 'r-deny-src',
      scope: 'global',
      effect: 'deny',
      match: { path: ['src/**'] },
      source: 'user',
    }
    const shadowedChecks = validateRuleAssertions(allowEnv, [denyAllSrc, allowEnv])
    expect(shadowedChecks[0]).toMatchObject({
      sample: 'src/secret.ts',
      passed: true,
      finalDecision: 'deny',
      shadowedWarning: true,
    })

    // Multiple guards: stricter second guard wins, non-overridable flag sticks
    const multiGuard = explainPermission(
      req('run_command', 'execute', { command: 'echo hi' }),
      [],
      {
        guards: [
          () => ({ effect: 'ask', reasonCode: 'guard.ask', overridable: true }),
          () => ({ effect: 'deny', reasonCode: 'guard.deny', overridable: false }),
        ],
      },
    )
    expect(multiGuard.finalDecision).toBe('deny')
    expect(multiGuard.guard).toMatchObject({
      effect: 'deny',
      reasonCode: 'guard.deny',
      overridable: false,
    })

    // A later weaker guard does not replace the winning guard
    const weakerSecondGuard = explainPermission(
      req('run_command', 'execute', { command: 'echo hi' }),
      [],
      {
        guards: [
          () => ({ effect: 'deny', reasonCode: 'guard.deny', overridable: false }),
          () => ({ effect: 'ask', reasonCode: 'guard.ask', overridable: true }),
        ],
      },
    )
    expect(weakerSecondGuard.guard).toMatchObject({
      effect: 'deny',
      reasonCode: 'guard.deny',
      overridable: false,
    })

    // Command-only rules without a tool field build command assertion requests
    const commandOnlyRule: PermissionRule = {
      id: 'r-command-only',
      scope: 'global',
      effect: 'allow',
      match: { command: ['npm test'] },
      source: 'user',
      assertions: { shouldMatch: ['npm test'] },
    }
    expect(validateRuleAssertions(commandOnlyRule, [])[0]).toMatchObject({
      sample: 'npm test',
      kind: 'shouldMatch',
      passed: true,
    })

    // inferToolCategory across all built-in tools and fallback
    expect(inferToolCategory('list_dir')).toBe('read')
    expect(inferToolCategory('search')).toBe('read')
    expect(inferToolCategory('lsp')).toBe('read')
    expect(inferToolCategory('browser_preview')).toBe('read')
    expect(inferToolCategory('write_file')).toBe('write')
    expect(inferToolCategory('start_command')).toBe('execute')
    expect(inferToolCategory('web_search')).toBe('network')
    expect(inferToolCategory('delegate')).toBe('delegate')
    expect(inferToolCategory('custom_tool')).toBe('execute')

    // validateRuleAssertions when rule has no tool & only shouldNotMatch
    const pathOnlyRule: PermissionRule = {
      id: 'r-path-only',
      scope: 'global',
      effect: 'deny',
      match: { path: ['.env*'] },
      source: 'user',
      assertions: { shouldNotMatch: ['README.md'] },
    }
    expect(validateRuleAssertions(pathOnlyRule, [])).toEqual([
      expect.objectContaining({ sample: 'README.md', kind: 'shouldNotMatch', passed: true }),
    ])
  })
})
