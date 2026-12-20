/**
 * stdio LSP JSON-RPC 2.0 传输层：按 UTF-8 字节长度解析 `Content-Length` 帧，
 * 支持并发请求、超时取消、服务端通知订阅与进程异常退出清理。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { languageServerProcessEnv, resolveLanguageServerSpawn } from './spawn-command.js'

export interface JsonRpcMessage {
  readonly jsonrpc?: string
  readonly id?: number | string
  readonly method?: string
  readonly params?: unknown
  readonly result?: unknown
  readonly error?: { readonly code?: number; readonly message?: string; readonly data?: unknown }
}

export interface LspTransportOptions {
  readonly command: string
  readonly args?: readonly string[]
  readonly cwd: string
  readonly env?: NodeJS.ProcessEnv
  readonly onExit?: (code: number | null, signal: NodeJS.Signals | null) => void
}

const HEADER_SEPARATOR = Buffer.from('\r\n\r\n', 'ascii')

export { shouldSpawnLanguageServerInShell } from './spawn-shell.js'

export class LspJsonRpcTransport {
  private readonly child: ChildProcess
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0)
  private nextId = 1
  private closed = false
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void
      readonly reject: (reason: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()
  private readonly notificationListeners = new Set<(method: string, params: unknown) => void>()

  constructor(options: LspTransportOptions) {
    const spawnSpec = resolveLanguageServerSpawn(options.command, options.args ?? [])
    const baseEnv = options.env ?? process.env
    this.child = spawn(spawnSpec.command, spawnSpec.args, {
      cwd: options.cwd,
      env: languageServerProcessEnv(spawnSpec.command, baseEnv),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: spawnSpec.shell,
    })

    this.child.stdout?.on('data', (chunk: Buffer) => {
      this.handleChunk(chunk)
    })
    this.child.stderr?.on('data', () => {
      // 忽略服务端 stderr 日志，避免未消费导致管道阻塞。
    })
    // 子进程退出或关闭管道后，异步写入 stdin 会触发 EPIPE；这里消费错误，
    // 由 exit/error 处理器拒绝挂起请求并标记传输层关闭。
    this.child.stdin?.on('error', () => {})
    this.child.on('error', (error) => {
      this.rejectAll(error instanceof Error ? error : new Error(String(error)))
    })
    this.child.on('exit', (code, signal) => {
      this.closed = true
      this.rejectAll(
        new Error(`LSP process exited (code=${String(code)}, signal=${String(signal)})`),
      )
      options.onExit?.(code, signal)
    })
  }

  get isClosed(): boolean {
    return this.closed
  }

  onNotification(listener: (method: string, params: unknown) => void): () => void {
    this.notificationListeners.add(listener)
    return () => {
      this.notificationListeners.delete(listener)
    }
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return
    this.writeFrame({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 5_000): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`LSP transport closed before ${method}`))
    }
    const id = this.nextId
    this.nextId += 1
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`LSP request timed out: ${method} (${timeoutMs}ms)`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })
      this.writeFrame({
        jsonrpc: '2.0',
        id,
        method,
        ...(params === undefined ? {} : { params }),
      })
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.rejectAll(new Error('LSP transport closed'))
    try {
      this.child.stdin?.end()
    } catch {
      // ignore
    }
    try {
      this.child.kill()
    } catch {
      // ignore
    }
  }

  private writeFrame(payload: object): void {
    const body = Buffer.from(JSON.stringify(payload), 'utf8')
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii')
    try {
      this.child.stdin?.write(Buffer.concat([header, body]))
    } catch {
      // stdin 已关闭时由 exit/error 清理
    }
  }

  private handleChunk(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length > 0) {
      const headerEnd = this.buffer.indexOf(HEADER_SEPARATOR)
      if (headerEnd === -1) return
      const headerText = this.buffer.subarray(0, headerEnd).toString('ascii')
      const match = /Content-Length:\s*(\d+)/i.exec(headerText)
      if (!match) {
        // 丢弃异常头部直到分隔符后，防止卡死帧解析。
        this.buffer = this.buffer.subarray(headerEnd + HEADER_SEPARATOR.length)
        continue
      }
      const bodyLength = Number(match[1])
      const bodyStart = headerEnd + HEADER_SEPARATOR.length
      if (this.buffer.length < bodyStart + bodyLength) return
      const bodyText = this.buffer.subarray(bodyStart, bodyStart + bodyLength).toString('utf8')
      this.buffer = this.buffer.subarray(bodyStart + bodyLength)
      try {
        const message = JSON.parse(bodyText) as JsonRpcMessage
        this.dispatchMessage(message)
      } catch {
        // 忽略损坏 JSON 帧
      }
    }
  }

  private dispatchMessage(message: JsonRpcMessage): void {
    if (typeof message.id === 'number') {
      const waiter = this.pending.get(message.id)
      if (waiter) {
        this.pending.delete(message.id)
        clearTimeout(waiter.timer)
        if (message.error) {
          waiter.reject(
            new Error(message.error.message ?? `LSP error ${String(message.error.code)}`),
          )
        } else {
          waiter.resolve(message.result)
        }
      }
      return
    }
    if (typeof message.method === 'string') {
      for (const listener of this.notificationListeners) {
        listener(message.method, message.params)
      }
    }
  }

  private rejectAll(error: Error): void {
    for (const [id, waiter] of this.pending) {
      this.pending.delete(id)
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
  }
}
