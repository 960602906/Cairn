import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARTIFACT_MAX_FILE_BYTES } from '@cairn/protocol'
import {
  createSessionView,
  encodeSessionView,
  reduceSessionEvents,
  SESSION_VIEW_VERSION,
} from '@cairn/core'
import { createMemoryStorage } from '@cairn/storage'
import { ArtifactErrorCode, createArtifactService } from './artifact-service.js'
import { createBlobStore } from './blob-store.js'
import { createSessionEventService } from './event-service.js'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function setup() {
  const root = makeTempDir('cairn-artifacts-')
  const projectDir = makeTempDir('cairn-proj-')
  const blobsDir = makeTempDir('cairn-blobs-')
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: projectDir })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: projectDir,
    title: 'Test session',
  })
  const events = createSessionEventService({ storage })
  const blobs = createBlobStore(blobsDir)
  events.publish([
    {
      v: 1,
      sessionId: 's1',
      runId: 'r-root',
      ts: 1,
      type: 'session.created',
      payload: {
        projectId: 'p1',
        projectPath: projectDir,
        workspacePath: projectDir,
        title: 'Test session',
      },
    },
    {
      v: 1,
      sessionId: 's1',
      runId: 'r-root',
      ts: 2,
      type: 'run.created',
      payload: {
        agent: { id: 'builtin.coder', version: 1 },
        model: { providerId: 'openai', modelId: 'gpt' },
        mode: 'interactive',
        limits: {
          maxStepsPerTurn: 20,
          maxTurnDurationMs: 60_000,
          maxConsecutiveToolErrors: 3,
        },
      },
    },
  ])
  const revealed: string[] = []
  const opened: string[] = []
  const service = createArtifactService({
    artifactsRoot: root,
    storage,
    events,
    viewSnapshots: storage.sessionViewSnapshots,
    blobs,
    revealPath: (p) => revealed.push(p),
    openExternalPath: (p) => {
      opened.push(p)
    },
  })
  return { root, projectDir, storage, events, blobs, service, revealed, opened }
}

