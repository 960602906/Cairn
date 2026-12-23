import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createAgentPathGuard,
  createPermissionEngine,
  planModeGuard,
  presetRules,
  type Logger,
  type ToolArtifactWrite,
  type ToolContext,
} from '@cairn/core'
import { ARTIFACT_MAX_SESSION_BYTES } from '@cairn/protocol'
import { listDirTool } from './list-dir.js'
import {
  createPathResolver,
  nodePathFileSystem,
  resolveOrThrow,
  resolveWritableOrThrow,
} from './paths.js'
import { readFileTool } from './read-file.js'
import { createEditFileTool, createWriteFileTool } from './write-tools.js'

const noopLogger: Logger = {
  level: 'info',
  setLevel: () => undefined,
  isEnabled: () => false,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => noopLogger,
}

const tempDirs: string[] = []
function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('@artifacts virtual root & permission bypass', () => {
  it('writes, edits, reads, and lists @artifacts without touching workspace or recording workspace changes', async () => {
    const workspace = makeDir('cairn-ws-')
    const artifactsDir = path.join(makeDir('cairn-art-'), 's1')
    const recordChange = vi.fn(async () => undefined)
    const recordedArtifacts: ToolArtifactWrite[] = []

    const ctx: ToolContext = {
      workspaceRoot: workspace,
      toolCallId: 'tc1',
      signal: new AbortController().signal,
      resolvePath: createPathResolver(workspace, { artifactsDir }),
      checkpoints: { create: async () => undefined },
      maxOutputTokens: 4000,
      log: noopLogger,
      progress: () => undefined,
      recordChange,
      recordArtifact: async (art) => {
        recordedArtifacts.push(art)
      },
    }

    const writeTool = createWriteFileTool()
    const editTool = createEditFileTool()

    const norm = await writeTool.normalize!(
      { path: '@artifacts/notes.md', content: '# Hi\nLine 2' },
      ctx,
    )
    expect(norm.targets.paths).toEqual(['@artifacts/notes.md'])

    // Allowed without approval in ask, read-only, plan mode, and restricted agent pathPolicy
    for (const mode of ['ask', 'read-only'] as const) {
      const gate = createPermissionEngine({
        rules: () => presetRules(mode),
        guards: [planModeGuard(() => true), createAgentPathGuard({ write: ['**/*.test.ts'] })],
      })
      const decision = await gate.decide({
        toolCallId: 'tc1',
        definition: writeTool,
        input: norm.input,
        targets: norm.targets,
      })
      expect(decision).toEqual({ decision: 'allow' })
    }

    await writeTool.execute(norm.input, ctx)
    expect(existsSync(path.join(workspace, '@artifacts'))).toBe(false)
    expect(readFileSync(path.join(artifactsDir, 'notes.md'), 'utf8')).toBe('# Hi\nLine 2')
    expect(recordChange).not.toHaveBeenCalled()
    expect(recordedArtifacts).toHaveLength(1)
    expect(recordedArtifacts[0]).toMatchObject({
      path: 'notes.md',
      mimeType: 'text/markdown',
    })

    await editTool.execute(
      { path: '@artifacts/notes.md', oldText: 'Line 2', newText: 'Updated line' },
      ctx,
    )
    const readRes = await readFileTool.execute({ path: '@artifacts/notes.md' }, ctx)
    expect(readRes.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Updated line'),
    })

    const listRes = await listDirTool.execute({ path: '@artifacts' }, ctx)
    expect(listRes.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('notes.md'),
    })
  })

  it('scopes delegated sub-agent writes to runs/<runId> while keeping parent artifacts readable', async () => {
    const workspace = makeDir('cairn-ws-')
    const artifactsDir = path.join(makeDir('cairn-art-'), 's1')
    mkdirSync(artifactsDir, { recursive: true })
    writeFileSync(path.join(artifactsDir, 'plan.md'), '# Approved Plan\n')

    const childResolver = createPathResolver(workspace, {
      artifactsDir,
      artifactWriteSubdir: () => 'runs/r-child',
    })

    // Parent artifact is readable as readOnly
    const parentPlan = await childResolver('@artifacts/plan.md')
    expect(parentPlan).toMatchObject({
      ok: true,
      readOnly: true,
      path: { relative: '@artifacts/plan.md' },
    })

    // New child artifact lands under runs/r-child/
    const childNote = await childResolver('@artifacts/findings.md')
    expect(childNote).toMatchObject({
      ok: true,
      path: { relative: '@artifacts/runs/r-child/findings.md' },
    })
    expect((childNote as { readOnly?: boolean }).readOnly).toBeUndefined()

    // Escape attempt rejected
    const escape = await childResolver('@artifacts/../../outside.txt')
    expect(escape.ok).toBe(false)
  })

  it('resolves artifact roots, runs and absolute paths, and reports invalid paths', async () => {
    const workspace = makeDir('cairn-ws-')
    const artifactsDir = path.join(makeDir('cairn-art-'), 's1')
    mkdirSync(artifactsDir, { recursive: true })
    writeFileSync(path.join(artifactsDir, 'plan.md'), '# Plan\n')

    // 没有 artifactsDir：虚拟前缀与空路径都不可用
    const bare = createPathResolver(workspace, { style: 'posix' })
    expect(await bare('@artifacts/x.md')).toMatchObject({
      ok: false,
      code: 'path.outside_workspace',
    })
    expect(await bare('')).toMatchObject({ ok: false, code: 'path.empty' })

    // artifactsDir 支持函数形式；越界仍被拒绝；绝对路径落在产物目录时用虚拟路径
    const plainArtifacts = createPathResolver(workspace, { artifactsDir: () => artifactsDir })
    expect(await plainArtifacts('@artifacts/../x.md')).toMatchObject({ ok: false })
    const abs = await plainArtifacts(path.join(artifactsDir, 'plan.md'))
    expect(abs).toMatchObject({ ok: true, path: { relative: '@artifacts/plan.md' } })
    expect((abs as { readOnly?: boolean }).readOnly).toBeUndefined()
    // 绝对路径落在产物目录外：仍按工作区外处理
    expect(await plainArtifacts(path.join(os.tmpdir(), 'outside-x.md'))).toMatchObject({
      ok: false,
    })

    // 子运行的写子目录：@artifacts 根指向子目录；runs/ 下按归属只读或可写
    const child = createPathResolver(workspace, {
      artifactsDir,
      artifactWriteSubdir: 'runs/r-child',
    })
    expect(await child('@artifacts')).toMatchObject({
      ok: true,
      path: { relative: '@artifacts/runs/r-child' },
    })
    expect(await child('@artifacts/.')).toMatchObject({
      ok: true,
      path: { relative: '@artifacts/runs/r-child' },
    })
    const ownRun = await child('@artifacts/runs/r-child/x.txt')
    expect(ownRun).toMatchObject({
      ok: true,
      path: { relative: '@artifacts/runs/r-child/x.txt' },
    })
    expect((ownRun as { readOnly?: boolean }).readOnly).toBeUndefined()
    expect(await child('@artifacts/runs')).toMatchObject({ ok: true, readOnly: true })
    expect(await child('@artifacts/runs/other/x.txt')).toMatchObject({ ok: true, readOnly: true })
    expect(await child('@artifacts/nested/../../outside.txt')).toMatchObject({ ok: false })
    const absParent = await child(path.join(artifactsDir, 'plan.md'))
    expect(absParent).toMatchObject({
      ok: true,
      readOnly: true,
      path: { relative: '@artifacts/plan.md' },
    })
    const absOwn = await child(path.join(artifactsDir, 'runs/r-child/y.txt'))
    expect((absOwn as { readOnly?: boolean }).readOnly).toBeUndefined()

    // 技能等只读根目录
    const skillDir = makeDir('cairn-skill-')
    writeFileSync(path.join(skillDir, 'SKILL.md'), '# Skill\n')
    const withRoots = createPathResolver(workspace, { readOnlyRoots: () => [skillDir] })
    expect(await withRoots(path.join(skillDir, 'SKILL.md'))).toMatchObject({
      ok: true,
      readOnly: true,
    })
    mkdirSync(path.join(workspace, 'src'), { recursive: true })
    writeFileSync(path.join(workspace, 'src/a.ts'), 'a')
    const inside = await withRoots('src/a.ts')
    expect(inside).toMatchObject({ ok: true })
    expect((inside as { readOnly?: boolean }).readOnly).toBeUndefined()

    // fs 适配器：缺失路径返回 undefined / false
    expect(await nodePathFileSystem.realpath(path.join(workspace, 'missing'))).toBeUndefined()
    expect(await nodePathFileSystem.exists(path.join(workspace, 'missing'))).toBe(false)
    expect(await nodePathFileSystem.exists(path.join(workspace, 'src/a.ts'))).toBe(true)

    // 解析失败时包装成 ToolError；未知错误码用兜底文案
    const failingCtx = {
      resolvePath: async () => ({ ok: false, code: 'path.custom' }),
    } as unknown as ToolContext
    await expect(resolveOrThrow(failingCtx, 'x')).rejects.toMatchObject({
      code: 'path.custom',
      message: expect.stringContaining('The path is invalid.'),
    })
    const okCtx = {
      resolvePath: async () => ({ ok: true, path: { absolute: '/w/a', relative: 'a' } }),
    } as unknown as ToolContext
    expect(await resolveOrThrow(okCtx, 'a')).toMatchObject({ absolute: '/w/a' })
    await expect(resolveWritableOrThrow(failingCtx, 'x')).rejects.toMatchObject({
      code: 'path.custom',
    })
    const readOnlyCtx = {
      resolvePath: async () => ({
        ok: true,
        readOnly: true,
        path: { absolute: '/s/a', relative: 'a' },
      }),
    } as unknown as ToolContext
    await expect(resolveWritableOrThrow(readOnlyCtx, 'a')).rejects.toMatchObject({
      code: 'path.read_only',
    })
    expect(await resolveWritableOrThrow(okCtx, 'a')).toMatchObject({ absolute: '/w/a' })
  })

  it('enforces the artifacts session quota and tolerates unreadable directories', async () => {
    const workspace = makeDir('cairn-ws-')
    const artifactsDir = path.join(makeDir('cairn-art-'), 's1')
    // 不提供 recordArtifact：写入仍应成功（可选通道）
    const ctx: ToolContext = {
      workspaceRoot: workspace,
      toolCallId: 'tc3',
      signal: new AbortController().signal,
      resolvePath: createPathResolver(workspace, { artifactsDir }),
      checkpoints: { create: async () => undefined },
      maxOutputTokens: 4000,
      log: noopLogger,
      progress: () => undefined,
      recordChange: async () => undefined,
    }
    const writeTool = createWriteFileTool()
    const notFound = Object.assign(new Error('missing'), { code: 'ENOENT' })
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    const dirent = (name: string, kind: 'file' | 'dir' | 'symlink') => ({
      name,
      isFile: () => kind === 'file',
      isDirectory: () => kind === 'dir',
      isSymbolicLink: () => kind === 'symlink',
    })
    const statSpy = vi.spyOn(fs, 'stat')
    const readdirSpy = vi.spyOn(fs, 'readdir')

    // 目录里已有大文件：超过会话配额，拒绝写入
    statSpy.mockRejectedValueOnce(notFound).mockResolvedValueOnce({
      size: ARTIFACT_MAX_SESSION_BYTES,
    } as never)
    readdirSpy.mockResolvedValueOnce([dirent('big.bin', 'file')] as never)
    await expect(
      writeTool.execute({ path: '@artifacts/over.md', content: 'x' }, ctx),
    ).rejects.toMatchObject({ code: 'tool.write_file.too_large' })

    // 递归统计：跳过符号链接、忽略并发删除、排除正在写入的文件
    statSpy.mockRejectedValueOnce(notFound).mockRejectedValueOnce(denied)
    readdirSpy
      .mockResolvedValueOnce([
        dirent('sub', 'dir'),
        dirent('link', 'symlink'),
        dirent('broken.bin', 'file'),
      ] as never)
      .mockResolvedValueOnce([dirent('new.md', 'file')] as never)
    await writeTool.execute({ path: '@artifacts/sub/new.md', content: 'hello' }, ctx)
    expect(existsSync(path.join(artifactsDir, 'sub', 'new.md'))).toBe(true)

    // 目录不可读时按 0 字节计算，不阻塞写入
    statSpy.mockRejectedValueOnce(notFound)
    readdirSpy.mockRejectedValueOnce(denied)
    await writeTool.execute({ path: '@artifacts/plain.md', content: 'ok' }, ctx)
    expect(readFileSync(path.join(artifactsDir, 'plain.md'), 'utf8')).toBe('ok')
  })
})
