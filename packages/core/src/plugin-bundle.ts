/**
 * 统一声明式插件包纯逻辑校验与命名空间辅助（ADR-0072，M16-01）。
 *
 * 保持浏览器安全（零 Node 依赖），供主进程、渲染层与测试共享。
 */
import { PluginManifestSchema, type PluginManifest, type PluginTrustState } from '@cairn/protocol'

/** 校验 `cairn-plugin.json` 中声明的相对路径：拒绝绝对路径、`..` 穿越、盘符与空字节。 */
export function validatePluginRelativePath(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (
    trimmed === '' ||
    trimmed.includes('\0') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    return undefined
  }
  const normalized = trimmed.replace(/\\/g, '/')
  const segments = normalized.split('/').filter((s) => s !== '' && s !== '.')
  if (segments.length === 0 || segments.some((s) => s === '..')) return undefined
  return segments.join('/')
}

/** 校验原始 JSON 对象是否为合法的 `cairn-plugin.json` 且全部贡献路径安全。 */
export function validatePluginManifest(
  raw: unknown,
):
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly error: string } {
  const parsed = PluginManifestSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      error: issue ? `${issue.path.join('.') || 'root'}: ${issue.message}` : 'invalid manifest',
    }
  }
  const contributes = parsed.data.contributes
  for (const [key, value] of Object.entries(contributes)) {
    if (value !== undefined && validatePluginRelativePath(value) === undefined) {
      return { ok: false, error: `Invalid relative path for contributes.${key}: ${value}` }
    }
  }
  return { ok: true, manifest: parsed.data }
}

export function pluginShortName(pluginId: string): string {
  const parts = pluginId.split('.')
  return parts[parts.length - 1] || pluginId
}

export function pluginNamespaceSkill(pluginId: string, skillName: string): string {
  return `plugin:${pluginId}:${skillName}`
}

export function pluginNamespaceCommand(pluginId: string, commandName: string): string {
  return `${pluginShortName(pluginId)}:${commandName}`
}

export function pluginNamespaceAgent(pluginId: string, slug: string): string {
  return `plugin:${pluginId}:${slug}`
}

/** 根据当前内容哈希、可执行能力与存储的信任记录计算实时信任态（fail-closed）。 */
export function computePluginTrustState(input: {
  readonly hasExecutable: boolean
  readonly currentSha256: string
  readonly storedTrustState: PluginTrustState
  readonly storedTrustedSha256?: string | undefined
}): PluginTrustState {
  if (!input.hasExecutable) return 'text_only'
  if (input.storedTrustState !== 'trusted' || !input.storedTrustedSha256) {
    return 'untrusted'
  }
  return input.storedTrustedSha256 === input.currentSha256 ? 'trusted' : 'hash_changed'
}

/** 计算插件在指定项目下是否处于激活状态（安全模式全局暂停；项目覆写优先于全局开关）。 */
export function isPluginActive(input: {
  readonly enabledGlobal: boolean
  readonly projectOverride?: boolean | undefined
  readonly safeMode: boolean
}): boolean {
  if (input.safeMode) return false
  return input.projectOverride !== undefined ? input.projectOverride : input.enabledGlobal
}
