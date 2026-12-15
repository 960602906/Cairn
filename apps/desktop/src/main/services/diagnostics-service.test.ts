import { strFromU8, unzipSync } from 'fflate'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AppInfo, McpServerSummary, SandboxStatus, Settings } from '@cairn/protocol'
import { createDiagnosticsService, databaseSize, readLogTail } from './diagnostics-service.js'

const APP_INFO: AppInfo = {
  schemaVersion: 1,
  name: 'Cairn',
  appId: 'com.cairn.desktop',
  copyright: '© Cairn',
  version: '0.2.0',
  channel: 'stable',
  commit: 'abcdef1',
  buildTime: '2026-12-10T00:00:00.000Z',
  electronVersion: '38.0.0',
  nodeVersion: '24.0.0',
  packaged: true,
  databaseSchemaVersion: 36,
  git: { source: 'system', version: '2.45.0' },
}

const SETTINGS: Settings = {
  locale: 'zh-CN',
  theme: 'system',
  permissionMode: 'full-access',
  instructions: '内部项目 secret-home',
  providers: [
    {
      id: 'deepseek',
      kind: 'openai',
      displayName: 'DeepSeek 中转',
      baseUrl: 'https://internal.example.com/v1',
      credentialRef: 'provider:deepseek',
      models: [
        {
          id: 'deepseek-chat',
          displayName: 'DeepSeek Chat',
          contextWindow: 128_000,
          maxOutputTokens: 8_192,
          supportsTools: true,
          supportsParallelToolCalls: true,
          supportsReasoning: false,
        },
      ],
    },
  ],
}

const SANDBOX: SandboxStatus = {
  platform: 'darwin',
  mechanism: 'seatbelt',
  policy: { profile: 'workspace-write', network: 'internet' },
  unavailable: 'ask',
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
}

const MCP: McpServerSummary = {
  serverId: 'mcp-1',
  name: 'files',
  kind: 'stdio',
  enabled: true,
  status: 'connected',
  error: { code: 'auth', message: 'token=super-secret-token in /home/alice/tool' },
  toolCount: 3,
  updatedAt: 1,
}

const SECRET = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
const HOME = '/home/alice'

function setup(
  overrides: Omit<Partial<Parameters<typeof createDiagnosticsService>[0]>, 'now'> & {
    readonly now?: (() => number) | undefined
  } = {},
) {
  const written: { path: string; data: Uint8Array }[] = []
  const showSaveDialog = vi.fn(async (name: string) => `/tmp/${name}`)
  const { now, ...rest } = overrides
  const clock = Object.hasOwn(overrides, 'now')
    ? now
    : () => new Date('2026-12-10T12:00:00Z').getTime()
  const service = createDiagnosticsService({
    getAppInfo: () => APP_INFO,
    getSettings: () => SETTINGS,
    getSandboxStatus: async () => SANDBOX,
    listMcpServers: () => ({ servers: [MCP] }),
    storageStats: () => ({
      sessionCount: 12,
      eventCount: 345,
      databaseBytes: 9_000,
      schemaVersion: 36,
      migrations: [{ version: 36, name: 'session-view-snapshots' }],
    }),
    logsDir: '/logs',
    homeDir: HOME,
    knownSecrets: () => [SECRET],
    runtimeSnapshot: () => ({
      rssMB: 120,
      processes: [{ pid: 1, type: 'Browser', memoryMB: 10, cpuPercent: 1, path: `${HOME}/app` }],
      secret: SECRET,
    }),
    platform: 'darwin',
    arch: 'arm64',
    osVersion: '15.0',
    chromiumVersion: '140.0.0.0',
    hardwareAcceleration: true,
    showSaveDialog,
    writeFile: (path, data) => written.push({ path, data }),
    revealPath: vi.fn(),
    ...(clock === undefined ? {} : { now: clock }),
    ...rest,
  })
  return { service, written, showSaveDialog }
}

const unzip = (data: Uint8Array) =>
  Object.fromEntries(
    Object.entries(unzipSync(data)).map(([name, bytes]) => [name, strFromU8(bytes)]),
  )

