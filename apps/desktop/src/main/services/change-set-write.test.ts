import fs from 'node:fs/promises'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChangeSetFileKinds } from '@cairn/protocol'
import type { ChangeSetFileRecord } from '@cairn/storage'
import { writeContent, writeToWorkspace } from './change-set-write.js'

function fileRec(
  overrides: Partial<ChangeSetFileRecord> & Pick<ChangeSetFileRecord, 'path' | 'kind'>,
): ChangeSetFileRecord {
  return {
    changeSetId: 'cs1',
    status: 'pending',
    added: 0,
    removed: 0,
    binary: false,
    large: false,
    ...overrides,
  }
}

describe('change-set-write', () => {
  const dirs: string[] = []
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-csw-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('writes files, removes exact-case files, and maps missing blobs and invalid paths to RpcError', async () => {
    const ws = makeDir()
    const blobs = {
      get: vi.fn(async (hash: string) =>
        hash === 'h1' ? Buffer.from('hello', 'utf8') : undefined,
      ),
      put: vi.fn(),
      has: vi.fn(),
      delete: vi.fn(),
    }

    await writeToWorkspace(
      ws,
      fileRec({ path: 'sub/a.txt', kind: ChangeSetFileKinds.ADDED, contentHash: 'h1' }),
      blobs as never,
    )
    expect(readFileSync(join(ws, 'sub/a.txt'), 'utf8')).toBe('hello')

    // Remove non-existent file in existing dir -> keeps existing file
    await writeToWorkspace(
      ws,
      fileRec({ path: 'sub/other.txt', kind: ChangeSetFileKinds.REMOVED }),
      blobs as never,
    )
    expect(readFileSync(join(ws, 'sub/a.txt'), 'utf8')).toBe('hello')

    // Remove exact case -> deletes file
    await writeToWorkspace(
      ws,
      fileRec({ path: 'sub/a.txt', kind: ChangeSetFileKinds.REMOVED }),
      blobs as never,
    )

    // Remove in missing parent dir -> no-op
    await writeToWorkspace(
      ws,
      fileRec({ path: 'no-such-dir/x.txt', kind: ChangeSetFileKinds.REMOVED }),
      blobs as never,
    )

    writeFileSync(join(ws, 'not-a-dir'), 'block')
    await writeToWorkspace(
      ws,
      fileRec({ path: 'not-a-dir/child.txt', kind: ChangeSetFileKinds.REMOVED }),
      blobs as never,
    )

    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' as const })
    const readdirSpy = vi.spyOn(fs, 'readdir').mockRejectedValueOnce(eacces)
    await expect(
      writeToWorkspace(
        ws,
        fileRec({ path: 'sub/a.txt', kind: ChangeSetFileKinds.REMOVED }),
        blobs as never,
      ),
    ).rejects.toThrow(/failed/)
    readdirSpy.mockRestore()

    // Missing contentHash & missing blob -> BlobMissing
    await expect(
      writeToWorkspace(
        ws,
        fileRec({ path: 'x.txt', kind: ChangeSetFileKinds.MODIFIED }),
        blobs as never,
      ),
    ).rejects.toThrow(/blob_missing/)
    await expect(
      writeToWorkspace(
        ws,
        fileRec({ path: 'x.txt', kind: ChangeSetFileKinds.MODIFIED, contentHash: 'missing' }),
        blobs as never,
      ),
    ).rejects.toThrow(/blob_missing/)

    // Path traversal -> RpcError
    await expect(
      writeToWorkspace(
        ws,
        fileRec({ path: '../escape.txt', kind: ChangeSetFileKinds.ADDED, contentHash: 'h1' }),
        blobs as never,
      ),
    ).rejects.toThrow()

    // Write failure (target path is an existing directory)
    mkdirSync(join(ws, 'as-dir'), { recursive: true })
    await expect(
      writeToWorkspace(
        ws,
        fileRec({ path: 'as-dir', kind: ChangeSetFileKinds.ADDED, contentHash: 'h1' }),
        blobs as never,
      ),
    ).rejects.toThrow(/failed/)

    // writeContent: success, invalid path, and write failure
    await writeContent(ws, 'merged/out.txt', Buffer.from('merged', 'utf8'))
    expect(readFileSync(join(ws, 'merged/out.txt'), 'utf8')).toBe('merged')
    await expect(writeContent(ws, '../bad.txt', Buffer.from('x'))).rejects.toThrow()
    await expect(writeContent(ws, 'as-dir', Buffer.from('x'))).rejects.toThrow(/failed/)
  })
})
