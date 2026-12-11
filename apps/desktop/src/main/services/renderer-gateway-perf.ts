import type { buildSessionSubscriptionPayload } from './renderer-gateway-snapshot.js'

/** `CAIRN_PERF=1` 时打主进程订阅耗时（e2e / 性能调查）。 */
export function logSessionSubscribePerf(
  sessionId: string,
  payload: ReturnType<typeof buildSessionSubscriptionPayload>,
  subscribeStartedMs: number,
): void {
  const snapshotBytes =
    payload.snapshot !== undefined && 'payload' in payload.snapshot
      ? (payload.snapshot.payload?.length ?? 0)
      : 0
  console.log(
    `[cairn-perf] session.subscribe ${sessionId}: events=${payload.events.length} snapshotBytes=${snapshotBytes} mainMs=${(performance.now() - subscribeStartedMs).toFixed(1)}`,
  )
}
