import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GitRunner } from '@cairn/checkpoint'
import { RpcError } from '@cairn/protocol'
import { afterEach, describe, expect, it } from 'vitest'

const gitRunner = (run: GitRunner['run']): GitRunner => ({
  binary: 'git',
  run,
})
import {
  materializePluginGitCheckout,
  parsePluginGitSourceRef,
  pluginGitSourceRefOf,
} from './plugin-git-install.js'

describe('plugin-git-install parsing', () => {
  it('parses JSON and url#ref sources and round-trips refs', () => {
    const json = parsePluginGitSourceRef(
      JSON.stringify({ repoUrl: 'https://github.com/acme/repo.git', ref: 'v1' }),
    )
    expect(json.ref).toBe('v1')
    const shorthand = parsePluginGitSourceRef('https://github.com/acme/repo.git#main')
    expect(shorthand.ref).toBe('main')
    expect(pluginGitSourceRefOf(shorthand)).toContain('main')
  })

  it('rejects invalid git source refs', () => {
    expect(() => parsePluginGitSourceRef('not-json')).toThrow(RpcError)
    expect(() => parsePluginGitSourceRef('{}')).toThrow(RpcError)
  })
})

describe('materializePluginGitCheckout', () => {
  const dirs: string[] = []
  const root = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-plugin-git-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('clones a new checkout and checks out the pinned ref', async () => {
    const cacheRoot = root()
    const invocations: string[] = []
    const out = await materializePluginGitCheckout({
      git: gitRunner(async (args, opts) => {
        invocations.push(args.join(' '))
        if (args[0] === 'clone' && opts?.cwd) {
          writeFileSync(join(opts.cwd, '.git'), 'fake')
        }
        return { code: 0, stdout: Buffer.from(''), stderr: '' }
      }),
      cacheRoot,
      pluginId: 'acme.kit',
      source: { repoUrl: 'https://github.com/acme/kit.git', ref: 'main' },
    })
    expect(invocations.some((line) => line.startsWith('clone'))).toBe(true)
    expect(out.pluginRoot).toBe(join(out.checkoutDir, 'repo'))
    expect(existsSync(out.pluginRoot)).toBe(true)
  })

  it('fetchs and resets an existing checkout', async () => {
    const cacheRoot = root()
    const repoDir = join(cacheRoot, 'acme.kit', 'repo')
    mkdirSync(repoDir, { recursive: true })
    writeFileSync(join(repoDir, '.git'), 'fake')
    const invocations: string[] = []
    await materializePluginGitCheckout({
      git: gitRunner(async (args) => {
        invocations.push(args[0] ?? '')
        return { code: 0, stdout: Buffer.from(''), stderr: '' }
      }),
      cacheRoot,
      pluginId: 'acme.kit',
      source: { repoUrl: 'https://github.com/acme/kit.git', ref: 'v2' },
    })
    expect(invocations).toContain('fetch')
    expect(invocations).toContain('checkout')
    expect(invocations).toContain('reset')
  })

  it('maps git_unavailable and clone failures to RpcError', async () => {
    const cacheRoot = root()
    await expect(
      materializePluginGitCheckout({
        git: gitRunner(async () => {
          const err = new Error('no git') as Error & { code?: string }
          err.code = 'checkpoint.git_unavailable'
          throw err
        }),
        cacheRoot,
        pluginId: 'x',
        source: { repoUrl: 'https://x.git', ref: 'main' },
      }),
    ).rejects.toMatchObject({ code: 'plugins.git_unavailable' })

    await expect(
      materializePluginGitCheckout({
        git: gitRunner(async () => ({
          code: 1,
          stdout: Buffer.from(''),
          stderr: 'fatal: repo not found',
        })),
        cacheRoot,
        pluginId: 'y',
        source: { repoUrl: 'https://y.git', ref: 'main' },
      }),
    ).rejects.toMatchObject({ code: 'plugins.clone_failed' })
  })

  it('checks out a nested plugin subpath when present', async () => {
    const cacheRoot = root()
    const out = await materializePluginGitCheckout({
      git: gitRunner(async (args, opts) => {
        if (args[0] === 'clone' && opts?.cwd) {
          const sub = join(opts.cwd, 'plugins', 'kit')
          mkdirSync(sub, { recursive: true })
          writeFileSync(join(opts.cwd, '.git'), 'fake')
          writeFileSync(join(sub, 'cairn-plugin.json'), '{}')
        }
        return { code: 0, stdout: Buffer.from(''), stderr: '' }
      }),
      cacheRoot,
      pluginId: 'nested',
      source: {
        repoUrl: 'https://github.com/acme/nested.git',
        ref: 'main',
        subpath: 'plugins/kit',
      },
    })
    expect(out.pluginRoot).toContain('plugins')
    expect(existsSync(join(out.pluginRoot, 'cairn-plugin.json'))).toBe(true)
  })

  it('reports empty stderr, generic errors, and non-Error throws as clone failures', async () => {
    const cacheRoot = root()
    await expect(
      materializePluginGitCheckout({
        git: gitRunner(async () => ({
          code: 2,
          stdout: Buffer.from(''),
          stderr: ' \n ',
        })),
        cacheRoot,
        pluginId: 'empty-stderr',
        source: { repoUrl: 'https://x.git', ref: 'main' },
      }),
    ).rejects.toMatchObject({
      code: 'plugins.clone_failed',
      params: { reason: 'git exited with 2' },
    })

    await expect(
      materializePluginGitCheckout({
        git: gitRunner(async () => {
          throw new Error('unexpected clone error')
        }),
        cacheRoot,
        pluginId: 'generic-error',
        source: { repoUrl: 'https://x.git', ref: 'main' },
      }),
    ).rejects.toMatchObject({
      code: 'plugins.clone_failed',
      params: { reason: 'unexpected clone error' },
    })

    await expect(
      materializePluginGitCheckout({
        git: gitRunner(async () => {
          throw 'string failure'
        }),
        cacheRoot,
        pluginId: 'string-error',
        source: { repoUrl: 'https://x.git', ref: 'main' },
      }),
    ).rejects.toMatchObject({
      code: 'plugins.clone_failed',
      params: { reason: 'string failure' },
    })
  })

  it('rejects missing subpaths', async () => {
    const cacheRoot = root()
    await expect(
      materializePluginGitCheckout({
        git: gitRunner(async (args, opts) => {
          if (args[0] === 'clone' && opts?.cwd) {
            writeFileSync(join(opts.cwd, '.git'), 'fake')
          }
          return { code: 0, stdout: Buffer.from(''), stderr: '' }
        }),
        cacheRoot,
        pluginId: 'z',
        source: {
          repoUrl: 'https://z.git',
          ref: 'main',
          subpath: 'plugins/missing',
        },
      }),
    ).rejects.toMatchObject({ code: 'plugins.invalid_source' })
  })
})