describe('createDiagnosticsService', () => {
  it('writes the documented entries and strips credentials and home paths', async () => {
    const { service, written, showSaveDialog } = setup({
      // 日志文件读取通过注入的 read 不便于替换；这里让目录不存在，跳过日志。
      logsDir: '/definitely-missing-logs',
    })
    const result = await service.exportDiagnostics({ includeLogs: false })
    expect(result).toMatchObject({ cancelled: false, bytes: expect.any(Number) })
    expect(showSaveDialog).toHaveBeenCalledWith('cairn-diagnostics-0.2.0-2026-12-10.zip')
    expect(written).toHaveLength(1)
    expect(written[0]!.path).toBe('/tmp/cairn-diagnostics-0.2.0-2026-12-10.zip')

    const files = unzip(written[0]!.data)
    expect(Object.keys(files).sort()).toEqual([
      'app.json',
      'mcp.json',
      'runtime.json',
      'sandbox.json',
      'settings.json',
      'storage.json',
    ])
    expect(JSON.parse(files['app.json']!)).toMatchObject({
      version: '0.2.0',
      chromiumVersion: '140.0.0.0',
      platform: 'darwin',
      locale: 'zh-CN',
      hardwareAcceleration: true,
    })
    const settings = JSON.parse(files['settings.json']!)
    expect(settings.providers).toEqual([
      { id: 'deepseek', kind: 'openai', models: ['deepseek-chat'] },
    ])
    expect(files['settings.json']).not.toContain('baseUrl')
    expect(files['settings.json']).not.toContain('internal.example.com')
    expect(files['settings.json']).not.toContain('credentialRef')
    expect(files['settings.json']).not.toContain('instructions')
    expect(JSON.parse(files['mcp.json']!).servers[0]).not.toHaveProperty('error')
    const all = Object.values(files).join('\n')
    expect(all).not.toContain(SECRET)
    expect(all).not.toContain(HOME)
    expect(all).not.toContain('internal.example.com')
    expect(all).not.toContain('super-secret-token')
  })

  it('can include logs and redacts them again', async () => {
    const logsDir = mkdtempSync(join(tmpdir(), 'cairn-diagnostics-logs-'))
    writeFileSync(join(logsDir, 'main.log'), `${SECRET}\nline two\n`)
    writeFileSync(join(logsDir, 'host.log'), `host ${HOME}\n`)
    const { service, written } = setup({ logsDir })
    const result = await service.exportDiagnostics({ includeLogs: true })
    expect(result.cancelled).toBe(false)
    const files = unzip(written[0]!.data)
    expect(files['logs/main.log']).toBeDefined()
    expect(files['logs/host.log']).toBeDefined()
    expect(files['logs/main.log']).not.toContain(SECRET)
    expect(files['logs/host.log']).not.toContain(HOME)
  })

  it('omits git info when unavailable and skips missing logs', async () => {
    const { service, written } = setup({
      getAppInfo: () => ({ ...APP_INFO, git: undefined }),
      logsDir: '/definitely-missing-logs',
    })
    await service.exportDiagnostics({ includeLogs: true })
    const files = unzip(written[0]!.data)
    expect(JSON.parse(files['app.json']!)).not.toHaveProperty('git')
    expect(files['logs/main.log']).toBeUndefined()
  })

  it('falls back to the real clock when no clock is injected', async () => {
    const { service, written } = setup({ now: undefined })
    const result = await service.exportDiagnostics({ includeLogs: false })
    expect(result.cancelled).toBe(false)
    expect(written).toHaveLength(1)
  })

  it('returns cancelled without writing when the dialog is dismissed', async () => {
    const { service, written } = setup({ showSaveDialog: async () => undefined })
    await expect(service.exportDiagnostics({})).resolves.toEqual({ cancelled: true })
    expect(written).toEqual([])
  })

  it('reveals the last exported file only', async () => {
    const revealPath = vi.fn()
    const { service } = setup({ revealPath })
    await service.revealDiagnostics()
    expect(revealPath).not.toHaveBeenCalled()
    await service.exportDiagnostics({ includeLogs: false })
    await service.revealDiagnostics()
    expect(revealPath).toHaveBeenCalledWith('/tmp/cairn-diagnostics-0.2.0-2026-12-10.zip')
  })
})

describe('readLogTail', () => {
  it('drops the first partial line and handles missing files', () => {
    expect(readLogTail('/x', 10, () => 'partial\nfull line\n')).toBe('full line\n')
    expect(readLogTail('/x', 10, () => '')).toBe('')
    expect(
      readLogTail('/x', 10, () => {
        throw new Error('missing')
      }),
    ).toBeUndefined()
  })

  it('reads the real tail of a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-tail-'))
    const file = join(dir, 'main.log')
    writeFileSync(file, 'first\nsecond\nthird\n')
    expect(readLogTail(file, 7)).toBe('third\n')
    writeFileSync(file, 'no-newline')
    expect(readLogTail(file, 100)).toBe('no-newline')
    writeFileSync(file, '')
    expect(readLogTail(file, 100)).toBe('')
  })
})

describe('databaseSize', () => {
  it('returns undefined for missing files', () => {
    expect(databaseSize('/definitely/missing/db')).toBeUndefined()
  })

  it('returns the file size', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-db-size-'))
    const file = join(dir, 'cairn.db')
    writeFileSync(file, '12345')
    expect(databaseSize(file)).toBe(5)
  })
})

