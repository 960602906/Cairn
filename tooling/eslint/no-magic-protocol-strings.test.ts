import path from 'node:path'
import { ESLint, RuleTester } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'
import rule, { extractConstMap } from './no-magic-protocol-strings.js'

RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
})

tester.run('no-magic-protocol-strings', rule, {
  valid: [
    'const ok = EventTypes.TURN_STARTED',
    'const plain = "hello world"',
    'const num = 42',
    "type Narrow = Extract<Event, { type: 'turn.started' }>",
    "const handlers = { 'turn.started': () => {} }",
    "const label = t('turn.started')",
    "const label2 = i18n.t('run.state.changed')",
    "const otherArg = t('ok', 'extra')",
  ],
  invalid: [
    {
      code: "if (event.type === 'turn.started') {}",
      errors: [{ messageId: 'magicProtocolString' }],
    },
    {
      code: "switch (event.type) { case 'run.state.changed': break }",
      errors: [{ messageId: 'magicProtocolString' }],
    },
    {
      code: "if (state === 'awaiting_approval') {}",
      errors: [{ messageId: 'magicProtocolString' }],
    },
    {
      code: "const decision = 'allow_once'",
      errors: [{ messageId: 'magicProtocolString' }],
    },
    {
      code: "emit('message.assistant.delta')",
      errors: [{ messageId: 'magicProtocolString' }],
    },
    {
      code: "t('ok', 'turn.started')",
      errors: [{ messageId: 'magicProtocolString' }],
    },
    {
      code: "i18n.other('turn.started')",
      errors: [{ messageId: 'magicProtocolString' }],
    },
    {
      code: "const computed = { ['turn.started']: 1 }",
      errors: [{ messageId: 'magicProtocolString' }],
    },
  ],
})

describe('extractConstMap', () => {
  it('returns empty map when export block is missing', () => {
    expect(extractConstMap('const foo = 1', 'EventTypes').size).toBe(0)
  })
})

describe('配置：在非测试源码中启用', () => {
  const root = path.resolve(import.meta.dirname, '../..')
  const eslint = new ESLint({ cwd: root })
  const ruleIds = async (file: string, code: string) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) })
    return (result?.messages ?? []).map((m) => m.ruleId ?? `fatal: ${m.message}`)
  }
  const code = "export const isTurn = (t: string) => t === 'turn.started'\n"

  it('reports magic protocol strings in core source', async () => {
    expect(await ruleIds('packages/core/src/sample.ts', code)).toContain(
      'cairn/no-magic-protocol-strings',
    )
  })

  it('ignores test files and protocol package', async () => {
    expect(await ruleIds('packages/core/src/sample.test.ts', code)).not.toContain(
      'cairn/no-magic-protocol-strings',
    )
    expect(await ruleIds('packages/protocol/src/sample.ts', code)).not.toContain(
      'cairn/no-magic-protocol-strings',
    )
  })
})
