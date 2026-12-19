// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SafeModeBanner } from './SafeModeBanner.js'

const mockStore = {
  getSafeMode: vi.fn(),
  exportDiagnostics: vi.fn(),
  exitSafeMode: vi.fn(),
}

vi.mock('./store-context.js', () => ({
  useSessionStore: (selector: (s: typeof mockStore) => unknown) => selector(mockStore),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts?.['count'] !== undefined ? `${key}:${opts['count']}` : key,
  }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('SafeModeBanner', () => {
  it('renders nothing when safe mode is disabled', async () => {
    mockStore.getSafeMode.mockResolvedValue({
      enabled: false,
      recentCrashCount: 0,
      disabledServices: [],
    })
    const { container } = render(<SafeModeBanner />)
    await waitFor(() => expect(mockStore.getSafeMode).toHaveBeenCalled())
    expect(container.firstChild).toBeNull()
  })

  it('renders crash_loop banner and triggers export & exit actions', async () => {
    const user = userEvent.setup()
    mockStore.getSafeMode.mockResolvedValue({
      enabled: true,
      reason: 'crash_loop',
      recentCrashCount: 3,
      disabledServices: ['gpu', 'mcp-auto-connect'],
    })
    mockStore.exportDiagnostics.mockResolvedValue({ cancelled: true })
    mockStore.exitSafeMode.mockResolvedValue(undefined)

    render(<SafeModeBanner />)
    expect(await screen.findByTestId('safe-mode-banner')).toBeTruthy()
    expect(screen.getByText('safeMode.title')).toBeTruthy()
    expect(screen.getByText('safeMode.reasonCrashLoop:3')).toBeTruthy()

    await user.click(screen.getByText('safeMode.exportDiagnostics'))
    expect(mockStore.exportDiagnostics).toHaveBeenCalledWith({ includeLogs: true })

    await user.click(screen.getByText('safeMode.exitAndRestart'))
    expect(mockStore.exitSafeMode).toHaveBeenCalledTimes(1)
  })

  it('renders manual safe mode reason and ignores unmount before resolve', async () => {
    let resolveSafeMode!: (val: {
      enabled: boolean
      reason?: 'manual' | 'crash_loop'
      recentCrashCount: number
      disabledServices: string[]
    }) => void
    mockStore.getSafeMode.mockReturnValue(
      new Promise((resolve) => {
        resolveSafeMode = resolve
      }),
    )
    const { unmount } = render(<SafeModeBanner />)
    unmount()
    resolveSafeMode({
      enabled: true,
      reason: 'manual',
      recentCrashCount: 0,
      disabledServices: ['gpu'],
    })

    mockStore.getSafeMode.mockResolvedValue({
      enabled: true,
      reason: 'manual',
      recentCrashCount: 0,
      disabledServices: ['gpu'],
    })
    render(<SafeModeBanner />)
    expect(await screen.findByText('safeMode.reasonManual')).toBeTruthy()
  })

  it('ignores non-function getSafeMode', () => {
    const original = mockStore.getSafeMode
    ;(mockStore as { getSafeMode: unknown }).getSafeMode = undefined
    try {
      const { container } = render(<SafeModeBanner />)
      expect(container.firstChild).toBeNull()
    } finally {
      mockStore.getSafeMode = original
    }
  })

  it('prevents duplicate export calls while export is pending', async () => {
    let resolveExport!: (val: { cancelled: boolean }) => void
    mockStore.getSafeMode.mockResolvedValue({
      enabled: true,
      reason: 'manual',
      recentCrashCount: 0,
      disabledServices: [],
    })
    mockStore.exportDiagnostics.mockReturnValue(
      new Promise((resolve) => {
        resolveExport = resolve
      }),
    )

    render(<SafeModeBanner />)
    const btn = (await screen.findByText('safeMode.exportDiagnostics')) as HTMLButtonElement
    fireEvent.click(btn)
    fireEvent.click(btn)
    expect(mockStore.exportDiagnostics).toHaveBeenCalledTimes(1)
    expect(btn.disabled).toBe(true)
    resolveExport({ cancelled: true })
    await waitFor(() => expect(btn.disabled).toBe(false))
  })
})
