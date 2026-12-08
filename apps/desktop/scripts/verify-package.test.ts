import type { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FuseState, FuseV1Options } from '@electron/fuses'
import { createPackage } from '@electron/asar'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_SMOKE_SKILL } from './builtin-skill.mjs'
import {
  findUnpackedApp,
  errorMessage,
  main,
  unpackedDirectoryName,
  verifyFuses,
  verifyPackage,
} from './verify-package.mjs'

const directories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'cairn-verify-package-test-'))
  directories.push(directory)
  return directory
}

function write(file: string, content = ''): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

interface FixtureOptions {
  readonly unpackedDirectory?: 'win-unpacked' | 'linux-unpacked'
  readonly asarFiles?: Readonly<Record<string, string>>
  readonly removeAsarFiles?: readonly string[]
  readonly omitNative?: boolean
  readonly manifestVersion?: string
  readonly desktopVersion?: string
  readonly omitAsar?: boolean
  readonly extraUnpacked?: Readonly<Record<string, string>>
}

interface Fixture {
  readonly root: string
  readonly desktopRoot: string
  readonly outputDir: string
  readonly directory: string
  readonly executable: string
  readonly resources: string
  readonly appAsar: string
  readonly unpacked: string
}

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const root = temporaryDirectory()
  const desktopRoot = path.join(root, 'desktop')
  const outputDir = path.join(root, 'dist')
  const directory = path.join(outputDir, options.unpackedDirectory ?? 'win-unpacked')
  const resources = path.join(directory, 'resources')
  const appAsar = path.join(resources, 'app.asar')
  const unpacked = path.join(resources, 'app.asar.unpacked')
  const executable = path.join(directory, 'Cairn.exe')
  const version = options.manifestVersion ?? '0.1.0'
  write(
    path.join(desktopRoot, 'package.json'),
    JSON.stringify({ name: '@cairn/desktop', version: options.desktopVersion ?? '0.1.0' }),
  )
  write(executable, 'exe')
  write(path.join(resources, 'skills', BUILTIN_SMOKE_SKILL, 'SKILL.md'), '# Built-in\n')
  write(path.join(resources, 'git/LICENSE.txt'), 'GPLv2\n')
  write(path.join(resources, 'git/ucrt64/bin/git.exe'), 'git')
  write(
    path.join(resources, 'app-update.yml'),
    'provider: generic\nurl: https://updates.invalid/cairn/\n',
  )

  const asarFiles: Record<string, string> = {
    'out/main/index.js': '',
    'out/main/startup.js': '',
    'out/main/agent-host.js': '',
    'out/preload/index.cjs': '',
    'out/renderer/index.html': '<html></html>',
    'out/bin/rg.exe': '',
    'out/build-info.json': JSON.stringify({ version }),
    'out/THIRD_PARTY_NOTICES.txt': 'notices',
    'package.json': JSON.stringify({
      name: '@cairn/desktop',
      version,
      devDependencies: { electron: '45.2.1' },
    }),
    ...options.asarFiles,
  }
  for (const removed of options.removeAsarFiles ?? []) delete asarFiles[removed]
  const asarSource = path.join(root, 'asar-source')
  for (const [relative, content] of Object.entries(asarFiles)) {
    write(path.join(asarSource, relative), content)
  }
  if (options.omitAsar !== true) await createPackage(asarSource, appAsar)

  write(path.join(unpacked, 'out/bin/rg.exe'), '')
  write(path.join(unpacked, 'node_modules/better-sqlite3/prebuilds/win32-x64.node'), 'sqlite')
  write(path.join(unpacked, 'node_modules/koffi/index.js'), '')
  write(path.join(unpacked, 'node_modules/koffi/src/koffi/index.js'), '')
  write(path.join(unpacked, 'node_modules/koffi/index.cjs'), '')
  write(path.join(unpacked, 'node_modules/koffi/src/koffi/index.cjs'), '')
  if (options.omitNative !== true) {
    write(
      path.join(unpacked, 'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node'),
      'koffi',
    )
    write(path.join(unpacked, 'node_modules/node-pty/prebuilds/win32-x64/pty.node'), 'pty')
  }
  for (const [relative, content] of Object.entries(options.extraUnpacked ?? {})) {
    write(path.join(unpacked, relative), content)
  }
  return {
    root,
    desktopRoot,
    outputDir,
    directory,
    executable,
    resources,
    appAsar,
    unpacked,
  }
}

