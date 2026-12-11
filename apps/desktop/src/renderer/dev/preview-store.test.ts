import { describe, expect, it } from 'vitest'
import {
  createPreviewMainApi,
  createPreviewStore,
  PREVIEW_CHANGES,
  PREVIEW_SESSION,
} from './preview-store.js'

describe('preview store', () => {
  it('seeds the preview session changes', () => {
    const store = createPreviewStore()
    expect(store.getState().changes[PREVIEW_SESSION]).toEqual(PREVIEW_CHANGES)
  })

  it('serves file content for preview change ids', async () => {
    const api = createPreviewMainApi()
    const c1 = await api.request('changes.content', {
      sessionId: PREVIEW_SESSION,
      changeId: 'c1',
    })
    expect(c1).toMatchObject({ before: { kind: 'text' }, after: { kind: 'text' } })
    await expect(
      api.request('changes.content', { sessionId: PREVIEW_SESSION, changeId: 'missing' }),
    ).resolves.toEqual(undefined)
    await expect(api.request('approval.pending', { sessionId: PREVIEW_SESSION })).resolves.toEqual(
      {},
    )

    const c2 = await api.request('changes.content', {
      sessionId: PREVIEW_SESSION,
      changeId: 'c2',
    })
    expect(c2).toMatchObject({ after: { kind: 'text' } })

    const c3 = await api.request('changes.content', {
      sessionId: PREVIEW_SESSION,
      changeId: 'c3',
    })
    expect(c3).toMatchObject({ before: { kind: 'text' } })
  })
})
