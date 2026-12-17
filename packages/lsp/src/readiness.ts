/**
 * Bounded waits while LSP servers start, index, or publish diagnostics.
 */
import type { LspClient } from './client.js'

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

export async function retryUntilNonEmpty<T>(
  query: () => Promise<readonly T[]>,
  options: { readonly timeoutMs: number; readonly intervalMs: number },
): Promise<{ readonly values: readonly T[]; readonly settled: boolean }> {
  const deadline = Date.now() + options.timeoutMs
  let values = await query()
  while (values.length === 0 && Date.now() < deadline) {
    await sleep(options.intervalMs)
    values = await query()
  }
  return { values, settled: values.length > 0 }
}

export async function waitForDiagnosticPublish(
  client: LspClient,
  filePath: string,
  options: {
    readonly timeoutMs: number
    readonly intervalMs: number
    readonly afterVersion?: number
  },
): Promise<{ readonly published: boolean; readonly version: number }> {
  const deadline = Date.now() + options.timeoutMs
  let version = client.getDiagnosticVersion(filePath)
  const needNewer = options.afterVersion !== undefined
  while (Date.now() < deadline) {
    version = client.getDiagnosticVersion(filePath)
    if (needNewer) {
      if (version > (options.afterVersion ?? 0)) {
        return { published: true, version }
      }
    } else if (version > 0) {
      return { published: true, version }
    }
    await sleep(options.intervalMs)
  }
  return { published: version > (options.afterVersion ?? 0), version }
}
