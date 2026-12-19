import path from 'node:path'
import { ToolError } from '@cairn/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFixture, toolContext, type Fixture } from './testing/fixture.js'

const mocks = vi.hoisted(() => ({ withFileLock: vi.fn() }))

vi.mock('./file-lock.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, withFileLock: mocks.withFileLock }
})

import { createPathResolver } from './paths.js'
import { FileLockError } from './file-lock.js'
import { runGuardedWrite } from './file-guard.js'
import { createSessionFileState } from './session-file-state.js'

let fx: Fixture
beforeEach(async () => {
  fx = await createFixture()
  mocks.withFileLock.mockReset()
  mocks.withFileLock.mockImplementation(async (_target: string, fn: () => Promise<unknown>) => fn())
})
afterEach(() => fx.dispose())

const codes = {
  NotRead: 'tool.write_file.not_read',
  ChangedSinceRead: 'tool.write_file.changed_since_read',
  Failed: 'tool.write_file.failed',
}

describe('runGuardedWrite', () => {
  it('runs the critical section through the file lock when the content fingerprint matches', async () => {
    const state = createSessionFileState()
    state.record(path.join(fx.root, 'README.md'), Buffer.from('# Demo\n'))
    const result = await runGuardedWrite(
      { path: 'README.md' },
      toolContext(fx.root),
      state,
      codes,
      'written',
      async (absolute) => absolute,
    )
    expect(result).toBe(path.join(fx.root, 'README.md'))
    expect(mocks.withFileLock).toHaveBeenCalledWith(
      path.join(fx.root, 'README.md'),
      expect.any(Function),
    )
  })

  it('wraps a lock timeout in the tool Failed error', async () => {
    mocks.withFileLock.mockRejectedValueOnce(new FileLockError('README.md'))
    const run = vi.fn(async () => 'never')
    const error = await runGuardedWrite(
      { path: 'README.md' },
      toolContext(fx.root),
      createSessionFileState(),
      codes,
      'written',
      run,
    ).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(ToolError)
    expect((error as ToolError).code).toBe(codes.Failed)
    expect(run).not.toHaveBeenCalled()
  })

  it('rethrows non-lock errors from the critical section', async () => {
    mocks.withFileLock.mockRejectedValueOnce(new Error('boom'))
    await expect(
      runGuardedWrite(
        { path: 'README.md' },
        toolContext(fx.root),
        createSessionFileState(),
        codes,
        'edited',
        async () => 'never',
      ),
    ).rejects.toThrow('boom')
  })

  it('skips the lock for artifact paths and when no session state is given', async () => {
    const run = vi.fn(async (absolute: string | undefined) => absolute ?? 'skipped')
    await expect(
      runGuardedWrite(
        { path: 'README.md' },
        toolContext(fx.root),
        undefined,
        codes,
        'written',
        run,
      ),
    ).resolves.toBe('skipped')
    expect(run).toHaveBeenCalledWith(undefined)

    const artifactsDir = path.join(fx.root, '.artifacts')
    const ctx = {
      ...toolContext(fx.root),
      resolvePath: createPathResolver(fx.root, { artifactsDir }),
    }
    run.mockClear()
    await expect(
      runGuardedWrite(
        { path: '@artifacts/notes.md' },
        ctx,
        createSessionFileState(),
        codes,
        'written',
        run,
      ),
    ).resolves.toBe('skipped')
    expect(run).toHaveBeenCalledWith(undefined)
    expect(mocks.withFileLock).not.toHaveBeenCalled()
  })
})
