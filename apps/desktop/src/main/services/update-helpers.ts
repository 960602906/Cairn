/** 自动更新的纯函数（M11-06 从 update-service.ts 拆出）：版本比较、源解析与错误分类。 */
import { statfsSync } from 'node:fs'
import type { UpdateDisabledReason, UpdateError } from '@cairn/protocol'
import type { UpdateInfoLike, UpdateProgressInfo, UpdateSource } from './update-types.js'

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** 解析版本；只接受 `x.y.z[-prerelease][+build]`。 */
export function parseVersion(
  version: string,
): readonly [number, number, number, readonly string[]] | undefined {
  const match = VERSION_PATTERN.exec(version.trim())
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? match[4].split('.') : []]
}

function compareIdentifier(a: string, b: string): number {
  const numericA = /^\d+$/.test(a)
  const numericB = /^\d+$/.test(b)
  if (numericA && numericB) {
    const value = Number(a) - Number(b)
    return value === 0 ? 0 : value < 0 ? -1 : 1
  }
  if (numericA) return -1
  if (numericB) return 1
  return a === b ? 0 : a < b ? -1 : 1
}

/** 语义化版本比较；无法解析时返回 undefined。 */
export function compareVersions(a: string, b: string): number | undefined {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return undefined
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index]! < right[index]! ? -1 : 1
  }
  const leftPre = left[3]
  const rightPre = right[3]
  if (leftPre.length === 0 && rightPre.length === 0) return 0
  if (leftPre.length === 0) return 1
  if (rightPre.length === 0) return -1
  const length = Math.max(leftPre.length, rightPre.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftPre[index]
    const rightPart = rightPre[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const compared = compareIdentifier(leftPart, rightPart)
    if (compared !== 0) return compared
  }
  return 0
}

/** `github.com/<owner>/<repo>`：仓库地址本身，不含 releases 子路径或 `.git`。 */
const GITHUB_REPO_PATTERN = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/

function githubSource(parsed: URL): UpdateSource | undefined {
  if (parsed.hostname.toLowerCase() !== 'github.com') return undefined
  const match = GITHUB_REPO_PATTERN.exec(parsed.pathname)
  const owner = match?.[1]
  const repo = match?.[2]
  if (owner === undefined || repo === undefined) return undefined
  return { kind: 'github', owner, repo, url: `https://github.com/${owner}/${repo}/` }
}

/**
 * 归一化更新源。
 *
 * 只接受 HTTPS、无凭据、无查询串与片段；`https://github.com/<owner>/<repo>` 识别为 GitHub
 * Releases，其余按 generic 静态目录处理（补尾部斜杠）。识别失败的 GitHub 子路径（例如
 * `.../releases/latest/download/`）退回 generic，便于过渡期继续使用固定“最新发布”目录。
 */
export function normalizeSource(
  value: string | undefined,
):
  | { readonly ok: true; readonly source: UpdateSource }
  | { readonly ok: false; readonly reason: UpdateDisabledReason } {
  const trimmed = value?.trim() ?? ''
  if (trimmed === '') return { ok: false, reason: 'update.source_missing' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'update.source_insecure' }
  }
  if (parsed.protocol !== 'https:') return { ok: false, reason: 'update.source_insecure' }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'update.source_insecure' }
  }
  // 公开静态源不需要查询串或片段；带这些内容通常意味着令牌，不允许进入客户端。
  if (parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, reason: 'update.source_insecure' }
  }
  const github = githubSource(parsed)
  if (github !== undefined) return { ok: true, source: github }
  if (!parsed.pathname.endsWith('/')) parsed.pathname = `${parsed.pathname}/`
  return { ok: true, source: { kind: 'generic', url: parsed.toString() } }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 4000)
  return String(error).slice(0, 4000)
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return ''
}

function isNetworkError(code: string, message: string): boolean {
  const markers = [
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPROTO',
    'ERR_PROXY_CONNECTION_FAILED',
    'ERR_TUNNEL_CONNECTION_FAILED',
    'ERR_NAME_NOT_RESOLVED',
    'ERR_INTERNET_DISCONNECTED',
    'ERR_CONNECTION_',
    'ERR_CERT_',
  ]
  return (
    markers.some((item) => code.startsWith(item) || message.includes(item)) ||
    /proxy|offline|network|timed out/i.test(message)
  )
}

/** 把 electron-updater 的错误映射成稳定错误码；界面不解析英文错误文本。 */
export function classifyUpdateError(error: unknown, fallback: string): UpdateError {
  const code = errorCode(error)
  const message = errorMessage(error)
  const statusCode =
    typeof error === 'object' && error !== null
      ? (error as { statusCode?: unknown }).statusCode
      : undefined
  if (code === 'ERR_UPDATER_INVALID_SIGNATURE') {
    return { code: 'update.signature_invalid', message, retryable: true }
  }
  if (/sha512|checksum|size mismatch|invalid checksum/i.test(`${code} ${message}`)) {
    return { code: 'update.verification_failed', message, retryable: true }
  }
  if (code === 'ENOSPC' || /no space left|insufficient disk/i.test(message)) {
    return { code: 'update.insufficient_space', message, retryable: true }
  }
  if (
    code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' ||
    statusCode === 404 ||
    /\b404\b/.test(message)
  ) {
    return { code: 'update.not_found', message, retryable: true }
  }
  if (code === 'ERR_UPDATER_INVALID_VERSION') {
    return { code: 'update.version_invalid', message, retryable: false }
  }
  if (/cancel/i.test(`${code} ${message}`)) {
    return { code: 'update.cancelled', message, retryable: true }
  }
  if (isNetworkError(code, message)) {
    return { code: 'update.network', message, retryable: true }
  }
  return { code: fallback, message, retryable: true }
}

export function defaultFreeBytes(directory: string): number | undefined {
  try {
    const stats = statfsSync(directory)
    return stats.bavail * stats.bsize
  } catch {
    return undefined
  }
}

export function defaultSchedule(fn: () => void, ms: number): unknown {
  const timer = setTimeout(fn, ms)
  timer.unref?.()
  return timer
}

export function defaultCancelSchedule(handle: unknown): void {
  clearTimeout(handle as ReturnType<typeof setTimeout>)
}

/** 手动更新入口：GitHub 仓库打开 Releases 列表，静态源直接使用目录地址。 */
export function releasePageUrl(source: UpdateSource): string {
  return source.kind === 'github' ? `${source.url}releases` : source.url
}

/** 支持检查更新的平台；只有 Windows 能继续下载并原地安装。 */
export function supportsUpdateCheck(platform: NodeJS.Platform): boolean {
  return platform === 'win32' || platform === 'darwin' || platform === 'linux'
}