interface MacFixture {
  readonly desktopRoot: string
  readonly outputDir: string
  readonly runner: typeof spawnSync
}

async function macFixture(): Promise<MacFixture> {
  const root = temporaryDirectory()
  const appRoot = path.join(root, 'mac-arm64/Cairn.app')
  const resources = path.join(appRoot, 'Contents/Resources')
  const unpacked = path.join(resources, 'app.asar.unpacked')
  const asarSource = path.join(root, 'asar-source')
  for (const [relative, content] of Object.entries({
    'out/main/index.js': '',
    'out/main/startup.js': '',
    'out/main/agent-host.js': '',
    'out/preload/index.cjs': '',
    'out/renderer/index.html': '<html></html>',
    'out/bin/rg': '',
    'out/build-info.json': JSON.stringify({ version: '0.1.0' }),
    'out/THIRD_PARTY_NOTICES.txt': 'notices',
    'package.json': JSON.stringify({ name: '@cairn/desktop', version: '0.1.0' }),
  })) {
    write(path.join(asarSource, relative), content)
  }
  await createPackage(asarSource, path.join(resources, 'app.asar'))
  write(path.join(appRoot, 'Contents/MacOS/Cairn'), 'mach-o')
  write(path.join(resources, 'skills', BUILTIN_SMOKE_SKILL, 'SKILL.md'), '# Built-in\n')
  write(
    path.join(resources, 'app-update.yml'),
    'provider: generic\nurl: https://updates.invalid/cairn/\n',
  )
  write(path.join(unpacked, 'out/bin/rg'), '')
  write(path.join(unpacked, 'node_modules/better-sqlite3/prebuilds/darwin-arm64.node'), 'sqlite')
  for (const relative of [
    'node_modules/koffi/index.js',
    'node_modules/koffi/src/koffi/index.js',
    'node_modules/koffi/index.cjs',
    'node_modules/koffi/src/koffi/index.cjs',
  ]) {
    write(path.join(unpacked, relative), '')
  }
  write(
    path.join(unpacked, 'node_modules/@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node'),
    'koffi',
  )
  write(path.join(unpacked, 'node_modules/node-pty/prebuilds/darwin-arm64/pty.node'), 'pty')
  const macHelper = path.join(unpacked, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper')
  write(macHelper, 'helper')
  chmodSync(macHelper, 0o755)
  write(path.join(root, 'desktop/package.json'), JSON.stringify({ version: '0.1.0' }))
  const runner = vi.fn((command: string) => ({
    status: 0,
    signal: null,
    output: [],
    pid: 1,
    stdout: /rg$/.test(command) ? 'ripgrep 15.0.0 (rev 3a612f88b8)\n' : '',
    stderr: '',
  })) as unknown as typeof spawnSync
  return { desktopRoot: path.join(root, 'desktop'), outputDir: root, runner }
}

async function linuxFixture(): Promise<Fixture> {
  const app = await fixture({
    unpackedDirectory: 'linux-unpacked',
    asarFiles: { 'out/bin/rg': '' },
  })
  const directory = app.directory
  write(path.join(directory, 'cairn'), '')
  const prebuilds = path.join(
    directory,
    'resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds',
  )
  renameSync(path.join(prebuilds, 'win32-x64.node'), path.join(prebuilds, 'linux-x64.node'))
  renameSync(
    path.join(directory, 'resources/app.asar.unpacked/out/bin/rg.exe'),
    path.join(directory, 'resources/app.asar.unpacked/out/bin/rg'),
  )
  // Linux 沙箱包装器（ADR-0054）：打包产物必须包含可运行的 helper
  write(path.join(directory, 'resources/app.asar.unpacked/out/bin/cairn-linux-sandbox'), 'ELF')
  write(
    path.join(
      directory,
      'resources/app.asar.unpacked/node_modules/node-pty/build/Release/pty.node',
    ),
    'pty',
  )
  const linuxHelper = path.join(
    directory,
    'resources/app.asar.unpacked/node_modules/node-pty/build/Release/spawn-helper',
  )
  write(linuxHelper, 'helper')
  chmodSync(linuxHelper, 0o755)
  return {
    ...app,
    directory,
    executable: path.join(directory, 'cairn'),
    resources: path.join(directory, 'resources'),
    appAsar: path.join(directory, 'resources/app.asar'),
    unpacked: path.join(directory, 'resources/app.asar.unpacked'),
  }
}

function successfulRunner(): typeof spawnSync {
  return vi.fn((command: string) => {
    if (/rg(?:\.exe)?$/i.test(command)) {
      return {
        status: 0,
        signal: null,
        output: [],
        pid: 1,
        stdout: 'ripgrep 15.0.0 (rev 3a612f88b8)\n',
        stderr: '',
      }
    }
    if (/git\.exe$/i.test(command)) {
      return {
        status: 0,
        signal: null,
        output: [],
        pid: 1,
        stdout: 'git version 2.56.0.windows.4\n',
        stderr: '',
      }
    }
    if (/cairn-linux-sandbox$/i.test(command)) {
      return {
        status: 0,
        signal: null,
        output: [],
        pid: 1,
        stdout: '{"landlockAbi":4,"seccomp":true}\n',
        stderr: '',
      }
    }
    return { status: 0, signal: null, output: [], pid: 1, stdout: '', stderr: '' }
  }) as unknown as typeof spawnSync
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('unpacked directory lookup', () => {
  it('uses electron-builder output names per platform', () => {
    expect(unpackedDirectoryName('win32')).toBe('win-unpacked')
    expect(unpackedDirectoryName('darwin')).toBe('mac')
    expect(unpackedDirectoryName('darwin', 'arm64')).toBe('mac-arm64')
    expect(unpackedDirectoryName('linux')).toBe('linux-unpacked')
  })

  it('finds Windows, macOS and Linux executables', () => {
    const output = temporaryDirectory()
    write(path.join(output, 'win-unpacked/Cairn.exe'))
    expect(findUnpackedApp({ outputDir: output, platform: 'win32' })).toEqual({
      directory: path.join(output, 'win-unpacked'),
      executable: path.join(output, 'win-unpacked/Cairn.exe'),
    })

    write(path.join(output, 'mac/Cairn.app/Contents/MacOS/Cairn'))
    expect(findUnpackedApp({ outputDir: output, platform: 'darwin' }).executable).toBe(
      path.join(output, 'mac/Cairn.app/Contents/MacOS/Cairn'),
    )

    write(path.join(output, 'linux-unpacked/cairn'))
    expect(findUnpackedApp({ outputDir: output, platform: 'linux' }).executable).toBe(
      path.join(output, 'linux-unpacked/cairn'),
    )
  })

  it('reports a missing packaged application', () => {
    const output = temporaryDirectory()
    expect(() => findUnpackedApp({ outputDir: output, platform: 'win32' })).toThrow(
      `packaged application was not found in ${path.join(output, 'win-unpacked')}`,
    )
  })
})

describe('verifyFuses', () => {
  const expectedWire = {
    [FuseV1Options.RunAsNode]: FuseState.DISABLE,
    [FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
    [FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
    [FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: FuseState.ENABLE,
  }

  it('accepts the expected fuse states', async () => {
    await expect(verifyFuses('Cairn.exe', async () => expectedWire)).resolves.toEqual([])
  })

  it('reports mismatched and unreadable fuse wires', async () => {
    await expect(
      verifyFuses('Cairn.exe', async () => ({
        ...expectedWire,
        [FuseV1Options.RunAsNode]: FuseState.ENABLE,
      })),
    ).resolves.toEqual(['fuse is not runAsNode disabled: 49'])
    await expect(
      verifyFuses('Cairn.exe', async () => {
        throw new Error('not an Electron executable')
      }),
    ).resolves.toEqual(['cannot read Electron fuses: not an Electron executable'])
    await expect(
      verifyFuses('Cairn.exe', async () => {
        throw 'bad wire'
      }),
    ).resolves.toEqual(['cannot read Electron fuses: bad wire'])
  })
})

describe('errorMessage', () => {
  it('handles both Error and non-Error values', () => {
    expect(errorMessage(new Error('failed'))).toBe('failed')
    expect(errorMessage('failed as text')).toBe('failed as text')
  })
})

describe('verifyPackage', () => {
  it('accepts a complete unpacked application', async () => {
    const app = await fixture()
    await expect(
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'win32',
        arch: 'x64',
        runner: successfulRunner(),
        readFuses: async () => [],
        minimumInstallerBytes: 0,
      }),
    ).resolves.toEqual([])
  })

  it('requires an electron-updater config with a public read-only source', async () => {
    const missing = await fixture()
    rmSync(path.join(missing.resources, 'app-update.yml'))
    const missingProblems = await verifyPackage({
      desktopRoot: missing.desktopRoot,
      outputDir: missing.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(missingProblems).toContain(
      `missing app-update.yml: ${path.join(missing.resources, 'app-update.yml')}`,
    )

    const invalid = await fixture()
    write(path.join(invalid.resources, 'app-update.yml'), 'provider: s3\nurl: http://insecure\n')
    const invalidProblems = await verifyPackage({
      desktopRoot: invalid.desktopRoot,
      outputDir: invalid.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(invalidProblems).toContain('app-update.yml uses an unsupported provider: s3')

    const github = await fixture()
    write(
      path.join(github.resources, 'app-update.yml'),
      'provider: github\nowner: 960602906\nrepo: Cairn\n',
    )
    const githubProblems = await verifyPackage({
      desktopRoot: github.desktopRoot,
      outputDir: github.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(githubProblems.filter((problem) => problem.includes('app-update.yml'))).toEqual([])

    const incomplete = await fixture()
    write(path.join(incomplete.resources, 'app-update.yml'), 'provider: github\nowner: 960602906\n')
    const incompleteProblems = await verifyPackage({
      desktopRoot: incomplete.desktopRoot,
      outputDir: incomplete.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(incompleteProblems).toContain('app-update.yml GitHub provider is missing owner or repo')
  })

  it('returns the lookup error when no packaged application exists', async () => {
    const app = await fixture()
    rmSync(app.executable)
    await expect(
      verifyPackage({ desktopRoot: app.desktopRoot, outputDir: app.outputDir, platform: 'win32' }),
    ).resolves.toEqual([
      `packaged application was not found in ${path.join(app.outputDir, 'win-unpacked')}; run \`pnpm package:dir\` first`,
    ])
  })

  it('reports missing asar, skills and required asar entries', async () => {
    const missingAsar = await fixture({ omitAsar: true })
    rmSync(path.join(missingAsar.resources, 'skills'), { recursive: true, force: true })
    const problems = await verifyPackage({
      desktopRoot: missingAsar.desktopRoot,
      outputDir: missingAsar.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        `missing app.asar: ${missingAsar.appAsar}`,
        `missing resources/skills: ${path.join(
          missingAsar.resources,
          'skills',
          BUILTIN_SMOKE_SKILL,
          'SKILL.md',
        )}`,
      ]),
    )

    const incomplete = await fixture({ removeAsarFiles: ['out/build-info.json'] })
    const incompleteProblems = await verifyPackage({
      desktopRoot: incomplete.desktopRoot,
      outputDir: incomplete.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(incompleteProblems).toEqual(
      expect.arrayContaining([
        'app.asar is missing out/build-info.json',
        expect.stringContaining('cannot read out/build-info.json:'),
      ]),
    )
  })

  it('rejects source maps, tests and development content in asar', async () => {
    const app = await fixture({
      asarFiles: {
        'out/main/index.js.map': '{}',
        'out/main/index.test.js': '',
        'src/main/secret.ts': '',
        'e2e/secret.ts': '',
        'spikes/secret.ts': '',
        'node_modules/react/index.js': '',
      },
    })
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        'app.asar contains a source map: out/main/index.js.map',
        'app.asar contains a test file: out/main/index.test.js',
        'app.asar contains development content: src/main/secret.ts',
        'app.asar contains development content: e2e/secret.ts',
        'app.asar contains development content: spikes/secret.ts',
        'app.asar contains development content: node_modules/react/index.js',
      ]),
    )
  })

  it('requires a trimmed, runnable bundled MinGit', async () => {
    const missing = await fixture()
    rmSync(path.join(missing.resources, 'git'), { recursive: true, force: true })
    const missingProblems = await verifyPackage({
      desktopRoot: missing.desktopRoot,
      outputDir: missing.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(missingProblems).toEqual(
      expect.arrayContaining([
        `missing resources/git license: ${path.join(missing.resources, 'git/LICENSE.txt')}`,
        `missing bundled MinGit: ${path.join(missing.resources, 'git/ucrt64/bin/git.exe')}`,
      ]),
    )

    const untrimmed = await fixture()
    for (const forbidden of ['git-remote-http.exe', 'git-remote-https.exe', 'scalar.exe']) {
      write(path.join(untrimmed.resources, 'git/ucrt64/bin', forbidden), '')
    }
    const untrimmedProblems = await verifyPackage({
      desktopRoot: untrimmed.desktopRoot,
      outputDir: untrimmed.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(untrimmedProblems).toEqual(
      expect.arrayContaining([
        'bundled MinGit should not contain git-remote-http.exe',
        'bundled MinGit should not contain git-remote-https.exe',
        'bundled MinGit should not contain scalar.exe',
      ]),
    )

    const broken = await fixture()
    const brokenRunner = vi.fn((command: string) => {
      if (/rg\.exe$/i.test(command)) return { status: 0, stdout: 'ripgrep 15.0.0\n' }
      if (/git\.exe$/i.test(command)) {
        return { status: 1, stdout: '', stderr: 'git failed' }
      }
      return { status: 0, stdout: '', stderr: '' }
    }) as unknown as typeof spawnSync
    const brokenProblems = await verifyPackage({
      desktopRoot: broken.desktopRoot,
      outputDir: broken.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: brokenRunner,
      readFuses: async () => [],
    })
    expect(brokenProblems).toContain('bundled MinGit cannot run: git failed')

    const outdated = await fixture()
    const outdatedRunner = vi.fn((command: string) => {
      if (/rg\.exe$/i.test(command)) return { status: 0, stdout: 'ripgrep 15.0.0\n' }
      if (/git\.exe$/i.test(command)) return { status: 0, stdout: 'git version 2.44.0\n' }
      return { status: 0, stdout: '', stderr: '' }
    }) as unknown as typeof spawnSync
    const outdatedProblems = await verifyPackage({
      desktopRoot: outdated.desktopRoot,
      outputDir: outdated.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: outdatedRunner,
      readFuses: async () => [],
    })
    expect(outdatedProblems).toEqual(
      expect.arrayContaining([expect.stringContaining('bundled MinGit cannot run:')]),
    )
  })

  it('checks manifest version, scripts and development dependencies', async () => {
    const app = await fixture({
      manifestVersion: '9.9.9',
      asarFiles: {
        'package.json': JSON.stringify({
          name: '@cairn/desktop',
          version: '9.9.9',
          scripts: { postinstall: 'echo bad' },
          devDependencies: { electron: '45.2.1', vite: '8.0.0' },
        }),
      },
    })
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        'app.asar version 9.9.9 does not match 0.1.0',
        'app.asar package.json contains scripts',
        'app.asar contains development dependencies: electron, vite',
      ]),
    )
  })

  it('reports invalid manifests and build information', async () => {
    const app = await fixture({
      asarFiles: {
        'package.json': '{',
        'out/build-info.json': '{',
      },
    })
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(
      problems.some((problem) => problem.startsWith('cannot read app.asar/package.json:')),
    ).toBe(true)
    expect(problems.some((problem) => problem.startsWith('cannot read out/build-info.json:'))).toBe(
      true,
    )

    const mismatch = await fixture({
      asarFiles: { 'out/build-info.json': JSON.stringify({ version: '0.0.0' }) },
    })
    await expect(
      verifyPackage({
        desktopRoot: mismatch.desktopRoot,
        outputDir: mismatch.outputDir,
        platform: 'win32',
        arch: 'x64',
        runner: successfulRunner(),
        readFuses: async () => [],
      }),
    ).resolves.toContain('out/build-info.json version does not match app.asar/package.json')
  })

  it('reports missing and unloadable native files', async () => {
    const app = await fixture({ omitNative: true })
    rmSync(path.join(app.unpacked, 'out/bin/rg.exe'))
    rmSync(path.join(app.unpacked, 'node_modules/better-sqlite3/prebuilds/win32-x64.node'))
    for (const file of [
      'node_modules/koffi/index.js',
      'node_modules/koffi/src/koffi/index.js',
      'node_modules/koffi/index.cjs',
      'node_modules/koffi/src/koffi/index.cjs',
    ]) {
      rmSync(path.join(app.unpacked, file))
    }
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        'asarUnpack is missing ripgrep',
        'asarUnpack is missing better-sqlite3 native module',
        'asarUnpack is missing node-pty native module',
        'asarUnpack is missing koffi native module',
        'asarUnpack is missing node_modules/koffi/src/koffi/index.js',
      ]),
    )
  })

  it.skipIf(process.platform === 'win32')(
    'rejects non-executable node-pty spawn-helper on macOS',
    async () => {
      const app = await macFixture()
      const helper = path.join(
        app.outputDir,
        'mac-arm64/Cairn.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
      )
      chmodSync(helper, 0o644)
      const problems = await verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        target: 'mac',
        platform: 'darwin',
        arch: 'arm64',
        runner: app.runner,
        readFuses: async () => [],
      })
      expect(problems).toContain(`node-pty spawn-helper is not executable: ${helper}`)
    },
  )

  it('reports missing node-pty spawn-helper on macOS', async () => {
    const app = await macFixture()
    rmSync(
      path.join(
        app.outputDir,
        'mac-arm64/Cairn.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
      ),
    )
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      target: 'mac',
      platform: 'darwin',
      arch: 'arm64',
      runner: app.runner,
      readFuses: async () => [],
    })
    expect(problems).toContain('asarUnpack is missing node-pty spawn-helper')
  })

  it('reports ripgrep and native module execution failures', async () => {
    const app = await fixture()
    const runner = vi.fn((command: string) => {
      if (/rg(?:\.exe)?$/i.test(command)) {
        return {
          status: 1,
          signal: null,
          output: [],
          pid: 1,
          stdout: '',
          stderr: 'rg failed',
        }
      }
      if (/git\.exe$/i.test(command)) {
        return {
          status: 0,
          signal: null,
          output: [],
          pid: 1,
          stdout: 'git version 2.56.0.windows.4\n',
          stderr: '',
        }
      }
      return {
        status: 1,
        signal: null,
        output: [],
        pid: 1,
        stdout: 'native stdout',
        stderr: 'native stderr',
      }
    }) as unknown as typeof spawnSync
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner,
      readFuses: async () => [],
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        'bundled ripgrep cannot run: rg failed',
        expect.stringContaining('better-sqlite3 native module cannot load:'),
        expect.stringContaining('koffi native module cannot load:'),
      ]),
    )

    const silentRunner = vi.fn((command: string) =>
      /rg\.exe$/i.test(command)
        ? { status: 0, stdout: 'ripgrep 15.0.0\n' }
        : /git\.exe$/i.test(command)
          ? { status: 0, stdout: 'git version 2.56.0.windows.4\n' }
          : { status: 1 },
    ) as unknown as typeof spawnSync
    const silent = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: silentRunner,
      readFuses: async () => [],
    })
    expect(silent.some((problem) => problem.endsWith('failed to load'))).toBe(true)
  })

  it('merges fuse problems with the other findings', async () => {
    const app = await fixture()
    await expect(
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'win32',
        arch: 'x64',
        runner: successfulRunner(),
        readFuses: async () => ['runAsNode enabled'],
      }),
    ).resolves.toContain('runAsNode enabled')
  })

  it('validates NSIS artifacts and their checksum', async () => {
    const app = await fixture()
    const installer = path.join(app.outputDir, 'Cairn-0.1.0-windows-x64-setup.exe')
    write(installer, 'installer')
    write(`${installer}.blockmap`, 'blockmap')
    write(`${installer}.sha256`, 'bad  installer\n')
    const invalid = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
      target: 'nsis',
      minimumInstallerBytes: 0,
    })
    expect(invalid).toContain('NSIS checksum does not match the installer')

    const hash = createHash('sha256').update('installer').digest('hex')
    write(`${installer}.sha256`, `${hash}  Cairn-0.1.0-windows-x64-setup.exe\n`)
    const tooSmall = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
      target: 'nsis',
      minimumInstallerBytes: 50 * 1024 * 1024,
    })
    expect(tooSmall).toContain('NSIS installer is unexpectedly small: 9')

    await expect(
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'win32',
        arch: 'x64',
        runner: successfulRunner(),
        readFuses: async () => [],
        target: 'nsis',
        minimumInstallerBytes: 0,
      }),
    ).resolves.toEqual([])

    rmSync(installer)
    rmSync(`${installer}.blockmap`)
    rmSync(`${installer}.sha256`)
    const missing = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
      target: 'nsis',
    })
    expect(missing).toEqual(
      expect.arrayContaining([
        expect.stringContaining('missing NSIS installer:'),
        expect.stringContaining('missing NSIS blockmap:'),
        expect.stringContaining('missing NSIS checksum:'),
      ]),
    )
  })

  it('detects possible publishing credential leaks', async () => {
    const app = await fixture()
    write(path.join(app.outputDir, 'builder-effective-config.yaml'), 'token: ghp_secret\n')
    write(path.join(app.resources, 'app-update.yml'), 'password: hunter2\n')
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        'publishing credentials may have leaked into builder-effective-config.yaml',
        'publishing credentials may have leaked into app-update.yml',
      ]),
    )

    write(path.join(app.outputDir, 'builder-effective-config.yaml'), 'publish: never\n')
    write(path.join(app.resources, 'app-update.yml'), 'provider: generic\n')
    const clean = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'win32',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
    })
    expect(clean.some((problem) => problem.includes('credentials may have leaked'))).toBe(false)
  })

  it('supports non-Windows prebuild names', async () => {
    const app = await linuxFixture()
    await expect(
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'linux',
        arch: 'x64',
        runner: successfulRunner(),
        readFuses: async () => [],
      }),
    ).resolves.toEqual([])
  })

  it('verifies Linux AppImage and deb checksums', async () => {
    const app = await linuxFixture()
    const files = ['AppImage', 'deb'].map((ext) =>
      path.join(app.outputDir, `Cairn-0.1.0-linux-x64.${ext}`),
    )
    for (const file of files) {
      write(file, path.basename(file))
      const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
      write(`${file}.sha256`, `${hash}  ${path.basename(file)}\n`)
    }
    const verify = (minimumInstallerBytes = 0) =>
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'linux',
        arch: 'x64',
        runner: successfulRunner(),
        readFuses: async () => [],
        target: 'linux',
        minimumInstallerBytes,
      })
    await expect(verify()).resolves.toEqual([])

    write(`${files[1]}.sha256`, 'deadbeef  Cairn-0.1.0-linux-x64.deb\n')
    await expect(verify()).resolves.toContain(
      'Linux deb checksum does not match: Cairn-0.1.0-linux-x64.deb',
    )
    rmSync(`${files[0]}.sha256`)
    await expect(verify()).resolves.toContain(`missing Linux AppImage checksum: ${files[0]}.sha256`)
    await expect(verify(10_000)).resolves.toContain(
      'Linux AppImage is unexpectedly small: Cairn-0.1.0-linux-x64.AppImage',
    )
  })

  it('reports a bundled Linux sandbox helper that cannot probe', async () => {
    const app = await linuxFixture()
    const base = successfulRunner()
    const runner = vi.fn((command: string, args: string[], options: unknown) =>
      /cairn-linux-sandbox$/.test(command)
        ? {
            status: 1,
            signal: null,
            output: [],
            pid: 1,
            stdout: '',
            stderr: 'landlock probe failed',
          }
        : base(command, args, options as never),
    ) as unknown as typeof spawnSync
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'linux',
      arch: 'x64',
      runner,
      readFuses: async () => [],
    })
    expect(problems).toContain('bundled Linux sandbox helper cannot probe: landlock probe failed')
  })

  it('reports missing Linux artifacts', async () => {
    const app = await linuxFixture()
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'linux',
      arch: 'x64',
      runner: successfulRunner(),
      readFuses: async () => [],
      target: 'linux',
      minimumInstallerBytes: 0,
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        `missing Linux AppImage: ${path.join(app.outputDir, 'Cairn-0.1.0-linux-x64.AppImage')}`,
        `missing Linux deb: ${path.join(app.outputDir, 'Cairn-0.1.0-linux-x64.deb')}`,
      ]),
    )
  })

  it('accepts a macOS app bundle without MinGit or Windows native modules', async () => {
    const app = await macFixture()
    await expect(
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'darwin',
        arch: 'arm64',
        runner: app.runner,
        readFuses: async () => [],
      }),
    ).resolves.toEqual([])
  })

  it('reports missing macOS artifacts and checksums for the DMG target', async () => {
    const app = await macFixture()
    const problems = await verifyPackage({
      desktopRoot: app.desktopRoot,
      outputDir: app.outputDir,
      platform: 'darwin',
      arch: 'arm64',
      runner: app.runner,
      readFuses: async () => [],
      target: 'mac',
      minimumInstallerBytes: 0,
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        `missing macOS dmg: ${path.join(app.outputDir, 'Cairn-0.1.0-mac-arm64.dmg')}`,
        `missing macOS zip: ${path.join(app.outputDir, 'Cairn-0.1.0-mac-arm64.zip')}`,
      ]),
    )
  })

  it('verifies macOS DMG and ZIP checksums and minimum size', async () => {
    const app = await macFixture()
    const files = ['arm64', 'x64'].flatMap((arch) =>
      ['dmg', 'zip'].map((ext) => path.join(app.outputDir, `Cairn-0.1.0-mac-${arch}.${ext}`)),
    )
    for (const file of files) {
      write(file, path.basename(file))
      const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
      write(`${file}.sha256`, `${hash}  ${path.basename(file)}\n`)
    }
    const verify = (minimumInstallerBytes = 0) =>
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'darwin',
        arch: 'arm64',
        runner: app.runner,
        readFuses: async () => [],
        target: 'mac',
        minimumInstallerBytes,
      })
    await expect(verify()).resolves.toEqual([])

    const armDmg = files[0]!
    const armZip = files[1]!
    rmSync(`${armDmg}.sha256`)
    await expect(verify()).resolves.toContain(`missing macOS dmg checksum: ${armDmg}.sha256`)

    write(`${armZip}.sha256`, `deadbeef  ${path.basename(armZip)}\n`)
    await expect(verify()).resolves.toContain(
      `macOS zip checksum does not match: ${path.basename(armZip)}`,
    )

    await expect(verify(10_000)).resolves.toContain(
      `macOS DMG is unexpectedly small: ${path.basename(armDmg)}`,
    )
  })

  it('accepts a staged manifest without devDependencies', async () => {
    const app = await fixture({
      asarFiles: {
        'package.json': JSON.stringify({ name: '@cairn/desktop', version: '0.1.0' }),
      },
    })
    await expect(
      verifyPackage({
        desktopRoot: app.desktopRoot,
        outputDir: app.outputDir,
        platform: 'win32',
        arch: 'x64',
        runner: successfulRunner(),
        readFuses: async () => [],
      }),
    ).resolves.toEqual([])
  })
})

