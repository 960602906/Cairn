import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { directoryUsage, mingitEnv, mingitLayout, verifyBundledGit } from './bundled-git.mjs'

describe('mingitLayout', () => {
  it('prefers ucrt64 and falls back to mingw64', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mingit-layout-'))
    mkdirSync(path.join(root, 'mingw64', 'bin'), { recursive: true })
    const mingw = mingitLayout(root)
    expect(mingw.binary).toContain(`${path.sep}mingw64${path.sep}bin${path.sep}git.exe`)

    const ucrt = mkdtempSync(path.join(tmpdir(), 'mingit-ucrt-'))
    mkdirSync(path.join(ucrt, 'ucrt64', 'bin'), { recursive: true })
    mkdirSync(path.join(ucrt, 'mingw64', 'bin'), { recursive: true })
    const preferred = mingitLayout(ucrt)
    expect(preferred.binary).toContain(`${path.sep}ucrt64${path.sep}bin${path.sep}git.exe`)
  })
})

describe('directoryUsage', () => {
  it('counts nested files and bytes', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mingit-usage-'))
    mkdirSync(path.join(root, 'nested'), { recursive: true })
    writeFileSync(path.join(root, 'a.txt'), 'aa')
    writeFileSync(path.join(root, 'nested', 'b.txt'), 'bbb')
    expect(directoryUsage(root)).toEqual({ files: 2, bytes: 5 })
  })
})

describe('verifyBundledGit', () => {
  it('rejects unexpected git versions from the runner', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mingit-bad-version-'))
    mkdirSync(path.join(root, 'ucrt64', 'bin'), { recursive: true })
    writeFileSync(path.join(root, 'ucrt64', 'bin', 'git.exe'), 'stub')
    expect(() =>
      verifyBundledGit(root, {
        run: () => 'git version 1.0.0',
      }),
    ).toThrow(/unexpected bundled git version/)
  })
  it('filters inherited GIT_ variables and uses an injected runner', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mingit-verify-'))
    mkdirSync(path.join(root, 'ucrt64', 'bin'), { recursive: true })
    writeFileSync(path.join(root, 'ucrt64', 'bin', 'git.exe'), 'stub')
    const seenEnv: Record<string, string>[] = []
    const result = verifyBundledGit(root, {
      base: { GIT_FOO: 'drop-me', PATH: '/usr/bin', HOME: '/home/me' },
      run: (_file, args, options) => {
        seenEnv.push({ ...options.env })
        if (args[0] === '--version') return 'git version 2.56.0.windows.4'
        if (args.includes('checkout')) {
          writeFileSync(path.join(options.cwd, 'a.txt'), 'one\n')
          return ''
        }
        if (args.includes('rev-parse')) return 'a'.repeat(40)
        if (args.includes('cat-file')) return 'tree deadbeef\n'
        if (args.includes('diff')) return ' a.txt | 1 +\n'
        return ''
      },
    })
    expect(result.version).toContain('2.56.0')
    expect(seenEnv[0]?.GIT_FOO).toBeUndefined()
    expect(seenEnv[0]?.HOME).toBe('/home/me')
  })
})

describe('mingitEnv', () => {
  it('builds PATH for bundled git on Windows and without inherited PATH', () => {
    const layout = {
      binDir: 'C:\\git\\bin',
      execPath: 'C:\\git\\libexec',
      templateDir: 'C:\\git\\templates',
    }
    expect(mingitEnv(layout, { PATH: 'C:\\existing' }, 'win32').PATH).toBe(
      'C:\\git\\bin;C:\\existing',
    )
    expect(mingitEnv(layout, {}, 'linux').PATH).toBe('C:\\git\\bin')
    expect(mingitEnv(layout, {}, 'win32').GIT_EXEC_PATH).toBe(layout.execPath)
  })
})
