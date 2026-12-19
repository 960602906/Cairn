import { describe, expect, it } from 'vitest'
import type { McpServerDetail } from '@cairn/protocol'
import { emptyForm, formOf, inputOf } from './mcp-settings-parts.js'

const detail = (over: Partial<McpServerDetail> = {}): McpServerDetail =>
  ({
    serverId: 's1',
    name: 'files',
    kind: 'stdio',
    enabled: true,
    status: 'connected',
    toolCount: 1,
    updatedAt: 1,
    command: 'npx',
    args: ['-y', 'server'],
    cwd: '/tmp',
    env: [
      { name: 'A', configured: true },
      { name: 'B', configured: false },
    ],
    auth: 'none',
    tokenConfigured: false,
    ...over,
  }) as McpServerDetail

describe('mcp settings form model', () => {
  it('converts stdio detail to a form and back', () => {
    const form = formOf(detail())
    expect(form).toMatchObject({
      serverId: 's1',
      command: 'npx',
      args: '-y\nserver',
      cwd: '/tmp',
    })
    expect(form.env.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'A', value: '' },
      { name: 'B', value: '' },
    ])
    expect(inputOf(form)).toEqual({
      name: 'files',
      kind: 'stdio',
      enabled: true,
      env: [{ name: 'A' }, { name: 'B' }],
      command: 'npx',
      args: ['-y', 'server'],
      cwd: '/tmp',
    })
  })

  it('drops empty rows and optional values', () => {
    const form = { ...emptyForm(), name: ' demo ', command: 'node' }
    expect(inputOf(form)).toEqual({ name: 'demo', kind: 'stdio', enabled: true, command: 'node' })
    expect(
      inputOf({ ...form, env: [{ name: '  ', value: 'x', configured: false }], args: 'a\n\n b ' }),
    ).toMatchObject({ args: ['a', 'b'] })
  })

  it('builds remote servers with bearer or header auth', () => {
    const remote = { ...emptyForm(), name: 'remote', kind: 'http' as const, url: 'https://x' }
    expect(inputOf(remote)).toEqual({
      name: 'remote',
      kind: 'http',
      enabled: true,
      url: 'https://x',
      auth: 'none',
    })
    expect(inputOf({ ...remote, auth: 'bearer', token: 'secret' })).toMatchObject({
      auth: 'bearer',
      token: 'secret',
    })
    expect(
      inputOf({ ...remote, auth: 'header', headerName: ' X-Key ', token: 't', clearToken: true }),
    ).toMatchObject({ auth: 'header', headerName: 'X-Key', token: 't', clearToken: true })
  })

  it('reads remote details without leaking the old token', () => {
    const form = formOf(
      detail({
        kind: 'http',
        url: 'https://x',
        auth: 'header',
        headerName: 'X-Key',
        tokenConfigured: true,
        command: undefined,
        args: undefined,
        cwd: undefined,
        env: [],
      }),
    )
    expect(form).toMatchObject({
      url: 'https://x',
      auth: 'header',
      headerName: 'X-Key',
      token: '',
      tokenConfigured: true,
    })
  })
})