describe('main', () => {
  it('prints success and failure results', async () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(main({ verify: async () => [] })).resolves.toBe(0)
      expect(print).toHaveBeenCalledWith('verify: unpacked application passed')
      await expect(main({ verify: async () => ['bad'], target: 'nsis' })).resolves.toBe(1)
      expect(error).toHaveBeenCalledWith('verify: bad')

      const previous = process.argv
      process.argv = ['node', 'verify-package.mjs', '--nsis']
      try {
        await expect(main({ verify: async () => [] })).resolves.toBe(0)
      } finally {
        process.argv = previous
      }
      expect(print).toHaveBeenCalledWith('verify: installer passed')

      process.argv = ['node', 'verify-package.mjs', '--linux']
      try {
        await expect(main({ verify: async () => [] })).resolves.toBe(0)
      } finally {
        process.argv = previous
      }
      expect(print).toHaveBeenCalledWith('verify: AppImage and deb passed')

      process.argv = ['node', 'verify-package.mjs', '--mac']
      try {
        await expect(main({ verify: async () => [] })).resolves.toBe(0)
      } finally {
        process.argv = previous
      }
      expect(print).toHaveBeenCalledWith('verify: DMG and ZIP passed')
    } finally {
      print.mockRestore()
      error.mockRestore()
    }
  })
})
