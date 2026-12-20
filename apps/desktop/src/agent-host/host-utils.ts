/** 宿主侧纯辅助函数（M13-04 从 host.ts 拆出，保持单文件规模）。 */
import type { AgentDefinition } from '@cairn/protocol'
import { SKILL_PIN_MAX_CHARS } from '@cairn/skills'
import type { HostSandboxConfig } from './host.js'

/**
 * 只读 Agent 强制只读沙箱（M5-04）：根运行与委派子运行共用同一规则，
 * 不能靠权限预设或父运行的写入档位放宽。
 */
export function sandboxFor(
  sandbox: HostSandboxConfig | undefined,
  definition: AgentDefinition | undefined,
): HostSandboxConfig | undefined {
  if (!sandbox || definition?.permissions !== 'read-only') return sandbox
  return { ...sandbox, policy: { ...sandbox.policy, profile: 'read-only' } }
}

/** 固定加载的正文过长时截断，其余仍可由 `load_skill` 读取。 */
export function pinnedSkillBody(body: string): string {
  const chars = [...body]
  if (chars.length <= SKILL_PIN_MAX_CHARS) return body
  return `${chars.slice(0, SKILL_PIN_MAX_CHARS).join('')}\n\n[Truncated: this pinned skill is longer than 32 KB. Call load_skill to read the rest.]`
}

/** 本地日期 `YYYY-MM-DD`。 */
export function localDate(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
