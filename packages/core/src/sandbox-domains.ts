/**
 * 沙箱网络域名白名单匹配与预设组（ADR-0071，M15-07）。
 *
 * 仅接受精确域名（`github.com`）与单级前缀通配（`*.npmjs.org`），拒绝全通配 `*`、
 * IP 字面量与非法主机名，并严格防止后缀欺骗（`evil-npmjs.org` 不匹配 `*.npmjs.org`）。
 */
export type SandboxDomainPresetId = 'npm' | 'pypi' | 'github' | 'crates' | 'golang'

export const SANDBOX_DOMAIN_PRESETS: Readonly<Record<SandboxDomainPresetId, readonly string[]>> = {
  npm: ['registry.npmjs.org', '*.npmjs.org'],
  pypi: ['pypi.org', 'files.pythonhosted.org'],
  github: ['github.com', 'api.github.com', 'objects.githubusercontent.com'],
  crates: ['crates.io', 'static.crates.io'],
  golang: ['proxy.golang.org', 'sum.golang.org'],
}

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/

function isIpLiteral(value: string): boolean {
  return value.includes(':') || IPV4_LITERAL.test(value)
}

function isValidDomainName(domain: string): boolean {
  if (domain.length === 0 || domain.length > 253) return false
  if (isIpLiteral(domain)) return false
  const labels = domain.split('.')
  if (labels.length < 2) return false
  return labels.every((label) => DOMAIN_LABEL.test(label))
}

/** 规范化并校验单条白名单模式；非法（含 `*`、IP 字面量、路径/端口）返回 undefined。 */
export function normalizeDomainPattern(raw: string): string | undefined {
  const trimmed = raw.trim().toLowerCase().replace(/\.$/, '')
  if (trimmed === '' || trimmed === '*' || trimmed.includes('/') || trimmed.includes(':')) {
    return undefined
  }
  if (trimmed.startsWith('*.')) {
    const base = trimmed.slice(2)
    if (base.includes('*') || !isValidDomainName(base)) return undefined
    return `*.${base}`
  }
  if (trimmed.includes('*')) return undefined
  return isValidDomainName(trimmed) ? trimmed : undefined
}

/** 校验目标主机名是否命中单条白名单模式（防止后缀欺骗，且 `*.a.com` 不匹配裸域 `a.com`）。 */
export function domainMatchesPattern(rawHost: string, rawPattern: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/\.$/, '')
  if (!isValidDomainName(host)) return false
  const pattern = normalizeDomainPattern(rawPattern)
  if (!pattern) return false
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1) // '.npmjs.org'
    return host.length > suffix.length && host.endsWith(suffix)
  }
  return host === pattern
}

/** 判断目标主机名是否被允许列表放行。 */
export function isDomainAllowed(host: string, allowedDomains: readonly string[]): boolean {
  for (const pattern of allowedDomains) {
    if (domainMatchesPattern(host, pattern)) return true
  }
  return false
}

/** 合并预设组与自定义域名，去重并过滤非法条目。 */
export function resolveAllowedDomains(
  presets: readonly SandboxDomainPresetId[],
  customDomains: readonly string[] = [],
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (raw: string) => {
    const norm = normalizeDomainPattern(raw)
    if (!norm || seen.has(norm)) return
    seen.add(norm)
    out.push(norm)
  }
  for (const preset of presets) {
    for (const entry of SANDBOX_DOMAIN_PRESETS[preset]) add(entry)
  }
  for (const entry of customDomains) add(entry)
  return out
}
