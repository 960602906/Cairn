import { describe, expect, it, vi } from 'vitest'
import type { ProcessMetric } from 'electron'

const { getAppMetrics } = vi.hoisted(() => ({ getAppMetrics: vi.fn() }))

vi.mock('electron', () => ({ app: { getAppMetrics } }))

import {
  collectRuntimeSnapshot,
  countOpenFiles,
  countThreads,
  formatRuntimeSnapshot,
  installRuntimeProbe,
  logRuntimeSnapshot,
  parseLinuxThreads,
  parsePsThreads,
} from './runtime-metrics.js'

function metric(overrides: Partial<ProcessMetric> = {}): ProcessMetric {
  return {
    pid: 1,
    type: 'Browser',
    creationTime: 0,
    cpu: { percentCPUUsage: 1.25, idleWakeupsPerSecond: 0 },
    memory: { workingSetSize: 150 * 1024, peakWorkingSetSize: 0 },
    ...overrides,
  }
}

describe('runtime metrics', () => {
  it('parses thread counts from Linux status and macOS ps output', () => {
    expect(parseLinuxThreads('Name:\tCairn\nThreads:\t47\nVmRSS:\t1 kB\n')).toBe(47)
    expect(parseLinuxThreads('Name:\tCairn\n')).toBeUndefined()
    expect(
      parsePsThreads(
        'USER PID TT %CPU STAT PRI STIME UTIME COMMAND\nqinyang 1 ?? 1.0 S 47T 0:00 0:00\n 1 0.0 S 37T 0:00 0:00\n',
      ),
    ).toBe(2)
    expect(parsePsThreads('USER PID TT %CPU STAT PRI STIME UTIME COMMAND\n')).toBeUndefined()
    expect(parsePsThreads('')).toBeUndefined()
  })

  it('counts open files only where /dev/fd exists', () => {
    expect(countOpenFiles('win32')).toBeUndefined()
    if (process.platform !== 'win32') expect(countOpenFiles()).toBeGreaterThan(0)
    expect(countOpenFiles('darwin', '/definitely/not/a/real/fd/dir')).toBeUndefined()
  })

  it('returns undefined when the OS thread probe fails', () => {
    expect(countThreads(-1, 'darwin')).toBeUndefined()
    expect(countThreads(-1, 'linux')).toBeUndefined()
    expect(countThreads(1, 'win32')).toBeUndefined()
  })

  it('builds a snapshot with per-process memory rounded to one decimal', () => {
    const snapshot = collectRuntimeSnapshot({
      pid: 1234,
      metrics: () => [
        metric({ pid: 1234, memory: { workingSetSize: 157 * 1024, peakWorkingSetSize: 0 } }),
        metric({
          pid: 55,
          type: 'GPU',
          serviceName: 'gpu',
          memory: { workingSetSize: 512, peakWorkingSetSize: 0 },
        }),
        metric({ pid: 56, type: 'Utility' }),
      ],
      threads: () => 47,
      openFiles: () => 150,
      rssBytes: () => 300 * 1024 * 1024,
    })
    expect(snapshot).toEqual({
      mainPid: 1234,
      threads: 47,
      openFiles: 150,
      rssMB: 300,
      totalMemoryMB: 307.5,
      processes: [
        { pid: 1234, type: 'Browser', memoryMB: 157, cpuPercent: 1.3 },
        { pid: 55, type: 'GPU', serviceName: 'gpu', memoryMB: 0.5, cpuPercent: 1.3 },
        { pid: 56, type: 'Utility', memoryMB: 150, cpuPercent: 1.3 },
      ],
    })
  })

  it('omits unavailable thread and file counts', () => {
    const snapshot = collectRuntimeSnapshot({
      metrics: () => [],
      threads: () => undefined,
      openFiles: () => undefined,
      rssBytes: () => 0,
    })
    expect(snapshot).not.toHaveProperty('threads')
    expect(snapshot).not.toHaveProperty('openFiles')
    expect(snapshot.totalMemoryMB).toBe(0)
  })

  it('formats a one-line summary with each process', () => {
    const line = formatRuntimeSnapshot(
      {
        mainPid: 1,
        threads: 47,
        openFiles: 150,
        rssMB: 150,
        totalMemoryMB: 350,
        processes: [
          { pid: 1, type: 'Browser', memoryMB: 150, cpuPercent: 1 },
          { pid: 2, type: 'GPU', serviceName: 'gpu', memoryMB: 200, cpuPercent: 0.5 },
        ],
      },
      'window_shown',
    )
    expect(line).toBe(
      '[runtime] window_shown threads=47 fds=150 rss=150MB total=350MB | Browser(1)=150MB/1% GPU:gpu(2)=200MB/0.5%',
    )
  })

  it('formats a summary without processes and missing counts', () => {
    expect(
      formatRuntimeSnapshot({ mainPid: 1, rssMB: 10, totalMemoryMB: 0, processes: [] }, 'startup'),
    ).toBe('[runtime] startup threads=n/a fds=n/a rss=10MB total=0MB')
  })

  it('logs the snapshot through the injected logger', () => {
    getAppMetrics.mockReturnValue([metric({ pid: 9 })])
    const log = vi.fn()
    const snapshot = logRuntimeSnapshot('renderer_loaded', log)
    expect(snapshot.mainPid).toBe(process.pid)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[runtime] renderer_loaded'))
  })

  it('installs the SIGUSR2 probe once and skips Windows', () => {
    const on = vi.spyOn(process, 'on')
    installRuntimeProbe('win32')
    expect(on.mock.calls.filter(([event]) => event === 'SIGUSR2')).toHaveLength(0)
    installRuntimeProbe('darwin')
    const registrations = on.mock.calls.filter(([event]) => event === 'SIGUSR2')
    expect(registrations).toHaveLength(1)
    installRuntimeProbe('darwin')
    expect(on.mock.calls.filter(([event]) => event === 'SIGUSR2')).toHaveLength(1)
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const listener = registrations[0]?.[1] as () => void
    listener()
    expect(info).toHaveBeenCalledWith(expect.stringContaining('[runtime] on_demand'))
    info.mockRestore()
    on.mockRestore()
  })
})
