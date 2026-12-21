// @ts-check
/**
 * 随应用打包的内置技能名称（M3-07、M5-02）。打包检查、安装包冒烟、宿主自检与 e2e 共用，
 * 避免各处各写一份字符串。
 */
export const BUILTIN_SMOKE_SKILL = 'plan-interview'

/** 内置技能目录名（须与 `apps/desktop/resources/skills/*` 一致，按字母序）。 */
export const BUILTIN_SKILLS = [
  'agent-management',
  BUILTIN_SMOKE_SKILL,
  'mcp-management',
  'skill-authoring',
].sort()
