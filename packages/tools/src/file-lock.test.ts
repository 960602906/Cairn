import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileLockError, withFileLock } from './file-lock.js'

let root: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-lock-test-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

const lockDir = (target: string, lockRoot = root) =>
  path.join(lockRoot, createHash('sha256').update(path.resolve(target)).digest('hex'))

describe('withFileLock', () => {
  it('runs the critical section and releases the lock', async () => {
    const target = path.join(root, 'a.txt')
    await expect(withFileLock(target, async () => 'ok', { root })).resolves.toBe('ok')
    await expect(fs.stat(lockDir(target))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('uses the default temp lock root when no root option is given', async () => {
    const target = path.join(root, 'default-root.txt')
    await expect(withFileLock(target, async () => 'default')).resolves.toBe('default')
  })

  it('serializes concurrent callers for the same file', async () => {
    const target = path.join(root, 'race.txt')
    const order: string[] = []
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const firstStarted = new Promise<void>((resolve) => (started = resolve))
    const first = withFileLock(
      target,
      async () => {
        order.push('first-start')
        started()
        await gate
        order.push('first-end')
        return 'first'
      },
      { root },
    )
    await firstStarted
    const second = withFileLock(
      target,
      async () => {
        order.push('second')
        return 'second'
      },
      // Windows CI can be slow to observe the released lock directory.
      { root, pollMs: 5, timeoutMs: 5_000 },
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(order).toEqual(['first-start'])
    release()
    await expect(first).resolves.toBe('first')
    await expect(second).resolves.toBe('second')
    expect(order).toEqual(['first-start', 'first-end', 'second'])
    await expect(fs.stat(lockDir(target))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('times out with FileLockError and does not run the critical section', async () => {
    const target = path.join(root, 'busy.txt')
    await fs.mkdir(lockDir(target), { recursive: true })
    const run = vi.fn(async () => 'never')
    await expect(
      withFileLock(target, run, { root, timeoutMs: 20, pollMs: 5 }),
    ).rejects.toBeInstanceOf(FileLockError)
    expect(run).not.toHaveBeenCalled()
    await expect(fs.stat(lockDir(target))).resolves.toBeDefined()
  })

  it('clears a stale lock and proceeds', async () => {
    const target = path.join(root, 'stale.txt')
    const dir = lockDir(target)
    await fs.mkdir(dir, { recursive: true })
    const old = new Date(Date.now() - 60_000)
    await fs.utimes(dir, old, old)
    await expect(
      withFileLock(target, async () => 'recovered', { root, staleMs: 1_000, timeoutMs: 500 }),
    ).resolves.toBe('recovered')
  })

  it('retries when the lock disappears between EEXIST and stat', async () => {
    const target = path.join(root, 'vanished.txt')
    const dir = lockDir(target)
    await fs.mkdir(dir, { recursive: true })
    const originalStat = fs.stat
    let first = true
    const spy = vi.spyOn(fs, 'stat').mockImplementation((async (
      file: Parameters<typeof fs.stat>[0],
      options?: Parameters<typeof fs.stat>[1],
    ) => {
      if (first) {
        first = false
        await fs.rm(dir, { recursive: true, force: true })
        throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      }
      return originalStat.call(fs, file, options)
    }) as typeof fs.stat)
    try {
      await expect(
        withFileLock(target, async () => 'retried', { root, pollMs: 5, timeoutMs: 500 }),
      ).resolves.toBe('retried')
    } finally {
      spy.mockRestore()
    }
  })

  it('propagates non-EEXIST mkdir errors', async () => {
    const target = path.join(root, 'denied.txt')
    const dir = lockDir(target)
    const originalMkdir = fs.mkdir
    const spy = vi.spyOn(fs, 'mkdir').mockImplementation((async (
      targetPath: Parameters<typeof fs.mkdir>[0],
      options?: Parameters<typeof fs.mkdir>[1],
    ) => {
      if (String(targetPath) === dir) {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      }
      return originalMkdir.call(fs, targetPath, options)
    }) as typeof fs.mkdir)
    const run = vi.fn(async () => 'never')
    try {
      await expect(withFileLock(target, run, { root })).rejects.toMatchObject({ code: 'EACCES' })
      expect(run).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('still returns the critical-section result when releasing the lock fails', async () => {
    const target = path.join(root, 'cleanup.txt')
    const dir = lockDir(target)
    const originalRm = fs.rm
    let first = true
    const spy = vi.spyOn(fs, 'rm').mockImplementation((async (
      targetPath: Parameters<typeof fs.rm>[0],
      options?: Parameters<typeof fs.rm>[1],
    ) => {
      if (first && String(targetPath) === dir) {
        first = false
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      }
      return originalRm.call(fs, targetPath, options)
    }) as typeof fs.rm)
    try {
      await expect(withFileLock(target, async () => 'done', { root })).resolves.toBe('done')
    } finally {
      spy.mockRestore()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
