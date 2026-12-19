// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SlashCommandSummary } from '@cairn/protocol'
import { useSlashCommands } from './useSlashCommands.js'

vi.mock('../idle.js', () => ({
  onIdle: (run: () => void) => {
    run()
    return () => undefined
  },
}))

const command = (name: string): SlashCommandSummary => ({
  name,
  description: `${name} description`,
  source: 'project',
  shadowed: false,
})

describe('useSlashCommands', () => {
  it('loads commands for the trimmed workspace and defaults to an empty list', async () => {
    const list = vi.fn(async () => [command('review')])
    const first = renderHook(() => useSlashCommands(list, '  /work  '))
    await waitFor(() => expect(first.result.current).toHaveLength(1))
    expect(list).toHaveBeenCalledWith({ workspacePath: '/work' })
    first.unmount()

    const empty = vi.fn(async () => undefined)
    const second = renderHook(() => useSlashCommands(empty, undefined))
    await waitFor(() => expect(empty).toHaveBeenCalledWith({}))
    expect(second.result.current).toEqual([])
    second.unmount()

    const blank = vi.fn(async () => [])
    const third = renderHook(() => useSlashCommands(blank, '   '))
    await waitFor(() => expect(blank).toHaveBeenCalledWith({}))
    third.unmount()
  })

  it('does nothing without a loader', () => {
    const { result } = renderHook(() => useSlashCommands(undefined, '/work'))
    expect(result.current).toEqual([])
  })

  it('ignores a resolution after unmount', async () => {
    let resolve: ((value: SlashCommandSummary[] | undefined) => void) | undefined
    const list = vi.fn(
      () =>
        new Promise<SlashCommandSummary[] | undefined>((done) => {
          resolve = done
        }),
    )
    const { unmount } = renderHook(() => useSlashCommands(list, '/work'))
    expect(list).toHaveBeenCalledWith({ workspacePath: '/work' })
    unmount()
    resolve?.([command('late')])
    await Promise.resolve()
  })
})
