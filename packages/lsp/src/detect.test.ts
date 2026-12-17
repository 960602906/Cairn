import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { detectLanguageServer, detectLanguageServerForGroup, languageForFile } from './detect.js'

describe('detectLanguageServer fallbacks', () => {
  it('detects clangd for C and C++ source files from PATH', () => {
    const clangd = path.join('/bin', 'clangd')
    expect(
      detectLanguageServer('/repo', '/repo/main.cpp', {
        exists: (p) => p === clangd,
        envPath: '/bin',
      })?.displayName,
    ).toBe('clangd')
    expect(
      detectLanguageServer('/repo', '/repo/header.h', {
        exists: (p) => p === clangd,
        envPath: '/bin',
      })?.languageId,
    ).toBe('c')
  })

  it('maps additional source extensions to language ids', () => {
    expect(languageForFile('file.mts')?.languageId).toBe('typescript')
    expect(languageForFile('file.cjs')?.languageId).toBe('javascript')
    expect(languageForFile('file.hpp')?.languageId).toBe('cpp')
    expect(languageForFile('file.cxx')?.languageId).toBe('cpp')
  })

  it('prefers a workspace-local typescript-language-server binary', () => {
    const local = path.join(
      '/repo',
      'node_modules',
      '.bin',
      process.platform === 'win32'
        ? 'typescript-language-server.cmd'
        : 'typescript-language-server',
    )
    expect(
      detectLanguageServer('/repo', '/repo/src/app.ts', {
        exists: (p) => p === local,
        envPath: '',
      })?.command,
    ).toBe(local)
  })

  it('detects clangd and rust-analyzer from PATH', () => {
    const clangd = path.join('/bin', 'clangd')
    const ra = path.join('/bin', 'rust-analyzer')
    expect(
      detectLanguageServer('/repo', '/repo/main.c', {
        exists: (p) => p === clangd,
        envPath: '/bin',
      })?.displayName,
    ).toBe('clangd')
    expect(
      detectLanguageServer('/repo', '/repo/lib.rs', {
        exists: (p) => p === ra,
        envPath: '/bin',
      })?.displayName,
    ).toBe('rust-analyzer')
  })

  it('skips empty PATH segments and falls back to later Python servers', () => {
    const pylsp = path.join('/bin', 'pylsp')
    expect(
      detectLanguageServer('/repo', '/repo/app.py', {
        exists: (p) => p === pylsp,
        envPath: ['', '/other', '/bin'].join(path.delimiter),
      }),
    ).toMatchObject({ displayName: 'pylsp', command: pylsp })
  })

  it('returns undefined for unsupported files and empty PATH entries', () => {
    expect(
      detectLanguageServer('/repo', '/repo/notes.md', { exists: () => true, envPath: '/bin' }),
    ).toBeUndefined()
    expect(
      detectLanguageServer('/repo', '/repo/main.go', { exists: () => false, envPath: '' }),
    ).toBeUndefined()
    expect(
      detectLanguageServer('/repo', '/repo/main.go', { exists: () => false, envPath: '::' }),
    ).toBeUndefined()
  })

  it('falls back to PATH and later candidates', () => {
    const tsGlobal = path.join('/usr/local/bin', 'typescript-language-server')
    expect(
      detectLanguageServer('/repo', '/repo/src/app.ts', {
        exists: (p) => p === tsGlobal,
        envPath: ['/usr/bin', '', '/usr/local/bin'].join(path.delimiter),
      }),
    ).toMatchObject({
      displayName: 'typescript-language-server',
      command: tsGlobal,
      args: ['--stdio'],
      languageGroup: 'typescript',
    })

    const pylsp = path.join('/bin', 'pylsp')
    expect(
      detectLanguageServer('/repo', '/repo/app.py', {
        exists: (p) => p === pylsp,
        envPath: '/bin',
      }),
    ).toMatchObject({ displayName: 'pylsp', command: pylsp, args: [] })
  })

  it('uses real PATH lookups when dependencies are omitted', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-lsp-detect-'))
    const originalPath = process.env['PATH']
    try {
      const bin = path.join(dir, process.platform === 'win32' ? 'gopls.exe' : 'gopls')
      writeFileSync(bin, '')
      process.env['PATH'] = dir
      expect(detectLanguageServer(dir, path.join(dir, 'main.go'))).toMatchObject({
        displayName: 'gopls',
        command: bin,
      })
    } finally {
      if (originalPath === undefined) delete process.env['PATH']
      else process.env['PATH'] = originalPath
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  })

  it('uses Windows executable suffixes when running on win32', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const localBin = path.join('/repo', 'node_modules', '.bin', 'typescript-language-server.cmd')
      expect(
        detectLanguageServer('/repo', '/repo/src/app.ts', {
          exists: (p) => p === localBin,
          envPath: '/bin',
        })?.command,
      ).toBe(localBin)

      const goExe = path.join('/bin', 'gopls.exe')
      expect(
        detectLanguageServer('/repo', '/repo/main.go', {
          exists: (p) => p === goExe,
          envPath: '/bin',
        })?.command,
      ).toBe(goExe)
    } finally {
      if (descriptor !== undefined) Object.defineProperty(process, 'platform', descriptor)
    }
  })

  it('uses fallback c-cpp language metadata when extension lookup does not match the group', () => {
    const clangd = path.join('/bin', 'clangd')
    const valuesSpy = vi.spyOn(Object, 'values').mockReturnValue([])
    try {
      expect(
        detectLanguageServerForGroup('/repo', 'c-cpp', {
          exists: (p) => p === clangd,
          envPath: '/bin',
        }),
      ).toMatchObject({ languageId: 'c', languageGroup: 'c-cpp', command: clangd })
    } finally {
      valuesSpy.mockRestore()
    }
  })

  it('uses fallback non-c-cpp language metadata when extension lookup does not match the group', () => {
    const gopls = path.join('/bin', 'gopls')
    const valuesSpy = vi.spyOn(Object, 'values').mockReturnValue([])
    try {
      expect(
        detectLanguageServerForGroup('/repo', 'go', {
          exists: (p) => p === gopls,
          envPath: '/bin',
        }),
      ).toMatchObject({ languageId: 'go', languageGroup: 'go', command: gopls })
    } finally {
      valuesSpy.mockRestore()
    }
  })

  it('assigns c-cpp language id when detecting clangd by group hint', () => {
    const clangd = path.join('/bin', 'clangd')
    expect(
      detectLanguageServerForGroup('/repo', 'c-cpp', {
        exists: (p) => p === clangd,
        envPath: '/bin',
      }),
    ).toMatchObject({ languageId: 'c', languageGroup: 'c-cpp', displayName: 'clangd' })
  })

  it('skips files without a known language mapping', () => {
    expect(detectLanguageServer('/repo', '/repo/module.unknownext')).toBeUndefined()
  })

  it('resolves language group hints and rejects unknown groups', () => {
    expect(detectLanguageServerForGroup('/repo', 'not-a-language')).toBeUndefined()
    const gopls = path.join('/bin', 'gopls')
    expect(
      detectLanguageServerForGroup('/repo', 'go', {
        exists: (p) => p === gopls,
        envPath: '/bin',
      }),
    ).toMatchObject({ displayName: 'gopls', languageGroup: 'go' })
    expect(
      detectLanguageServerForGroup('/repo', 'c-cpp', { exists: () => false, envPath: '' }),
    ).toBeUndefined()
    expect(
      detectLanguageServerForGroup('/repo', 'typescript', {
        exists: () => false,
        envPath: '',
      }),
    ).toBeUndefined()
  })
})
