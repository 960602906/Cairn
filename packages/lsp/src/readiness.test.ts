import { describe, expect, it, vi } from 'vitest'
import type { LspClient } from './client.js'
import { retryUntilNonEmpty, waitForDiagnosticPublish } from './readiness.js'

describe('readiness helpers', () => {
  it('stops after timeout when results stay empty', async () => {
    const { values, settled } = await retryUntilNonEmpty(async () => [], {
      timeoutMs: 40,
      intervalMs: 10,
    })
    expect(settled).toBe(false)
    expect(values).toEqual([])
  })

  it('retries until results arrive', async () => {
    let attempts = 0
    const { values, settled } = await retryUntilNonEmpty(
      async () => {
        attempts += 1
        return attempts < 3 ? [] : [{ ok: true }]
      },
      { timeoutMs: 500, intervalMs: 20 },
    )
    expect(settled).toBe(true)
    expect(values).toHaveLength(1)
    expect(attempts).toBeGreaterThanOrEqual(3)
  })

  it('accepts an already-published diagnostic version without afterVersion', async () => {
    const client = {
      getDiagnosticVersion: vi.fn(() => 2),
    } as unknown as LspClient
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 50,
      intervalMs: 10,
    })
    expect(result.published).toBe(true)
    expect(result.version).toBe(2)
  })

  it('reports unpublished when version stays at afterVersion', async () => {
    const client = {
      getDiagnosticVersion: vi.fn(() => 2),
    } as unknown as LspClient
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 50,
      intervalMs: 15,
      afterVersion: 2,
    })
    expect(result.published).toBe(false)
    expect(result.version).toBe(2)
  })

  it('times out when diagnostics never publish', async () => {
    const client = {
      getDiagnosticVersion: vi.fn(() => 0),
    } as unknown as LspClient
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 60,
      intervalMs: 15,
      afterVersion: 0,
    })
    expect(result.published).toBe(false)
    expect(result.version).toBe(0)
  })

  it('waits until diagnostic version exceeds afterVersion', async () => {
    let version = 1
    const client = {
      getDiagnosticVersion: vi.fn(() => version),
    } as unknown as LspClient
    const pending = waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 300,
      intervalMs: 25,
      afterVersion: 1,
    })
    setTimeout(() => {
      version = 2
    }, 50)
    const result = await pending
    expect(result.published).toBe(true)
    expect(result.version).toBe(2)
  })

  it('treats an already-advanced version as published when the wait budget is zero', async () => {
    const client = {
      getDiagnosticVersion: vi.fn(() => 3),
    } as unknown as LspClient
    const result = await waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 0,
      intervalMs: 10,
      afterVersion: 2,
    })
    expect(result).toEqual({ published: true, version: 3 })
  })

  it('waits for diagnostic publish version bumps', async () => {
    let version = 0
    const client = {
      getDiagnosticVersion: vi.fn(() => version),
    } as unknown as LspClient
    const pending = waitForDiagnosticPublish(client, '/ws/a.ts', {
      timeoutMs: 300,
      intervalMs: 30,
    })
    setTimeout(() => {
      version = 1
    }, 60)
    const result = await pending
    expect(result.published).toBe(true)
    expect(result.version).toBe(1)
  })
})
