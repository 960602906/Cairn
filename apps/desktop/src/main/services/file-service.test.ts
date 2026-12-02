import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMemoryStorage } from '@cairn/storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileService } from './file-service.js'

const dirs: string[] = []

function workspace(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-files-'))
  dirs.push(dir)
  return dir
}

function setup(options: { listFiles?: (root: string) => Promise<string[]> } = {}) {
  const root = workspace()
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: root })
  const reveal = vi.fn()
  const openTerminal = vi.fn(async (_dir: string) => undefined)
  const listFiles = options.listFiles ?? vi.fn(async () => [])
  const service = createFileService({
    storage,
    revealPath: reveal,
    openTerminalPath: openTerminal,
    listFiles,
  })
  return { root, service, reveal, openTerminal, listFiles }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('file service', () => {
  let ctx: ReturnType<typeof setup>

  beforeEach(() => {
    ctx = setup()
  })

  it('lists directories first and hides dotfiles unless requested', async () => {
    mkdirSync(path.join(ctx.root, 'src'))
    writeFileSync(path.join(ctx.root, 'a.txt'), 'a')
    writeFileSync(path.join(ctx.root, '.env'), 'secret')
    mkdirSync(path.join(ctx.root, '.git'))

    expect(await ctx.service.list({ projectId: 'p1' })).toEqual({
      entries: [
        { path: 'src', name: 'src', kind: 'dir', hidden: false },
        { path: 'a.txt', name: 'a.txt', kind: 'file', hidden: false },
      ],
      truncated: false,
    })
    expect(await ctx.service.list({ projectId: 'p1', showHidden: true })).toEqual({
      entries: [
        { path: 'src', name: 'src', kind: 'dir', hidden: false },
        { path: '.env', name: '.env', kind: 'file', hidden: true },
        { path: 'a.txt', name: 'a.txt', kind: 'file', hidden: false },
      ],
      truncated: false,
    })
    expect(await ctx.service.list({ projectId: 'p1', limit: 1 })).toEqual({
      entries: [{ path: 'src', name: 'src', kind: 'dir', hidden: false }],
      truncated: true,
    })
  })

  it('creates, renames and deletes entries inside nested directories', async () => {
    await ctx.service.create({ projectId: 'p1', path: 'docs', kind: 'dir' })
    await ctx.service.create({ projectId: 'p1', path: 'docs/readme.md', kind: 'file' })
    expect(await ctx.service.list({ projectId: 'p1', path: 'docs' })).toMatchObject({
      entries: [{ path: 'docs/readme.md', kind: 'file' }],
    })
    await expect(
      ctx.service.create({ projectId: 'p1', path: 'docs/readme.md', kind: 'file' }),
    ).rejects.toMatchObject({ code: 'fs.conflict' })

    expect(
      await ctx.service.rename({ projectId: 'p1', from: 'docs/readme.md', to: 'docs/guide.md' }),
    ).toEqual({ path: 'docs/guide.md' })
    await ctx.service.create({ projectId: 'p1', path: 'docs/other.md', kind: 'file' })
    await expect(
      ctx.service.rename({ projectId: 'p1', from: 'docs/guide.md', to: 'docs/other.md' }),
    ).rejects.toMatchObject({ code: 'fs.conflict' })

    await ctx.service.delete({ projectId: 'p1', path: 'docs' })
    expect(await ctx.service.list({ projectId: 'p1' })).toEqual({
      entries: [],
      truncated: false,
    })
  })

  it('rejects traversal, absolute paths and deleting the project root', async () => {
    for (const bad of ['../outside', '/absolute', 'a/../b', 'C:']) {
      await expect(ctx.service.list({ projectId: 'p1', path: bad })).rejects.toMatchObject({
        code: 'fs.invalid_path',
      })
    }
    await expect(ctx.service.delete({ projectId: 'p1', path: '' })).rejects.toMatchObject({
      code: 'fs.invalid_path',
    })
    await expect(ctx.service.list({ projectId: 'missing' })).rejects.toMatchObject({
      code: 'fs.project_not_found',
    })
  })

  it('reports missing paths and non-directory listings', async () => {
    writeFileSync(path.join(ctx.root, 'a.txt'), 'a')
    await expect(ctx.service.list({ projectId: 'p1', path: 'missing' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })
    await expect(ctx.service.list({ projectId: 'p1', path: 'a.txt' })).rejects.toMatchObject({
      code: 'fs.not_directory',
    })
    await expect(
      ctx.service.create({ projectId: 'p1', path: 'a.txt/child', kind: 'file' }),
    ).rejects.toMatchObject({
      code: 'fs.not_directory',
    })
    await expect(
      ctx.service.delete({ projectId: 'p1', path: 'missing.txt' }),
    ).rejects.toMatchObject({
      code: 'fs.not_found',
    })
  })

  it('reads text files and decodes BOM/UTF-16', async () => {
    mkdirSync(path.join(ctx.root, 'docs'))
    writeFileSync(path.join(ctx.root, 'docs', 'readme.md'), 'hello\n')
    writeFileSync(path.join(ctx.root, 'bom.txt'), Buffer.from([0xef, 0xbb, 0xbf, 0x61]))
    writeFileSync(
      path.join(ctx.root, 'utf16.txt'),
      Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00]),
    )
    expect(await ctx.service.read({ projectId: 'p1', path: 'docs/readme.md' })).toEqual({
      content: { kind: 'text', text: 'hello\n' },
    })
    expect(await ctx.service.read({ projectId: 'p1', path: 'bom.txt' })).toEqual({
      content: { kind: 'text', text: 'a' },
    })
    expect(await ctx.service.read({ projectId: 'p1', path: 'utf16.txt' })).toEqual({
      content: { kind: 'text', text: 'ab' },
    })
  })

  it('reports binary and oversized files by size', async () => {
    writeFileSync(path.join(ctx.root, 'image.bin'), Buffer.from([0x00, 0x01, 0x02]))
    writeFileSync(path.join(ctx.root, 'large.txt'), 'a'.repeat(1_000_001))
    expect(await ctx.service.read({ projectId: 'p1', path: 'image.bin' })).toEqual({
      content: { kind: 'binary', size: 3 },
    })
    expect(await ctx.service.read({ projectId: 'p1', path: 'large.txt' })).toEqual({
      content: { kind: 'too_large', size: 1_000_001 },
    })
  })

  it('gives images a data URL so the side panel can show them', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    writeFileSync(path.join(ctx.root, 'logo.png'), bytes)
    expect(await ctx.service.read({ projectId: 'p1', path: 'logo.png' })).toEqual({
      content: {
        kind: 'binary',
        size: 4,
        url: `data:image/png;base64,${bytes.toString('base64')}`,
      },
    })
  })

  it('maps stat and read failures while reading a file', async () => {
    writeFileSync(path.join(ctx.root, 'a.txt'), 'a')
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    const gone = Object.assign(new Error('gone'), { code: 'ENOENT' })
    const stat = vi.spyOn(fsp, 'stat').mockRejectedValueOnce(denied)
    await expect(ctx.service.read({ projectId: 'p1', path: 'a.txt' })).rejects.toMatchObject({
      code: 'fs.failed',
    })
    stat.mockRestore()
    const readFile = vi.spyOn(fsp, 'readFile')
    readFile.mockRejectedValueOnce(gone)
    await expect(ctx.service.read({ projectId: 'p1', path: 'a.txt' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })
    readFile.mockRejectedValueOnce(denied)
    await expect(ctx.service.read({ projectId: 'p1', path: 'a.txt' })).rejects.toMatchObject({
      code: 'fs.failed',
    })
  })

  it('rejects reading directories, missing files and escaping paths', async () => {
    mkdirSync(path.join(ctx.root, 'docs'))
    await expect(ctx.service.read({ projectId: 'p1', path: 'docs' })).rejects.toMatchObject({
      code: 'fs.is_directory',
    })
    await expect(ctx.service.read({ projectId: 'p1', path: 'missing.txt' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })
    await expect(ctx.service.read({ projectId: 'p1', path: '../outside' })).rejects.toMatchObject({
      code: 'fs.invalid_path',
    })
    await expect(ctx.service.read({ projectId: 'p1', path: '/absolute' })).rejects.toMatchObject({
      code: 'fs.invalid_path',
    })
  })

  it('reveals the project root or an entry through the injected callback', async () => {
    writeFileSync(path.join(ctx.root, 'a.txt'), 'a')
    await ctx.service.reveal({ projectId: 'p1' })
    await ctx.service.reveal({ projectId: 'p1', path: 'a.txt' })
    expect(ctx.reveal).toHaveBeenNthCalledWith(1, expect.any(String))
    // 服务端先 realpath 项目根；Windows CI 的临时目录可能是 8.3 短路径（RUNNER~1）。
    expect(ctx.reveal).toHaveBeenNthCalledWith(2, await fsp.realpath(path.join(ctx.root, 'a.txt')))
  })

  it('rejects oversized and malformed relative paths', async () => {
    for (const bad of ['a'.repeat(4097), 'bad\0name', 'a//b', './a']) {
      await expect(ctx.service.list({ projectId: 'p1', path: bad })).rejects.toMatchObject({
        code: 'fs.invalid_path',
      })
    }
  })

  it('reports a missing project directory and works without a reveal callback', async () => {
    const missing = workspace()
    rmSync(missing, { recursive: true, force: true })
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p2', name: 'Gone', path: missing })
    const service = createFileService({ storage })
    await expect(service.list({ projectId: 'p2' })).rejects.toMatchObject({ code: 'fs.not_found' })
    await expect(service.reveal({ projectId: 'p2' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })

    storage.projects.create({ projectId: 'p3', name: 'Here', path: ctx.root })
    await expect(service.reveal({ projectId: 'p3' })).resolves.toEqual({})
  })

  it('reports a file-backed project root as not a directory', async () => {
    const fileRoot = path.join(ctx.root, 'project-file')
    writeFileSync(fileRoot, 'not a directory')
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p4', name: 'File', path: fileRoot })
    const service = createFileService({ storage })
    await expect(service.list({ projectId: 'p4' })).rejects.toMatchObject({
      code: 'fs.not_directory',
    })
  })

  it('treats a missing root path as invalid for mutations', async () => {
    await expect(
      ctx.service.delete({ projectId: 'p1', path: undefined as unknown as string }),
    ).rejects.toMatchObject({ code: 'fs.invalid_path' })
  })

  it('blocks symlinks that escape the project', async () => {
    const outside = workspace()
    writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    symlinkSync(
      outside,
      path.join(ctx.root, 'link'),
      process.platform === 'win32' ? 'junction' : undefined,
    )
    await expect(ctx.service.list({ projectId: 'p1', path: 'link' })).rejects.toMatchObject({
      code: 'fs.invalid_path',
    })
    await expect(
      ctx.service.read({ projectId: 'p1', path: 'link/secret.txt' }),
    ).rejects.toMatchObject({ code: 'fs.invalid_path' })
    await expect(
      ctx.service.create({ projectId: 'p1', path: 'link/new.txt', kind: 'file' }),
    ).rejects.toMatchObject({ code: 'fs.invalid_path' })
  })

  it('reports directory symlink targets by kind', async () => {
    mkdirSync(path.join(ctx.root, 'real-dir'))
    symlinkSync(
      path.join(ctx.root, 'real-dir'),
      path.join(ctx.root, 'dir-link'),
      process.platform === 'win32' ? 'junction' : undefined,
    )
    const result = await ctx.service.list({ projectId: 'p1' })
    expect(result.entries).toEqual(
      expect.arrayContaining([{ path: 'dir-link', name: 'dir-link', kind: 'dir', hidden: false }]),
    )
  })

  it.runIf(process.platform !== 'win32')('reports file symlink targets by kind', async () => {
    writeFileSync(path.join(ctx.root, 'real.txt'), 'x')
    symlinkSync(path.join(ctx.root, 'real.txt'), path.join(ctx.root, 'file-link'))
    const result = await ctx.service.list({ projectId: 'p1' })
    expect(result.entries).toEqual(
      expect.arrayContaining([
        { path: 'file-link', name: 'file-link', kind: 'file', hidden: false },
      ]),
    )
  })

  it('resolves exact relative paths to themselves', async () => {
    mkdirSync(path.join(ctx.root, 'src'))
    writeFileSync(path.join(ctx.root, 'src', 'a.ts'), 'a')
    writeFileSync(path.join(ctx.root, 'b.md'), 'b')

    expect(
      await ctx.service.exists({
        projectId: 'p1',
        paths: ['src/a.ts', 'b.md', 'src', '.', '', '../escape.ts', 'C:/x'],
      }),
    ).toEqual({ resolved: { 'src/a.ts': 'src/a.ts', 'b.md': 'b.md' } })
    expect(await ctx.service.exists({ projectId: 'p1', paths: [] })).toEqual({ resolved: {} })
    expect(await ctx.service.exists({ projectId: 'p1', paths: ['src/a.ts', 'src/a.ts'] })).toEqual({
      resolved: { 'src/a.ts': 'src/a.ts' },
    })
  })

  it('resolves bare file names and partial paths through the project file list', async () => {
    const listFiles = vi.fn(async () => [
      'apps/desktop/src/renderer/Icon.tsx',
      'apps/desktop/src/main/services/auto-fix-service.ts',
      'packages/tools/src/auto-fix-service.ts',
      'deep/packages/tools/src/auto-fix-service.ts',
    ])
    const { service } = setup({ listFiles })
    const paths = [
      'Icon.tsx',
      'auto-fix-service.ts',
      'main/services/auto-fix-service.ts',
      'missing.ts',
      'C:/outside.ts',
    ]

    expect(await service.exists({ projectId: 'p1', paths })).toEqual({
      resolved: {
        'Icon.tsx': 'apps/desktop/src/renderer/Icon.tsx',
        // 同名的取层级最浅的那个。
        'auto-fix-service.ts': 'packages/tools/src/auto-fix-service.ts',
        'main/services/auto-fix-service.ts': 'apps/desktop/src/main/services/auto-fix-service.ts',
      },
    })
    // 一次请求只列一遍文件。
    expect(listFiles).toHaveBeenCalledTimes(1)
  })

  it('reports no paths for an unknown project and keeps unreadable ones out', async () => {
    writeFileSync(path.join(ctx.root, 'a.txt'), 'a')
    await expect(ctx.service.exists({ projectId: 'nope', paths: ['a.txt'] })).rejects.toMatchObject(
      { code: 'fs.project_not_found' },
    )

    vi.spyOn(fsp, 'stat').mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'EACCES' }))
    expect(await ctx.service.exists({ projectId: 'p1', paths: ['a.txt'] })).toEqual({
      resolved: {},
    })
  })

  it('maps filesystem failures to RPC errors', async () => {
    const failure = (code: string) => Object.assign(new Error(code), { code })
    writeFileSync(path.join(ctx.root, 'a.txt'), 'a')

    vi.spyOn(fsp, 'realpath').mockRejectedValueOnce(failure('EACCES'))
    await expect(ctx.service.list({ projectId: 'p1' })).rejects.toMatchObject({ code: 'fs.failed' })
    vi.restoreAllMocks()

    vi.spyOn(fsp, 'stat').mockRejectedValueOnce(failure('EACCES'))
    await expect(ctx.service.list({ projectId: 'p1' })).rejects.toMatchObject({ code: 'fs.failed' })
    vi.spyOn(fsp, 'stat').mockRejectedValueOnce(failure('ENOENT'))
    await expect(ctx.service.list({ projectId: 'p1' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })
    vi.restoreAllMocks()

    vi.spyOn(fsp, 'readdir').mockRejectedValueOnce(failure('EACCES'))
    await expect(ctx.service.list({ projectId: 'p1' })).rejects.toMatchObject({ code: 'fs.failed' })
    vi.spyOn(fsp, 'readdir').mockRejectedValueOnce(failure('ENOENT'))
    await expect(ctx.service.list({ projectId: 'p1' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })
    vi.restoreAllMocks()

    vi.spyOn(fsp, 'realpath')
      .mockResolvedValueOnce(ctx.root)
      .mockRejectedValueOnce(failure('EACCES'))
    await expect(
      ctx.service.create({ projectId: 'p1', path: 'missing/child.txt', kind: 'file' }),
    ).rejects.toMatchObject({ code: 'fs.failed' })
    vi.restoreAllMocks()

    vi.spyOn(fsp, 'stat').mockRejectedValueOnce(failure('EACCES'))
    await expect(
      ctx.service.create({ projectId: 'p1', path: 'new.txt', kind: 'file' }),
    ).rejects.toMatchObject({ code: 'fs.failed' })
    vi.restoreAllMocks()

    vi.spyOn(fsp, 'access').mockRejectedValueOnce(failure('EACCES'))
    await expect(
      ctx.service.rename({ projectId: 'p1', from: 'a.txt', to: 'b.txt' }),
    ).rejects.toMatchObject({ code: 'fs.failed' })
    vi.restoreAllMocks()

    vi.spyOn(fsp, 'rename').mockRejectedValueOnce(failure('EACCES'))
    await expect(
      ctx.service.rename({ projectId: 'p1', from: 'a.txt', to: 'b.txt' }),
    ).rejects.toMatchObject({ code: 'fs.failed' })
    vi.restoreAllMocks()

    vi.spyOn(fsp, 'rm').mockRejectedValueOnce(failure('EACCES'))
    await expect(ctx.service.delete({ projectId: 'p1', path: 'a.txt' })).rejects.toMatchObject({
      code: 'fs.failed',
    })
    vi.spyOn(fsp, 'rm').mockRejectedValueOnce(failure('ENOENT'))
    await expect(ctx.service.delete({ projectId: 'p1', path: 'a.txt' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })
    vi.restoreAllMocks()
  })

  it('opens a terminal in project root, subdirectory, or parent directory of a file', async () => {
    mkdirSync(path.join(ctx.root, 'nested'), { recursive: true })
    writeFileSync(path.join(ctx.root, 'nested', 'readme.md'), 'hi')

    await ctx.service.openTerminal({ projectId: 'p1' })
    await ctx.service.openTerminal({ projectId: 'p1', path: 'nested' })
    await ctx.service.openTerminal({ projectId: 'p1', path: 'nested/readme.md' })

    const realRoot = await fsp.realpath(ctx.root)
    expect(ctx.openTerminal.mock.calls.map(([dir]) => dir)).toEqual([
      realRoot,
      path.join(realRoot, 'nested'),
      path.join(realRoot, 'nested'),
    ])

    await expect(
      ctx.service.openTerminal({ projectId: 'p1', path: 'missing' }),
    ).rejects.toMatchObject({ code: 'fs.not_found' })

    const failure = (code: string) => Object.assign(new Error(code), { code })
    vi.spyOn(fsp, 'stat').mockRejectedValueOnce(failure('EACCES'))
    await expect(ctx.service.openTerminal({ projectId: 'p1' })).rejects.toMatchObject({
      code: 'fs.failed',
    })
    vi.spyOn(fsp, 'stat').mockRejectedValueOnce(failure('ENOENT'))
    await expect(ctx.service.openTerminal({ projectId: 'p1' })).rejects.toMatchObject({
      code: 'fs.not_found',
    })
    vi.restoreAllMocks()
  })

  it('defaults to a no-op terminal opener when none is injected', async () => {
    const root = workspace()
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: root })
    const service = createFileService({ storage })

    await expect(service.openTerminal({ projectId: 'p1' })).resolves.toEqual({})
  })
})
