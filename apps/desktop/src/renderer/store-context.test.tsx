// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useSessionStore, useSessionStoreApi } from './store-context.js'

describe('store-context guards', () => {
  it('throws when useSessionStore is called outside SessionStoreProvider', () => {
    expect(() => renderHook(() => useSessionStore((s) => s.getSafeMode))).toThrow(
      'useSessionStore must be used inside SessionStoreProvider',
    )
  })

  it('throws when useSessionStoreApi is called outside SessionStoreProvider', () => {
    expect(() => renderHook(() => useSessionStoreApi())).toThrow(
      'useSessionStore must be used inside SessionStoreProvider',
    )
  })
})
