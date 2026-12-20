/**
 * 写后诊断增量（M13-06）：按 `(severity, source, message)` 多重集比较编辑前后错误，
 * 避免顶部增删行导致的旧错误因行号变化被误报为新错误。
 */
import type { LspDiagnostic } from './client.js'

export interface ErrorDiagnosticsDiff {
  readonly introduced: readonly LspDiagnostic[]
  readonly resolvedCount: number
  readonly preExistingCount: number
}

/** 位置无关的错误指纹：只看严重级别、来源与消息（忽略行号/列号）。 */
export function diagnosticFingerprint(diagnostic: LspDiagnostic): string {
  return [diagnostic.severity, diagnostic.source ?? '', diagnostic.message].join('\u0000')
}

/** 比较编辑前后的错误诊断集合；警告/提示不计入写后增量。 */
export function diffErrorDiagnostics(
  before: readonly LspDiagnostic[],
  after: readonly LspDiagnostic[],
): ErrorDiagnosticsDiff {
  const beforeCounts = new Map<string, number>()
  let beforeErrors = 0
  for (const diagnostic of before) {
    if (diagnostic.severity !== 'error') continue
    beforeErrors += 1
    const key = diagnosticFingerprint(diagnostic)
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1)
  }
  let matched = 0
  const introduced: LspDiagnostic[] = []
  for (const diagnostic of after) {
    if (diagnostic.severity !== 'error') continue
    const key = diagnosticFingerprint(diagnostic)
    const remaining = beforeCounts.get(key) ?? 0
    if (remaining > 0) {
      beforeCounts.set(key, remaining - 1)
      matched += 1
    } else {
      introduced.push(diagnostic)
    }
  }
  return {
    introduced,
    resolvedCount: beforeErrors - matched,
    preExistingCount: matched,
  }
}

/** 同一语言服务实例下其他已打开文件在本次编辑后新增的错误（上限 `limit` 条）。 */
export function diffRelatedDiagnostics(
  beforeByFile: ReadonlyMap<string, readonly LspDiagnostic[]>,
  afterByFile: ReadonlyMap<string, readonly LspDiagnostic[]>,
  editedFile: string,
  limit = 5,
): LspDiagnostic[] {
  const related: LspDiagnostic[] = []
  for (const [filePath, after] of afterByFile) {
    if (filePath === editedFile) continue
    const before = beforeByFile.get(filePath) ?? []
    const diff = diffErrorDiagnostics(before, after)
    for (const diagnostic of diff.introduced) {
      if (related.length >= limit) return related
      related.push(diagnostic)
    }
  }
  return related
}
