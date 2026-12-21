/**
 * 内置技能改名后的兼容别名（目录名与 `SKILL.md` 的 `name` 使用新名）。
 * 斜杠指令、`load_skill` 与主进程的 `/技能` 展开仍可接受旧名。
 */
export const BUILTIN_SKILL_ALIASES: Readonly<Record<string, string>> = {
  'add-mcp': 'mcp-management',
  'grill-me': 'plan-interview',
}

/** 把用户或模型使用的技能名解析为目录里真实的 `name`。 */
export function resolveSkillAlias(name: string): string {
  const trimmed = name.trim()
  return BUILTIN_SKILL_ALIASES[trimmed] ?? trimmed
}
