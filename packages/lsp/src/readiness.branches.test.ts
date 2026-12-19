import { describe, expect, it, vi } from 'vitest'
import type { LspClient } from './client.js'
import { retryUntilNonEmpty, sleep, waitForDiagnosticPublish } from './readiness.js'

describe('readiness branches', () => {
  it('exposes sleep as a promise-based delay', async () => {
    const start = Date.now()
    await sleep(25)
    expect(Date.now() - start).toBeGreaterThanOrEqual(20)
  })

  it('returns an unsettled empty result when polling never finds values', async () => {
    const query = vi.fn(async () => [] as string[])
    const { values, settled } = await retryUntilNonEmpty(query, {
      timeoutMs: 45,
      intervalMs: 12,
    })
    expect(settled).toBe(false)
    expect(values).toEqual([])
    expect(query.mock.calls.length).toBeGreaterThan(1)
  })

  it('publishes when diagnostics become available without an afterVersion gate', async () => {
    let version = 0
    const client = {
      getDiagnosticVersion: vi.fn(() => version),
    } as unknown as LspClient
    setTimeout(() => {
      version = 2
    }, 15)
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 120,
      intervalMs: 5,
    })
    expect(result).toEqual({ published: true, version: 2 })
  })

  it('returns immediately when the first query is already non-empty', async () => {
    const query = vi.fn(async () => ['ready'])
    const { values, settled } = await retryUntilNonEmpty(query, {
      timeoutMs: 200,
      intervalMs: 20,
    })
    expect(values).toEqual(['ready'])
    expect(settled).toBe(true)
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('publishes when diagnostics cross the afterVersion threshold in the wait loop', async () => {
    let version = 4
    const client = {
      getDiagnosticVersion: vi.fn(() => version),
    } as unknown as LspClient
    setTimeout(() => {
      version = 6
    }, 15)
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 150,
      intervalMs: 5,
      afterVersion: 5,
    })
    expect(result).toEqual({ published: true, version: 6 })
  })

  it('treats a final diagnostic version past afterVersion as published on timeout', async () => {
    const client = {
      getDiagnosticVersion: vi.fn(() => 7),
    } as unknown as LspClient
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 0,
      intervalMs: 10,
      afterVersion: 5,
    })
    expect(result).toEqual({ published: true, version: 7 })
  })

  it('reports unpublished when diagnostics never become positive without an afterVersion gate', async () => {
    const client = {
      getDiagnosticVersion: vi.fn(() => 0),
    } as unknown as LspClient
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 0,
      intervalMs: 10,
    })
    expect(result).toEqual({ published: false, version: 0 })
  })

  it('polls until timeout when diagnostics never cross afterVersion', async () => {
    vi.useFakeTimers()
    const client = {
      getDiagnosticVersion: vi.fn(() => 3),
    } as unknown as LspClient
    const resultPromise = waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 100,
      intervalMs: 10,
      afterVersion: 10,
    })
    await vi.advanceTimersByTimeAsync(120)
    const result = await resultPromise
    expect(result).toEqual({ published: false, version: 3 })
    expect(client.getDiagnosticVersion).toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('reports unpublished when diagnostics never advance past afterVersion', async () => {
    const client = {
      getDiagnosticVersion: vi.fn(() => 1),
    } as unknown as LspClient
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 0,
      intervalMs: 10,
      afterVersion: 5,
    })
    expect(result).toEqual({ published: false, version: 1 })
  })
})
