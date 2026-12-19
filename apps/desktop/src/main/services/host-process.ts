/**
 * 启动 agent 宿主进程（M0-13c，ADR-0003，架构 §4、§15.3）。
 *
 * 用 `utilityProcess.fork` 启动 `agent-host.js`，再用 `MessageChannelMain` 建立专用的 MessagePort：
 * 主进程保留 `port1`，把 `port2` 随 `{ type: 'cairn.port' }` 消息转交给宿主。之后主进程与宿主
 * 之间的 RPC 只走这个端口（凭据在 M1 也只经它传递，ADR-0010）。
 *
 * Electron 对象以结构化接口注入，便于在 Node 中测试。
 */
import type { RpcChannel } from '@cairn/protocol'
import { HOST_PORT_MESSAGE, portChannel, type MessagePortMainLike } from '../../shared/host-port.js'

/** 正在运行的宿主进程。 */
export interface HostProcess {
  /** 与宿主之间的 RPC 通道（MessagePort）。 */
  readonly channel: RpcChannel
  readonly pid: number | undefined
  /** 强制结束进程。 */
  kill(): void
  /** 进程退出时调用一次（`code` 为退出码）。 */
  onExit(listener: (code: number) => void): void
}

export type SpawnHost = (sessionId: string) => HostProcess

/** 宿主进程的服务名，也是 `app.getAppMetrics()` 中该进程的名称。 */
export const HOST_SERVICE_NAME = 'Cairn Agent Host'

export interface UtilityProcessLike {
  readonly pid: number | undefined
  postMessage(message: unknown, transfer?: MessagePortMainLike[]): void
  kill(): boolean
  once(event: 'exit', listener: (code: number) => void): unknown
}

export interface UtilityHostSpawnerOptions {
  /** 构建后的宿主入口（`out/main/agent-host.js`）。 */
  readonly entry: string
  readonly fork: (
    modulePath: string,
    args: string[],
    options: { serviceName: string; env?: Record<string, string> },
  ) => UtilityProcessLike
  readonly createMessageChannel: () => { port1: MessagePortMainLike; port2: MessagePortMainLike }
  /** 宿主进程的环境变量；不给出时继承主进程的环境变量。 */
  readonly env?: Record<string, string>
}

export interface PrewarmedHostSpawner {
  readonly spawn: SpawnHost
  /** 在后台预热一个空置宿主进程，已有热备或已释放时无操作。 */
  warm(): void
  /** 退出时杀掉尚未领用的热备进程并停止后续预热。 */
  dispose(): void
}

export interface PrewarmedHostSpawnerOptions {
  /** 热备进程被领用后补充下一个热备的延迟（毫秒），默认 200ms，避免与当前会话启动争抢资源。 */
  readonly replenishDelayMs?: number
  /** 是否启用热备；未传时读取 `CAIRN_DISABLE_HOST_PREWARM !== '1'`。 */
  readonly enabled?: boolean
}

/**
 * 为 `SpawnHost` 维护一个后台热备进程，把 `utilityProcess.fork` 与端口握手提前到用户发消息之前。
 */
export function createPrewarmedHostSpawner(
  inner: SpawnHost,
  options: PrewarmedHostSpawnerOptions = {},
): PrewarmedHostSpawner {
  const replenishDelayMs = options.replenishDelayMs ?? 200
  const enabled = options.enabled ?? process.env['CAIRN_DISABLE_HOST_PREWARM'] !== '1'
  let standby: HostProcess | undefined
  let disposed = false
  let replenishTimer: ReturnType<typeof setTimeout> | undefined

  const warm = () => {
    if (!enabled || disposed || standby) return
    const proc = inner('__standby__')
    standby = proc
    proc.onExit(() => {
      if (standby === proc) standby = undefined
    })
  }

  const scheduleReplenish = () => {
    if (disposed || replenishTimer !== undefined) return
    replenishTimer = setTimeout(() => {
      replenishTimer = undefined
      warm()
    }, replenishDelayMs)
  }

  return {
    spawn: (sessionId) => {
      if (standby) {
        const claimed = standby
        standby = undefined
        scheduleReplenish()
        return claimed
      }
      return inner(sessionId)
    },
    warm,
    dispose: () => {
      disposed = true
      if (replenishTimer !== undefined) {
        clearTimeout(replenishTimer)
        replenishTimer = undefined
      }
      const current = standby
      standby = undefined
      current?.kill()
    },
  }
}

export function createUtilityHostSpawner(options: UtilityHostSpawnerOptions): SpawnHost {
  return () => {
    const child = options.fork(options.entry, [], {
      serviceName: HOST_SERVICE_NAME,
      ...(options.env ? { env: options.env } : {}),
    })
    const { port1, port2 } = options.createMessageChannel()
    child.postMessage({ type: HOST_PORT_MESSAGE }, [port2])
    port1.start()
    let exited = false
    const exitListeners: ((code: number) => void)[] = []
    child.once('exit', (code) => {
      exited = true
      port1.close()
      for (const listener of exitListeners) listener(code)
    })
    return {
      channel: portChannel(port1),
      pid: child.pid,
      kill: () => {
        if (!exited) child.kill()
      },
      onExit: (listener) => {
        exitListeners.push(listener)
      },
    }
  }
}