describe('createDiagnosticsService update.json & safeMode redaction', () => {
  it('exports update.json and safeMode in app.json with homeDir and secrets redacted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-diag-update-'))
    const outZip = join(dir, 'diag.zip')
    const fakeHome = '/Users/alice-secret'
    const fakeKey = 'sk-test-secret-123456'

    const svc = createDiagnosticsService({
      getAppInfo: () => APP_INFO,
      getSettings: () =>
        ({
          locale: 'zh-CN',
          theme: 'system',
          permissionMode: 'ask',
          shell: 'zsh',
          providers: [],
          mcpServers: [],
          mcpAutoConnect: true,
        }) as never,
      getSandboxStatus: async () => ({ available: true }) as never,
      listMcpServers: () => ({ servers: [] }),
      storageStats: () => ({ sessionCount: 0, eventCount: 0, schemaVersion: 36, migrations: [] }),
      logsDir: dir,
      homeDir: fakeHome,
      knownSecrets: () => [fakeKey],
      runtimeSnapshot: () => ({}),
      platform: 'darwin',
      arch: 'arm64',
      osVersion: '15.0',
      chromiumVersion: '134.0',
      hardwareAcceleration: true,
      safeMode: () => ({
        enabled: true,
        reason: 'crash_loop',
        recentCrashCount: 3,
        disabledServices: ['gpu'],
      }),
      getUpdateStatus: () => ({
        phase: 'error',
        currentVersion: '0.2.2',
        channel: 'beta',
        enabled: true,
        autoCheck: true,
        installable: false,
        signatureVerified: false,
        requiresRestart: false,
        lastCheckedAt: '2026-12-15T00:00:00Z',
        availableVersion: '0.3.0',
        disabledReason: 'update.not_packaged',
        blockedReason: 'update.busy',
        backupPath: `${fakeHome}/Library/Application Support/Cairn/backups/update-1`,
        error: {
          code: 'update.network',
          message: `failed at ${fakeHome}/tmp with ${fakeKey}`,
          retryable: true,
        },
      }),
      showSaveDialog: async () => outZip,
      writeFile: (p, data) => writeFileSync(p, data),
      revealPath: () => undefined,
    })

    const res = await svc.exportDiagnostics({ includeLogs: false })
    expect(res.cancelled).toBe(false)
    const files = unzipSync(readFileSync(outZip))
    const appJson = strFromU8(files['app.json']!)
    const updateJson = strFromU8(files['update.json']!)
    expect(JSON.parse(appJson).safeMode).toEqual({
      enabled: true,
      reason: 'crash_loop',
      recentCrashCount: 3,
      disabledServices: ['gpu'],
    })
    expect(updateJson).not.toContain(fakeHome)
    expect(updateJson).not.toContain(fakeKey)
    expect(JSON.parse(updateJson).phase).toBe('error')
    expect(JSON.parse(updateJson).error.code).toBe('update.network')

    // Also cover minimal UpdateStatus (all optional fields undefined)
    const minimalZip = join(dir, 'diag-min.zip')
    const svcMin = createDiagnosticsService({
      getAppInfo: () => APP_INFO,
      getSettings: () =>
        ({
          locale: 'zh-CN',
          theme: 'system',
          permissionMode: 'ask',
          shell: 'zsh',
          providers: [],
          mcpServers: [],
          mcpAutoConnect: true,
        }) as never,
      getSandboxStatus: async () => ({ available: true }) as never,
      listMcpServers: () => ({ servers: [] }),
      storageStats: () => ({ sessionCount: 0, eventCount: 0, schemaVersion: 36, migrations: [] }),
      logsDir: dir,
      homeDir: fakeHome,
      knownSecrets: () => [],
      runtimeSnapshot: () => ({}),
      platform: 'darwin',
      arch: 'arm64',
      osVersion: '15.0',
      chromiumVersion: '134.0',
      hardwareAcceleration: true,
      getUpdateStatus: () => ({
        phase: 'idle',
        currentVersion: '0.2.2',
        channel: 'beta',
        enabled: true,
        autoCheck: true,
        installable: false,
        signatureVerified: false,
        requiresRestart: false,
      }),
      showSaveDialog: async () => minimalZip,
      writeFile: (p, data) => writeFileSync(p, data),
      revealPath: () => undefined,
    })
    await svcMin.exportDiagnostics({ includeLogs: false })
    const minFiles = unzipSync(readFileSync(minimalZip))
    expect(JSON.parse(strFromU8(minFiles['update.json']!)).phase).toBe('idle')
  })
})
