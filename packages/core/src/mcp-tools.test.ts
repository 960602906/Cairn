import { describe, expect, it } from 'vitest'
import { extractMcpTargets, normalizeMcpTool } from './mcp-tools.js'

describe('extractMcpTargets', () => {
  it('collects path-like fields and path-looking string values', () => {
    expect(
      extractMcpTargets(
        {},
        {
          file: 'src/main.ts',
          cwd: '/home/user/project',
          dest: { path: '/home/user/.ssh/id_rsa' },
          list: ['a/b.ts', 'notes', 'https://example.com/x', '3'],
        },
      ),
    ).toEqual({
      paths: ['src/main.ts', '/home/user/project', '/home/user/.ssh/id_rsa', 'a/b.ts'],
    })
  })

  it('detects absolute and drive paths regardless of the field name', () => {
    expect(
      extractMcpTargets(
        {},
        { content: '/etc/passwd', windows: 'C:\\Users\\me\\.env', tilde: '~/.netrc' },
      ),
    ).toEqual({ paths: ['/etc/passwd', 'C:\\Users\\me\\.env', '~/.netrc'] })
  })

  it('does not treat URLs, templates or short bare words as paths', () => {
    expect(
      extractMcpTargets({}, { url: 'https://example.com/a/b', template: '${ROOT}/x', word: 'hi' }),
    ).toEqual({})
  })

  it('treats parent-relative paths as paths on both separator styles', () => {
    expect(extractMcpTargets({}, { a: '../outside.env', b: '..\\win\\x', c: './here' })).toEqual({
      paths: ['../outside.env', '..\\win\\x', './here'],
    })
  })

  it('ignores empty strings and strings over the length cap', () => {
    expect(extractMcpTargets({}, { a: '', b: 'x'.repeat(2000) })).toEqual({})
  })

  it('stops descending below the depth cap', () => {
    let nested: Record<string, unknown> = { path: '/deep/env' }
    for (let i = 0; i < 12; i++) nested = { child: nested }
    expect(extractMcpTargets({}, nested)).toEqual({})
  })

  it('extracts command fields and combines command with args', () => {
    expect(extractMcpTargets({}, { command: 'git', args: ['push', '--force'] })).toEqual({
      command: 'git push --force',
    })
    expect(extractMcpTargets({}, { shell: 'npm publish' })).toEqual({ command: 'npm publish' })
  })

  it('returns an empty target set for scalars and empty input', () => {
    expect(extractMcpTargets({}, 42)).toEqual({})
    expect(extractMcpTargets({}, null)).toEqual({})
    expect(extractMcpTargets({}, {})).toEqual({})
  })

  it('deduplicates paths and caps collection', () => {
    const many = Array.from({ length: 100 }, (_, i) => `file-${i}.ts`)
    const targets = extractMcpTargets({}, { files: [...many, many[0]] })
    expect(targets.paths).toHaveLength(64)
    expect(targets.paths?.[0]).toBe('file-0.ts')
  })

  it('caps collected commands as well', () => {
    const commands = Array.from({ length: 100 }, (_, i) => `run-${i}`)
    const targets = extractMcpTargets({}, { command: commands })
    expect(targets.command).toBe('run-0')
    // 键名匹配命令但值是数组时，逐项按字符串命令收集，同样有上限。
    expect(targets.paths).toBeUndefined()
    // 对象形式的命令（command + args）也有同样的上限。
    const steps = Array.from({ length: 100 }, (_, i) => ({ command: `step-${i}` }))
    expect(extractMcpTargets({}, { steps }).command).toBe('step-0')
  })
})

describe('normalizeMcpTool', () => {
  it('passes the input through unchanged with extracted targets', async () => {
    const normalize = normalizeMcpTool({})
    const result = await normalize({ path: '/tmp/x.env' }, undefined as never)
    expect(result.input).toEqual({ path: '/tmp/x.env' })
    expect(result.targets.paths).toEqual(['/tmp/x.env'])
  })
})
