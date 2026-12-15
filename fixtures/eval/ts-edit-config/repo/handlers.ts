export interface HandlerConfig {
  readonly route: string
  readonly timeoutMs: number
  readonly retries: number
}

export function createStatusConfig(): HandlerConfig {
  return {
    route: '/status',
    timeoutMs: 5000,
    retries: 1,
  }
}

export function createMetricsConfig(): HandlerConfig {
  return {
    route: '/metrics',
    timeoutMs: 5000,
    retries: 1,
  }
}