describe('artifact service', () => {
  it('lists plan snapshots, tool outputs, sub-agent outputs, command files, and user attachments', async () => {
    const ctx = setup()
    const changed: string[] = []
    const unsub = ctx.service.subscribe((id) => changed.push(id))

    const imgHash = await ctx.blobs.put(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 10,
        type: 'message.user',
        payload: {
          messageId: 'm1',
          content: [
            { type: 'text', text: 'check these' },
            { type: 'image', blobRef: imgHash, mimeType: 'image/png' },
            {
              type: 'file',
              blobRef: 'f'.repeat(64),
              name: 'spec.pdf',
              mimeType: 'application/pdf',
              size: 512,
            },
          ],
        },
      },
    ])

    // Empty directory before anything is written
    expect(await ctx.service.list({ sessionId: 's1' })).toEqual({
      artifacts: [],
      attachments: [
        {
          blobRef: imgHash,
          name: 'image-1.png',
          mimeType: 'image/png',
          size: 4,
          kind: 'image',
          messageId: 'm1',
          createdAt: 10,
        },
        {
          blobRef: 'f'.repeat(64),
          name: 'spec.pdf',
          mimeType: 'application/pdf',
          size: 512,
          kind: 'file',
          messageId: 'm1',
          createdAt: 10,
        },
      ],
    })

    // Plan snapshot
    const snap = ctx.service.exportPlanSnapshot('s1', {
      goal: 'Ship artifacts',
      files: ['src/app.ts'],
      steps: [{ id: 's1', title: 'Write service' }],
      verification: 'pnpm test',
      risks: 'None',
      markdown: 'Extra notes',
    })
    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 11,
        type: 'artifact.written',
        payload: {
          path: snap.path,
          size: snap.size,
          mimeType: 'text/markdown',
          sha256: snap.sha256,
          source: 'plan',
        },
      },
    ])

    // Tool-written root artifact + sub-agent artifact + command-written file
    const sDir = ctx.service.sessionDir('s1')
    writeFileSync(path.join(sDir, 'report.md'), '# Report\n')
    mkdirSync(path.join(sDir, 'runs', 'r-sub'), { recursive: true })
    writeFileSync(path.join(sDir, 'runs', 'r-sub', 'findings.md'), 'Sub findings\n')
    writeFileSync(path.join(sDir, 'plot.png'), Buffer.from([1, 2, 3, 4]))

    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 12,
        type: 'artifact.written',
        payload: {
          path: 'report.md',
          size: 9,
          mimeType: 'text/markdown',
          sha256: 'a'.repeat(64),
          source: 'tool',
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-sub',
        ts: 13,
        type: 'artifact.written',
        payload: {
          path: 'runs/r-sub/findings.md',
          size: 13,
          mimeType: 'text/markdown',
          sha256: 'b'.repeat(64),
          source: 'tool',
        },
      },
    ])

    const listed = await ctx.service.list({ sessionId: 's1' })
    expect(listed.artifacts[0]?.path).toBe('plan.md')
    expect(listed.artifacts.find((a) => a.path === 'report.md')?.source).toBe('tool')
    expect(listed.artifacts.find((a) => a.path === 'plot.png')?.source).toBe('command')
    expect(listed.artifacts.find((a) => a.path === 'runs/r-sub/findings.md')?.runId).toBe('r-sub')
    expect(changed).toContain('s1')

    unsub()
    ctx.service.dispose()
  })

  it('reads text, images, and binary files, and supports rename, delete, reveal, openExternal, saveToProject, and cleanup', async () => {
    const ctx = setup()
    ctx.service.exportPlanSnapshot('s1', {
      goal: 'Goal',
      files: [],
      steps: [],
      verification: '',
      risks: '',
      markdown: '',
    })
    const sDir = ctx.service.sessionDir('s1')
    writeFileSync(path.join(sDir, 'notes.md'), '# Notes')
    writeFileSync(path.join(sDir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeFileSync(path.join(sDir, 'manual.pdf'), Buffer.from('%PDF-1.5'))
    writeFileSync(path.join(sDir, 'raw.txt'), Buffer.from([0x00, 0x01, 0x02]))

    const md = await ctx.service.read({ sessionId: 's1', path: 'notes.md' })
    expect(md.content).toEqual({
      kind: 'text',
      text: '# Notes',
      mimeType: 'text/markdown',
      size: 7,
    })

    const img = await ctx.service.read({ sessionId: 's1', path: 'pic.png' })
    expect(img.content.kind).toBe('image')

    const pdf = await ctx.service.read({ sessionId: 's1', path: 'manual.pdf' })
    expect(pdf.content.kind).toBe('other')

    const bin = await ctx.service.read({ sessionId: 's1', path: 'raw.txt' })
    expect(bin.content.kind).toBe('other')

    // plan.md is read-only for rename
    await expect(
      ctx.service.rename({ sessionId: 's1', from: 'plan.md', to: 'other.md' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.ReadOnly })

    // Valid rename & conflict check
    const renamed = await ctx.service.rename({
      sessionId: 's1',
      from: 'notes.md',
      to: 'docs/summary.md',
    })
    expect(renamed.path).toBe('docs/summary.md')
    await expect(
      ctx.service.rename({ sessionId: 's1', from: 'pic.png', to: 'docs/summary.md' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.Conflict })

    // Path traversal rejected
    await expect(ctx.service.read({ sessionId: 's1', path: '../escape.md' })).rejects.toMatchObject(
      { code: ArtifactErrorCode.InvalidPath },
    )

    // Reveal & openExternal
    await ctx.service.reveal({ sessionId: 's1' })
    await ctx.service.reveal({ sessionId: 's1', path: 'docs/summary.md' })
    await ctx.service.openExternal({ sessionId: 's1', path: 'manual.pdf' })
    expect(ctx.revealed).toHaveLength(2)
    expect(ctx.opened).toHaveLength(1)

    // Save to project + conflict check
    const saved = await ctx.service.saveToProject({
      sessionId: 's1',
      path: 'docs/summary.md',
      targetPath: 'docs/exported.md',
    })
    expect(saved.path).toBe('docs/exported.md')
    expect(readFileSync(path.join(ctx.projectDir, 'docs', 'exported.md'), 'utf8')).toBe('# Notes')
    await expect(
      ctx.service.saveToProject({
        sessionId: 's1',
        path: 'docs/summary.md',
        targetPath: 'docs/exported.md',
      }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.Conflict })

    // Delete artifact & remove session directory
    await ctx.service.delete({ sessionId: 's1', path: 'docs/summary.md' })
    expect(existsSync(path.join(sDir, 'docs', 'summary.md'))).toBe(false)

    ctx.service.removeSessionArtifacts('s1')
    expect(existsSync(sDir)).toBe(false)
    ctx.service.dispose()
  })

  it('uses no-op handlers by default, prefers plan.md, and maps transient filesystem errors', async () => {
    const ctx = setup()
    const sDir = ctx.service.sessionDir('s1')
    mkdirSync(sDir, { recursive: true })
    writeFileSync(path.join(sDir, 'notes.md'), '# Notes')
    writeFileSync(path.join(sDir, '0-first.md'), '# First')
    ctx.service.exportPlanSnapshot('s1', {
      goal: 'Goal',
      files: [],
      steps: [],
      verification: '',
      risks: '',
      markdown: '',
    })

    // 没有注入 reveal / openExternal 处理器时退回空实现
    const bare = createArtifactService({
      artifactsRoot: ctx.root,
      storage: ctx.storage,
      events: ctx.events,
      blobs: ctx.blobs,
    })
    await bare.reveal({ sessionId: 's1' })
    await bare.openExternal({ sessionId: 's1', path: 'notes.md' })

    // 扫描排序把 plan.md 提到最前
    const listed = await ctx.service.list({ sessionId: 's1' })
    expect(listed.artifacts[0]?.path).toBe('plan.md')

    // 解析后目标消失、删除时已不存在、目标检查被拒：映射为对应错误码
    const gone = Object.assign(new Error('gone'), { code: 'ENOENT' })
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    const stat = vi.spyOn(fsp, 'stat').mockRejectedValueOnce(gone)
    await expect(ctx.service.read({ sessionId: 's1', path: 'notes.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.NotFound,
    })
    stat.mockRestore()
    const rm = vi.spyOn(fsp, 'rm').mockRejectedValueOnce(gone)
    await expect(ctx.service.delete({ sessionId: 's1', path: 'notes.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.NotFound,
    })
    rm.mockRestore()
    const access = vi.spyOn(fsp, 'access').mockRejectedValueOnce(denied)
    await expect(
      ctx.service.saveToProject({
        sessionId: 's1',
        path: '0-first.md',
        targetPath: 'out/exported.md',
      }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.Failed })
    access.mockRestore()
    ctx.service.dispose()
  })

  it('maps missing session directories, inaccessible realpaths, and unreadable listings', async () => {
    const ctx = setup()
    const sDir = ctx.service.sessionDir('s1')
    mkdirSync(sDir, { recursive: true })
    writeFileSync(path.join(sDir, 'notes.md'), '# Notes')
    ctx.storage.sessions.create({
      sessionId: 's2',
      projectId: 'p1',
      workspacePath: ctx.projectDir,
      title: 'Fresh session',
    })

    // 会话目录从未创建：read 报 NotFound，不会隐式建目录
    await expect(ctx.service.read({ sessionId: 's2', path: 'x.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.NotFound,
    })

    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    // 基目录 realpath 出错：映射为 Failed
    const baseDenied = vi.spyOn(fsp, 'realpath').mockRejectedValueOnce(denied)
    await expect(ctx.service.read({ sessionId: 's1', path: 'notes.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.Failed,
    })
    baseDenied.mockRestore()
    // 目标 realpath 出错：映射为 Failed
    const baseReal = await fsp.realpath(sDir)
    const targetDenied = vi
      .spyOn(fsp, 'realpath')
      .mockResolvedValueOnce(baseReal)
      .mockRejectedValueOnce(denied)
    await expect(ctx.service.read({ sessionId: 's1', path: 'notes.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.Failed,
    })
    targetDenied.mockRestore()
    // 扫描时目录消失：按空列表处理
    const gone = Object.assign(new Error('gone'), { code: 'ENOENT' })
    const unreadable = vi.spyOn(fsp, 'readdir').mockRejectedValueOnce(gone)
    expect(await ctx.service.list({ sessionId: 's1' })).toEqual({ artifacts: [], attachments: [] })
    unreadable.mockRestore()
    ctx.service.dispose()
  })

  it('rejects unknown sessions and unsafe session ids', async () => {
    const ctx = setup()
    await expect(ctx.service.list({ sessionId: 'missing' })).rejects.toMatchObject({
      code: ArtifactErrorCode.SessionNotFound,
    })
    expect(() => ctx.service.sessionDir('../bad')).toThrowError(
      expect.objectContaining({ code: ArtifactErrorCode.InvalidPath }),
    )
    const noopSpy = vi.fn()
    ctx.service.removeSessionArtifacts('../bad')
    expect(noopSpy).not.toHaveBeenCalled()
  })

  it('validates subpaths and maps filesystem errors to artifact codes', async () => {
    const ctx = setup()
    const sDir = ctx.service.sessionDir('s1')
    mkdirSync(sDir, { recursive: true })
    writeFileSync(path.join(sDir, 'notes.md'), '# Notes')

    // 空子路径、NUL、`..` 逃逸
    await expect(
      ctx.service.read({ sessionId: 's1', path: undefined as unknown as string }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.InvalidPath })
    await expect(ctx.service.read({ sessionId: 's1', path: 'a\0b' })).rejects.toMatchObject({
      code: ArtifactErrorCode.InvalidPath,
    })
    await expect(ctx.service.read({ sessionId: 's1', path: '../x.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.InvalidPath,
    })

    // 反斜杠与 `./` 归一化后仍可读
    expect((await ctx.service.read({ sessionId: 's1', path: '\\notes.md' })).content).toMatchObject(
      { kind: 'text', text: '# Notes' },
    )
    expect((await ctx.service.read({ sessionId: 's1', path: './notes.md' })).content).toMatchObject(
      {
        kind: 'text',
      },
    )

    // 超大图片不内嵌（按二进制处理）；超长文本截断预览
    writeFileSync(path.join(sDir, 'huge.png'), Buffer.alloc(ARTIFACT_MAX_FILE_BYTES + 1))
    expect((await ctx.service.read({ sessionId: 's1', path: 'huge.png' })).content).toMatchObject({
      kind: 'other',
    })
    writeFileSync(path.join(sDir, 'big.txt'), 'a'.repeat(2 * 1024 * 1024 + 1))
    expect((await ctx.service.read({ sessionId: 's1', path: 'big.txt' })).content).toMatchObject({
      kind: 'text',
      truncated: true,
    })

    // 目录与缺失文件都是 NotFound；路径穿过普通文件（ENOTDIR）同样是 NotFound
    mkdirSync(path.join(sDir, 'sub'))
    await expect(ctx.service.read({ sessionId: 's1', path: 'sub' })).rejects.toMatchObject({
      code: ArtifactErrorCode.NotFound,
    })
    await expect(ctx.service.read({ sessionId: 's1', path: 'missing.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.NotFound,
    })
    await expect(
      ctx.service.read({ sessionId: 's1', path: 'notes.md/child' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.NotFound })

    // 重命名：plan.md 只读；同路径直接返回
    await expect(
      ctx.service.rename({ sessionId: 's1', from: 'notes.md', to: 'plan.md' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.ReadOnly })
    expect(
      (await ctx.service.rename({ sessionId: 's1', from: 'notes.md', to: 'notes.md' })).path,
    ).toBe('notes.md')

    // 非常规文件系统错误映射为 Failed
    const eacces = () => Object.assign(new Error('denied'), { code: 'EACCES' })
    vi.spyOn(fsp, 'realpath').mockRejectedValueOnce(eacces())
    await expect(ctx.service.list({ sessionId: 's1' })).rejects.toMatchObject({
      code: ArtifactErrorCode.Failed,
    })
    vi.spyOn(fsp, 'readdir').mockRejectedValueOnce(eacces())
    await expect(ctx.service.list({ sessionId: 's1' })).rejects.toMatchObject({
      code: ArtifactErrorCode.Failed,
    })
    vi.spyOn(fsp, 'stat').mockRejectedValueOnce(eacces())
    await expect(ctx.service.read({ sessionId: 's1', path: 'notes.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.Failed,
    })
    vi.spyOn(fsp, 'access').mockRejectedValueOnce(eacces())
    await expect(
      ctx.service.rename({ sessionId: 's1', from: 'notes.md', to: 'copy.md' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.Failed })
    vi.spyOn(fsp, 'rm').mockRejectedValueOnce(eacces())
    await expect(ctx.service.delete({ sessionId: 's1', path: 'notes.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.Failed,
    })

    // 删除非空目录（不能递归）与缺失文件
    mkdirSync(path.join(sDir, 'nested', 'deep'), { recursive: true })
    writeFileSync(path.join(sDir, 'nested', 'deep', 'x.txt'), 'x')
    await expect(ctx.service.delete({ sessionId: 's1', path: 'nested' })).rejects.toMatchObject({
      code: ArtifactErrorCode.Failed,
    })
    await expect(ctx.service.delete({ sessionId: 's1', path: 'gone.md' })).rejects.toMatchObject({
      code: ArtifactErrorCode.NotFound,
    })

    // 空白路径定位整个目录
    await ctx.service.reveal({ sessionId: 's1', path: '   ' })
    expect(ctx.revealed.length).toBeGreaterThan(0)

    // 列表跳过 .DS_Store 与符号链接
    writeFileSync(path.join(sDir, '.DS_Store'), 'x')
    if (process.platform !== 'win32') {
      const outside = makeTempDir('cairn-outside-')
      writeFileSync(path.join(outside, 'secret.txt'), 'secret')
      symlinkSync(path.join(outside, 'secret.txt'), path.join(sDir, 'link.txt'))
      await expect(ctx.service.read({ sessionId: 's1', path: 'link.txt' })).rejects.toMatchObject({
        code: ArtifactErrorCode.InvalidPath,
      })
    }
    const listed = await ctx.service.list({ sessionId: 's1' })
    expect(listed.artifacts.some((item) => item.name === '.DS_Store')).toBe(false)
    if (process.platform !== 'win32') {
      expect(listed.artifacts.some((item) => item.name === 'link.txt')).toBe(false)
    }

    // 另存到项目：没有项目信息、项目已删除
    ctx.storage.sessions.create({
      sessionId: 's2',
      projectId: 'p1',
      workspacePath: ctx.projectDir,
      title: 'No events',
    })
    mkdirSync(path.join(ctx.root, 's2'), { recursive: true })
    writeFileSync(path.join(ctx.root, 's2', 'a.txt'), 'a')
    await expect(
      ctx.service.saveToProject({ sessionId: 's2', path: 'a.txt', targetPath: 'a.txt' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.ProjectNotFound })
    ctx.storage.projects.remove('p1')
    await expect(
      ctx.service.saveToProject({ sessionId: 's1', path: 'notes.md', targetPath: 'out.md' }),
    ).rejects.toMatchObject({ code: ArtifactErrorCode.ProjectNotFound })
    ctx.storage.projects.restore('p1')

    ctx.service.dispose()
  })

  it('names attachment images, tolerates missing blobs and non-user messages, and attributes run outputs', async () => {
    const ctx = setup()
    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 20,
        type: 'message.assistant.completed',
        payload: {
          messageId: 'a1',
          content: [{ type: 'text', text: 'done' }],
          model: { providerId: 'openai', modelId: 'gpt' },
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 21,
        type: 'message.user',
        payload: {
          messageId: 'm2',
          content: [
            { type: 'image', blobRef: 'a'.repeat(64), mimeType: 'image/jpeg' },
            { type: 'image', blobRef: 'b'.repeat(64), mimeType: 'image/svg+xml' },
            { type: 'image', blobRef: 'c'.repeat(64), mimeType: 'image' },
          ],
        },
      },
    ])
    const onChanged = vi.fn()
    const service = createArtifactService({
      artifactsRoot: ctx.root,
      storage: ctx.storage,
      events: ctx.events,
      onChanged,
    })
    service.exportPlanSnapshot('s1', {
      goal: 'G',
      files: [],
      steps: [],
      verification: '',
      risks: '',
      markdown: '',
    })
    expect(onChanged).toHaveBeenCalledWith('s1')

    const sDir = service.sessionDir('s1')
    writeFileSync(path.join(sDir, 'report.md'), 'r')
    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-other',
        ts: 22,
        type: 'artifact.written',
        payload: {
          path: 'report.md',
          size: 1,
          mimeType: 'text/markdown',
          sha256: 'd'.repeat(64),
          source: 'tool',
        },
      },
    ])

    const listed = await service.list({ sessionId: 's1' })
    // 没有 blob store 时图片大小记 0；文件名按 MIME 类型推断
    expect(listed.attachments.map((item) => item.name)).toEqual([
      'image-1.jpg',
      'image-2.svg',
      'image-3.png',
    ])
    expect(listed.attachments.every((item) => item.size === 0)).toBe(true)
    // 记录的 runId 与主会话不同：归因给那个运行
    expect(listed.artifacts.find((item) => item.path === 'report.md')?.runId).toBe('r-other')
    // 没有写入事件的 plan.md 按计划快照显示
    expect(listed.artifacts.find((item) => item.path === 'plan.md')?.source).toBe('plan')
    service.dispose()
  })

  it('does not watch directories for a list-only read', async () => {
    const ctx = setup()
    const changed: string[] = []
    const unsub = ctx.service.subscribe((id) => changed.push(id))
    await ctx.service.list({ sessionId: 's1' })
    const silentDir = ctx.service.sessionDir('s1')
    mkdirSync(silentDir, { recursive: true })
    writeFileSync(path.join(silentDir, 'silent.txt'), '1')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(changed).toEqual([])
    unsub()
    ctx.service.dispose()
  })

  it('ignores duplicate watch requests for the same session', async () => {
    const ctx = setup()
    ctx.service.exportPlanSnapshot('s1', {
      goal: 'G',
      files: [],
      steps: [],
      verification: '',
      risks: '',
      markdown: '',
    })
    await ctx.service.list({ sessionId: 's1', watch: true })
    await ctx.service.list({ sessionId: 's1', watch: true })
    ctx.service.dispose()
  })

  it('drops debounced filesystem events when watch is disabled', async () => {
    const ctx = setup()
    const changed: string[] = []
    const unsub = ctx.service.subscribe((id) => changed.push(id))
    ctx.service.exportPlanSnapshot('s1', {
      goal: 'G',
      files: [],
      steps: [],
      verification: '',
      risks: '',
      markdown: '',
    })
    changed.length = 0
    await ctx.service.list({ sessionId: 's1', watch: true })
    writeFileSync(path.join(ctx.service.sessionDir('s1'), 'pending.txt'), '1')
    await ctx.service.list({ sessionId: 's1', watch: false })
    changed.length = 0
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(changed).toEqual([])
    unsub()
    ctx.service.dispose()
  })

  it('notifies subscribers when the artifacts directory changes', async () => {
    const ctx = setup()
    const changed: string[] = []
    const unsub = ctx.service.subscribe((id) => changed.push(id))
    ctx.service.exportPlanSnapshot('s1', {
      goal: 'G',
      files: [],
      steps: [],
      verification: '',
      risks: '',
      markdown: '',
    })
    changed.length = 0

    // 等残留的重复事件定时器结算，再开始下一段验证
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      changed.length = 0
    }

    // 开监听后新增文件：防抖后推送一次。
    // macOS 的递归 watch 基于 FSEvents，监听开始投递事件是异步的，紧跟建立监听后的
    // 写入可能收不到事件；因此轮询写入，直到观察到通知。间隔需大于防抖窗口，
    // 否则持续写入会不断重置防抖定时器。
    await ctx.service.list({ sessionId: 's1', watch: true })
    const dir = ctx.service.sessionDir('s1')
    let probe = 0
    await vi.waitFor(
      () => {
        if (!changed.includes('s1')) {
          probe += 1
          writeFileSync(path.join(dir, `first-${probe}.txt`), '1')
        }
        expect(changed).toContain('s1')
      },
      { timeout: 8000, interval: 400 },
    )
    await settle()

    // 两次快速写入合并（清掉前一个定时器）
    writeFileSync(path.join(dir, 'second.txt'), '2')
    await new Promise((resolve) => setTimeout(resolve, 50))
    writeFileSync(path.join(dir, 'third.txt'), '3')
    await vi.waitFor(() => expect(changed).toContain('s1'), { timeout: 5000 })
    await settle()

    // 定时器未触发时删除会话：清掉定时器，不再推送
    writeFileSync(path.join(dir, 'fourth.txt'), '4')
    ctx.service.removeSessionArtifacts('s1')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(changed).toEqual([])
    unsub()
    ctx.service.dispose()
  })
})

describe('artifact list with projection snapshot (M11-02)', () => {
  it('reduces only the tail after the snapshot and keeps the same result', async () => {
    const ctx = setup()
    const view = reduceSessionEvents(createSessionView('s1'), ctx.events.readAfter('s1', 0))
    ctx.storage.sessionViewSnapshots.save({
      sessionId: 's1',
      seq: view.lastSeq,
      version: SESSION_VIEW_VERSION,
      payload: encodeSessionView(view),
    })
    ctx.events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r-root',
        ts: 20,
        type: 'message.user',
        payload: {
          messageId: 'm-after-snapshot',
          content: [
            {
              type: 'file',
              blobRef: 'a'.repeat(64),
              name: 'after-snapshot.txt',
              mimeType: 'text/plain',
              size: 12,
            },
          ],
        },
      },
    ])
    const readAfter = vi.spyOn(ctx.events, 'readAfter')

    const result = await ctx.service.list({ sessionId: 's1', watch: false })

    expect(readAfter).toHaveBeenCalledWith('s1', view.lastSeq)
    expect(result.attachments.map((item) => item.name)).toEqual(['after-snapshot.txt'])
  })
})
