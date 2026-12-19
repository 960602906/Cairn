/**
 * 运行时资源采样（启动 trace 的补充）：活动监视器里的“线程”“端口”是 macOS 层面的计数，
 * Electron 没有直接 API。开启 `CAIRN_STARTUP_TRACE=1` 或开发版时，启动后输出主进程线程数、
 * 打开的文件数与各 Electron 进程的内存/CPU，并允许 `kill -USR2 <pid>` 随时再采一次。
 *
 * 线程数读取 Linux 的 `/proc/<pid>/status` 或 macOS 的 `ps -M`；Windows 没有等价命令，只输出
 * 其余指标。采样会 spawn 一次 `ps`、枚举一次 `/dev/fd`，因此只在 trace 模式安装，生产零开销。
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { app, type ProcessMetric } from 'electron'

export interface ProcessSnapshot {
  readonly pid: number
  readonly type: string
  readonly serviceName?: string
  readonly memoryMB: number
  readonly cpuPercent: number
}

export interface RuntimeSnapshot {
  readonly mainPid: number
  readonly threads?: number
  readonly openFiles?: number
  readonly rssMB: number
  readonly processes: readonly ProcessSnapshot[]
  readonly totalMemoryMB: number
}

/** 采样源；测试注入，生产全部走默认实现。 */
export interface RuntimeSnapshotSources {
  readonly pid?: number
  readonly metrics?: () => readonly ProcessMetric[]
  readonly threads?: () => number | undefined
  readonly openFiles?: () => number | undefined
  readonly rssBytes?: () => number
}

const KB_PER_MB = 1024
const BYTES_PER_MB = 1024 * 1024

function roundMegabytes(megabytes: number): number {
  return Math.round(megabytes * 10) / 10
}

/** 解析 Linux `/proc/<pid>/status` 的 `Threads:` 行。 */
export function parseLinuxThreads(status: string): number | undefined {
  const match = /^Threads:\s*(\d+)\s*$/m.exec(status)
  return match?.[1] === undefined ? undefined : Number(match[1])
}

/** 解析 macOS `ps -M -p <pid>` 的输出：第一行是表头，之后每个线程一行。 */
export function parsePsThreads(output: string): number | undefined {
  const lines = output.split('\n').filter((line) => line.trim() !== '')
  return lines.length > 1 ? lines.length - 1 : undefined
}

export function countThreads(pid = process.pid, platform = process.platform): number | undefined {
  try {
    if (platform === 'linux') return parseLinuxThreads(readFileSync(`/proc/${pid}/status`, 'utf8'))
    if (platform === 'darwin') {
      const output = execFileSync('ps', ['-M', '-p', String(pid)], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2000,
      })
      return parsePsThreads(output)
    }
  } catch {
    // 采样失败只影响诊断输出，不能影响启动。
  }
  return undefined
}

export function countOpenFiles(platform = process.platform, fdDir = '/dev/fd'): number | undefined {
  if (platform === 'win32') return undefined
  try {
    // macOS 与 Linux 都提供 /dev/fd；这里只数本进程的 fd，不 spawn lsof。
    return readdirSync(fdDir).length
  } catch {
    return undefined
  }
}

export function collectRuntimeSnapshot(sources: RuntimeSnapshotSources = {}): RuntimeSnapshot {
  const metrics = (sources.metrics ?? (() => app.getAppMetrics()))()
  const processes = metrics.map((metric) => ({
    pid: metric.pid,
    type: metric.type,
    ...(metric.serviceName === undefined ? {} : { serviceName: metric.serviceName }),
    memoryMB: roundMegabytes(metric.memory.workingSetSize / KB_PER_MB),
    cpuPercent: Math.round(metric.cpu.percentCPUUsage * 10) / 10,
  }))
  const threads = (sources.threads ?? countThreads)()
  const openFiles = (sources.openFiles ?? countOpenFiles)()
  const rssBytes = (sources.rssBytes ?? (() => process.memoryUsage.rss()))()
  return {
    mainPid: sources.pid ?? process.pid,
    ...(threads === undefined ? {} : { threads }),
    ...(openFiles === undefined ? {} : { openFiles }),
    rssMB: roundMegabytes(rssBytes / BYTES_PER_MB),
    processes,
    totalMemoryMB: roundMegabytes(processes.reduce((sum, entry) => sum + entry.memoryMB, 0)),
  }
}

export function formatRuntimeSnapshot(snapshot: RuntimeSnapshot, label: string): string {
  const head = `[runtime] ${label} threads=${snapshot.threads ?? 'n/a'} fds=${snapshot.openFiles ?? 'n/a'} rss=${snapshot.rssMB}MB total=${snapshot.totalMemoryMB}MB`
  const perProcess = snapshot.processes
    .map((entry) => {
      const name =
        entry.serviceName === undefined ? entry.type : `${entry.type}:${entry.serviceName}`
      return `${name}(${entry.pid})=${entry.memoryMB}MB/${entry.cpuPercent}%`
    })
    .join(' ')
  return perProcess === '' ? head : `${head} | ${perProcess}`
}

export function logRuntimeSnapshot(
  label: string,
  log: (line: string) => void = console.info,
): RuntimeSnapshot {
  const snapshot = collectRuntimeSnapshot()
  log(formatRuntimeSnapshot(snapshot, label))
  return snapshot
}

let probeInstalled = false

/**
 * 安装按需采样：收到 `SIGUSR2` 时输出一次快照，便于在操作前后各采一次。
 * Windows 没有 SIGUSR2，只保留启动时的快照；调用方负责确认处于 trace 模式。
 */
export function installRuntimeProbe(platform = process.platform): void {
  if (probeInstalled || platform === 'win32') return
  probeInstalled = true
  process.on('SIGUSR2', () => logRuntimeSnapshot('on_demand'))
}
